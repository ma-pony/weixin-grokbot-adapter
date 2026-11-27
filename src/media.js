/**
 * Outbound CDN upload (getuploadurl + AES-128-ECB + POST) and helpers
 * for classifying local media. Download/decrypt lives in ilink.js.
 *
 * Follows Tencent/openclaw-weixin docs/protocol.md "CDN media flow / Upload".
 * Thumbnails and outbound voice/SILK are not implemented.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WeixinAdapterError, redactSecrets } from "./errors.js";
import {
  CDN_BASE_URL,
  CDN_UPLOAD_MAX_RETRIES,
  UploadMediaType,
  aesEcbPaddedSize,
  buildCdnUploadUrl,
  encryptAesEcb,
  getUploadUrl,
} from "./ilink.js";

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".3gp"]);

export function guessExt(buf, hint) {
  if (hint) {
    const n = path.extname(hint);
    if (n) return n.toLowerCase();
  }
  if (!buf || buf.length < 4) return ".bin";
  if (buf[0] === 0xff && buf[1] === 0xd8) return ".jpg";
  if (buf[0] === 0x89 && buf[1] === 0x50) return ".png";
  if (buf[0] === 0x47 && buf[1] === 0x49) return ".gif";
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return ".webp";
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x00 && buf[8] === 0x66) return ".mp4";
  return ".bin";
}

export function mimeFromFilename(fileName) {
  const ext = path.extname(fileName || "").toLowerCase();
  const map = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".m4v": "video/x-m4v",
    ".avi": "video/x-msvideo",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".3gp": "video/3gpp",
  };
  return map[ext] || "application/octet-stream";
}

/**
 * @param {{ filePath?: string, buffer?: Buffer, mime?: string, type?: string }} input
 * @returns {"image" | "video" | "file"}
 */
export function detectMediaKind(input = {}) {
  const explicit = String(input.type || "").toLowerCase();
  if (explicit === "image" || explicit === "video" || explicit === "file") return explicit;
  const mime = (input.mime || mimeFromFilename(input.filePath || input.fileName || "")).toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  const ext = path.extname(input.filePath || input.fileName || "").toLowerCase();
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  const buf = input.buffer;
  if (buf && buf.length >= 3) {
    const sniffed = guessExt(buf);
    if (IMAGE_EXTS.has(sniffed)) return "image";
    if (VIDEO_EXTS.has(sniffed)) return "video";
  }
  return "file";
}

export function uploadMediaTypeForKind(kind) {
  if (kind === "image") return UploadMediaType.IMAGE;
  if (kind === "video") return UploadMediaType.VIDEO;
  return UploadMediaType.FILE;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Encrypt plaintext and POST it to the CDN. Retries up to 3 times on
 * non-4xx failures or a missing x-encrypted-param header. HTTP 4xx aborts.
 */
export async function uploadBufferToCdn({
  buf,
  uploadFullUrl,
  uploadParam,
  filekey,
  cdnBaseUrl,
  aeskey,
  timeoutMs = 60_000,
  abortSignal,
  maxRetries = CDN_UPLOAD_MAX_RETRIES,
}) {
  const ciphertext = encryptAesEcb(buf, aeskey);
  const trimmedFull = uploadFullUrl?.trim();
  let cdnUrl;
  if (trimmedFull) {
    cdnUrl = trimmedFull;
  } else if (uploadParam) {
    cdnUrl = buildCdnUploadUrl({ cdnBaseUrl, uploadParam, filekey });
  } else {
    throw new WeixinAdapterError("CDN upload URL missing (need upload_full_url or upload_param)", {
      code: "UPLOAD_URL_MISSING",
    });
  }

  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    abortSignal?.throwIfAborted?.();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternal = () => controller.abort();
    abortSignal?.addEventListener?.("abort", onExternal, { once: true });
    try {
      const res = await fetch(cdnUrl, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/octet-stream" },
        body: new Uint8Array(ciphertext),
      });
      if (res.status >= 400 && res.status < 500) {
        const errMsg = redactSecrets(res.headers.get("x-error-message") ?? (await res.text()));
        throw new WeixinAdapterError(`CDN upload client error ${res.status}: ${errMsg}`.trim(), {
          code: "CDN_CLIENT_ERROR",
          status: res.status,
        });
      }
      if (res.status !== 200) {
        const errMsg = redactSecrets(res.headers.get("x-error-message") ?? `status ${res.status}`);
        throw new WeixinAdapterError(`CDN upload server error: ${errMsg}`, {
          code: "CDN_SERVER_ERROR",
          status: res.status,
        });
      }
      const downloadParam = res.headers.get("x-encrypted-param") ?? "";
      if (!downloadParam) {
        throw new WeixinAdapterError("CDN upload response missing x-encrypted-param header", {
          code: "CDN_MISSING_PARAM",
        });
      }
      return { downloadParam, ciphertextSize: ciphertext.length };
    } catch (err) {
      lastError = err;
      if (err instanceof WeixinAdapterError && err.code === "CDN_CLIENT_ERROR") throw err;
      if (err instanceof Error && err.name === "AbortError" && abortSignal?.aborted) throw err;
      if (attempt < maxRetries) await sleep(200 * attempt);
    } finally {
      clearTimeout(timer);
      abortSignal?.removeEventListener?.("abort", onExternal);
    }
  }
  throw lastError instanceof WeixinAdapterError
    ? lastError
    : new WeixinAdapterError(
        redactSecrets(lastError instanceof Error ? lastError.message : "CDN upload failed"),
        { code: "CDN_UPLOAD_FAILED", cause: lastError },
      );
}

/**
 * Read a local file (or buffer), request an upload URL, encrypt, POST to CDN.
 * Always sends no_need_thumb: true (thumbnail upload is out of scope).
 *
 * @returns {Promise<{ filekey: string, downloadEncryptedQueryParam: string, aeskey: string, fileSize: number, fileSizeCiphertext: number, kind: string, fileName: string }>}
 */
export async function uploadMedia(params) {
  const {
    filePath,
    buffer,
    toUserId,
    baseUrl,
    token,
    cdnBaseUrl = CDN_BASE_URL,
    mediaType,
    kind: kindHint,
    fileName,
    botAgent,
    timeoutMs,
    cdnTimeoutMs,
    maxBytes,
    abortSignal,
  } = params;

  let plaintext = buffer;
  let name = fileName;
  if (plaintext == null) {
    if (!filePath) {
      throw new WeixinAdapterError("uploadMedia requires filePath or buffer", {
        code: "VALIDATION",
      });
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      throw new WeixinAdapterError(`not a file: ${filePath}`, { code: "VALIDATION" });
    }
    if (maxBytes != null && stat.size > maxBytes) {
      throw new WeixinAdapterError(`file exceeds max upload size (${maxBytes} bytes)`, {
        code: "TOO_LARGE",
      });
    }
    plaintext = fs.readFileSync(filePath);
    name = name || path.basename(filePath);
  }
  name = name || "file.bin";
  if (maxBytes != null && plaintext.length > maxBytes) {
    throw new WeixinAdapterError(`file exceeds max upload size (${maxBytes} bytes)`, {
      code: "TOO_LARGE",
    });
  }

  const kind = detectMediaKind({ filePath, fileName: name, buffer: plaintext, type: kindHint });
  const resolvedType = mediaType ?? uploadMediaTypeForKind(kind);
  const rawsize = plaintext.length;
  const rawfilemd5 = crypto.createHash("md5").update(plaintext).digest("hex");
  const filesize = aesEcbPaddedSize(rawsize);
  const filekey = crypto.randomBytes(16).toString("hex");
  const aeskey = crypto.randomBytes(16);

  const uploadUrlResp = await getUploadUrl({
    baseUrl,
    token,
    botAgent,
    timeoutMs,
    abortSignal,
    filekey,
    media_type: resolvedType,
    to_user_id: toUserId,
    rawsize,
    rawfilemd5,
    filesize,
    no_need_thumb: true,
    aeskey: aeskey.toString("hex"),
  });

  const uploadFullUrl = uploadUrlResp.upload_full_url?.trim();
  const uploadParam = uploadUrlResp.upload_param;
  if (!uploadFullUrl && !uploadParam) {
    throw new WeixinAdapterError("getUploadUrl returned no upload URL", {
      code: "UPLOAD_URL_MISSING",
      ret: uploadUrlResp.ret,
      errcode: uploadUrlResp.errcode,
    });
  }

  const { downloadParam } = await uploadBufferToCdn({
    buf: plaintext,
    uploadFullUrl: uploadFullUrl || undefined,
    uploadParam: uploadParam ?? undefined,
    filekey,
    cdnBaseUrl,
    aeskey,
    timeoutMs: cdnTimeoutMs,
    abortSignal,
  });

  return {
    filekey,
    downloadEncryptedQueryParam: downloadParam,
    aeskey: aeskey.toString("hex"),
    fileSize: rawsize,
    fileSizeCiphertext: filesize,
    kind,
    fileName: name,
  };
}

/**
 * Download an http(s) URL into a Buffer. Used when the caller wants to send
 * a remote file. Only http and https are allowed.
 */
export async function fetchRemoteBuffer(url, { timeoutMs = 30_000, maxBytes, abortSignal } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new WeixinAdapterError(`invalid URL: ${url}`, { code: "VALIDATION" });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WeixinAdapterError("remote media URL must be http or https", { code: "VALIDATION" });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternal = () => controller.abort();
  abortSignal?.addEventListener?.("abort", onExternal, { once: true });
  try {
    const res = await fetch(parsed.toString(), { signal: controller.signal });
    if (!res.ok) {
      throw new WeixinAdapterError(`remote media download failed: ${res.status}`, {
        code: "HTTP_ERROR",
        status: res.status,
      });
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (maxBytes != null && buf.length > maxBytes) {
      throw new WeixinAdapterError(`remote file exceeds max upload size (${maxBytes} bytes)`, {
        code: "TOO_LARGE",
      });
    }
    const contentType = res.headers.get("content-type") || undefined;
    return { buffer: buf, contentType, fileName: path.basename(parsed.pathname) || "download" };
  } finally {
    clearTimeout(timer);
    abortSignal?.removeEventListener?.("abort", onExternal);
  }
}
