#!/usr/bin/env node
/**
 * Weixin iLink HTTP JSON client, faithful to Tencent/openclaw-weixin
 * 3.0.0-beta-1 (docs/protocol.md). No OpenClaw runtime or SDK dependency.
 */
import crypto from "node:crypto";
import { createCipheriv, createDecipheriv } from "node:crypto";
import { WeixinAdapterError, redactSecrets } from "./errors.js";

export const DEFAULT_BASE_URL = "https://ilinkai.weixin.qq.com";
export const CDN_BASE_URL = "https://novac2c.cdn.weixin.qq.com/c2c";
export const ILINK_APP_ID = "bot";
/** Official plugin generation this adapter follows (openclaw-weixin 3.0.0-beta-1). */
export const UPSTREAM_PLUGIN_VERSION = "3.0.0-beta-1";
export const ADAPTER_VERSION = "1.1.0";
/**
 * Protocol: another host must put the openclaw-weixin version in the first
 * three numbers and its own version in the suffix (docs/protocol.md).
 */
export const CHANNEL_VERSION = `${UPSTREAM_PLUGIN_VERSION}/grokbot-adapter-${ADAPTER_VERSION}`;
export const DEFAULT_BOT_AGENT = "GrokBotAdapter/1.1.0";
export const DEFAULT_ILINK_BOT_TYPE = "3";
export const DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000;
export const DEFAULT_API_TIMEOUT_MS = 15_000;
export const DEFAULT_CONFIG_TIMEOUT_MS = 10_000;
export const QR_LONG_POLL_TIMEOUT_MS = 35_000;
export const CDN_UPLOAD_MAX_RETRIES = 3;

export const MessageType = { NONE: 0, USER: 1, BOT: 2 };
export const MessageItemType = {
  NONE: 0,
  TEXT: 1,
  IMAGE: 2,
  VOICE: 3,
  FILE: 4,
  VIDEO: 5,
  TOOL_CALL_START: 11,
  TOOL_CALL_RESULT: 12,
};
export const MessageState = { NEW: 0, GENERATING: 1, FINISH: 2 };
export const TypingStatus = { TYPING: 1, CANCEL: 2 };
/** getUploadUrl media_type values (docs/protocol.md). Voice (4) is defined but not used by this adapter. */
export const UploadMediaType = { IMAGE: 1, VIDEO: 2, FILE: 3, VOICE: 4 };
export const ITEM_TYPE_NAMES = {
  0: "none",
  1: "text",
  2: "image",
  3: "voice",
  4: "file",
  5: "video",
  11: "tool_call_start",
  12: "tool_call_result",
};

/** 3.0.0-beta-1 -> 0x00030000 = 196608 (src/api/api.ts buildClientVersion). */
export function buildClientVersion(version) {
  const parts = String(version)
    .replace(/^[vV]/, "")
    .split(".")
    .map((p) => parseInt(p, 10));
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  const patch = parts[2] || 0;
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

export const ILINK_APP_CLIENT_VERSION = buildClientVersion(UPSTREAM_PLUGIN_VERSION);

export function sanitizeBotAgent(raw) {
  if (!raw || typeof raw !== "string") return DEFAULT_BOT_AGENT;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_BOT_AGENT;
  const productRe = /^[A-Za-z0-9_.\-]{1,32}\/[A-Za-z0-9_.+\-]{1,32}$/;
  const commentCharRe = /^[\x20-\x27\x2A-\x7E]{1,64}$/;
  const rawTokens = trimmed.split(/\s+/);
  const tokens = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i];
    if (tok.startsWith("(") && !tok.endsWith(")")) {
      let acc = tok;
      while (i + 1 < rawTokens.length && !acc.endsWith(")")) {
        i += 1;
        acc += " " + rawTokens[i];
      }
      tokens.push(acc);
    } else {
      tokens.push(tok);
    }
  }
  const accepted = [];
  let pendingProduct = null;
  for (const tok of tokens) {
    if (tok.startsWith("(") && tok.endsWith(")")) {
      const inner = tok.slice(1, -1);
      if (pendingProduct && commentCharRe.test(inner)) {
        accepted.push(`${pendingProduct} (${inner})`);
        pendingProduct = null;
      } else if (pendingProduct) {
        accepted.push(pendingProduct);
        pendingProduct = null;
      }
      continue;
    }
    if (pendingProduct) {
      accepted.push(pendingProduct);
      pendingProduct = null;
    }
    if (productRe.test(tok)) pendingProduct = tok;
  }
  if (pendingProduct) accepted.push(pendingProduct);
  if (accepted.length === 0) return DEFAULT_BOT_AGENT;
  const joined = accepted.join(" ");
  if (Buffer.byteLength(joined, "utf-8") <= 256) return joined;
  const truncated = [];
  let len = 0;
  for (const t of accepted) {
    const add = (truncated.length === 0 ? 0 : 1) + Buffer.byteLength(t, "utf-8");
    if (len + add > 256) break;
    truncated.push(t);
    len += add;
  }
  return truncated.length > 0 ? truncated.join(" ") : DEFAULT_BOT_AGENT;
}

export function buildBaseInfo(botAgent) {
  return {
    channel_version: CHANNEL_VERSION,
    bot_agent: sanitizeBotAgent(botAgent),
  };
}

export function cradleHostname(routeTag) {
  const value = routeTag?.trim();
  if (!value) return undefined;
  return value.startsWith("g") ? value : `g${value}`;
}

export function appendCradleHostname(url, routeTag) {
  const cradle = cradleHostname(routeTag);
  if (!cradle) return;
  url.searchParams.set("_cradle_hostname", cradle);
}

function ensureTrailingSlash(url) {
  return url.endsWith("/") ? url : `${url}/`;
}

function randomWechatUin() {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf-8").toString("base64");
}

export function buildCommonHeaders() {
  return {
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": String(ILINK_APP_CLIENT_VERSION),
  };
}

export function buildPostHeaders(token) {
  const headers = {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": randomWechatUin(),
    ...buildCommonHeaders(),
  };
  if (token?.trim()) headers.Authorization = `Bearer ${token.trim()}`;
  return headers;
}

const LOSSLESS_ID_FIELDS = new Set(["message_id", "msg_id", "svr_id"]);

/** Quote uint64 id fields before JSON.parse (src/api/api.ts parseWeixinApiJson). */
export function parseWeixinApiJson(rawText) {
  if (!rawText.trim()) {
    throw new WeixinAdapterError(
      "Weixin API returned an empty response body (HTTP-level success); the endpoint or message item type may not be supported by the server",
      { code: "EMPTY_RESPONSE" },
    );
  }
  let output = "";
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index++];
      continue;
    }
    const stringStart = index;
    index++;
    let escaped = false;
    while (index < rawText.length) {
      const char = rawText[index++];
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') break;
    }
    const stringToken = rawText.slice(stringStart, index);
    output += stringToken;
    let cursor = index;
    while (/\s/.test(rawText[cursor] ?? "")) cursor++;
    if (rawText[cursor] !== ":") continue;
    let key;
    try {
      key = JSON.parse(stringToken);
    } catch {
      continue;
    }
    if (typeof key !== "string" || !LOSSLESS_ID_FIELDS.has(key)) continue;
    output += rawText.slice(index, cursor + 1);
    cursor++;
    while (/\s/.test(rawText[cursor] ?? "")) {
      output += rawText[cursor++];
    }
    const numberStart = cursor;
    if (rawText[cursor] === "-") cursor++;
    while (/\d/.test(rawText[cursor] ?? "")) cursor++;
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === "-")) {
      output += `"${rawText.slice(numberStart, cursor)}"`;
      index = cursor;
    } else {
      index = numberStart;
    }
  }
  return JSON.parse(output);
}

function combineAbortSignals(internal, external) {
  if (!external) return { signal: internal?.signal, cleanup: () => {} };
  if (!internal) return { signal: external, cleanup: () => {} };
  if (external.aborted) {
    internal.abort();
    return { signal: internal.signal, cleanup: () => {} };
  }
  const onExternalAbort = () => internal.abort();
  external.addEventListener("abort", onExternalAbort, { once: true });
  return {
    signal: internal.signal,
    cleanup: () => external.removeEventListener("abort", onExternalAbort),
  };
}

function httpError(label, status, rawText) {
  const snippet = redactSecrets(String(rawText ?? "")).slice(0, 300);
  return new WeixinAdapterError(`${label} HTTP ${status}: ${snippet}`, {
    code: "HTTP_ERROR",
    status,
  });
}

export async function apiPostFetch(params) {
  const base = ensureTrailingSlash(params.baseUrl);
  const url = new URL(params.endpoint, base);
  appendCradleHostname(url, params.routeTag);
  const headers = buildPostHeaders(params.token);
  const controller = params.timeoutMs !== undefined ? new AbortController() : undefined;
  const timer =
    controller != null && params.timeoutMs !== undefined
      ? setTimeout(() => controller.abort(), params.timeoutMs)
      : undefined;
  const { signal, cleanup } = combineAbortSignals(controller, params.abortSignal);
  try {
    const res = await fetch(url.toString(), {
      method: "POST",
      headers,
      body: params.body,
      ...(signal ? { signal } : {}),
    });
    const rawText = await res.text();
    if (!res.ok) throw httpError(params.label, res.status, rawText);
    return rawText;
  } catch (err) {
    if (err instanceof WeixinAdapterError) throw err;
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw new WeixinAdapterError(redactSecrets(err instanceof Error ? err.message : String(err)), {
      code: "NETWORK_ERROR",
      cause: err,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    cleanup();
  }
}

export async function apiGetFetch(params) {
  const base = ensureTrailingSlash(params.baseUrl);
  const url = new URL(params.endpoint, base);
  appendCradleHostname(url, params.routeTag);
  const controller =
    params.timeoutMs != null && params.timeoutMs > 0 ? new AbortController() : undefined;
  const timer =
    controller != null && params.timeoutMs != null
      ? setTimeout(() => controller.abort(), params.timeoutMs)
      : undefined;
  try {
    const res = await fetch(url.toString(), {
      method: "GET",
      headers: buildCommonHeaders(),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const rawText = await res.text();
    if (!res.ok) throw httpError(params.label, res.status, rawText);
    return rawText;
  } catch (err) {
    if (err instanceof WeixinAdapterError) throw err;
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw new WeixinAdapterError(redactSecrets(err instanceof Error ? err.message : String(err)), {
      code: "NETWORK_ERROR",
      cause: err,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function withBaseInfo(body, botAgent) {
  return JSON.stringify({ ...body, base_info: buildBaseInfo(botAgent) });
}

export async function getUpdates(params) {
  const timeout = params.timeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS;
  try {
    const rawText = await apiPostFetch({
      baseUrl: params.baseUrl,
      endpoint: "ilink/bot/getupdates",
      body: withBaseInfo({ get_updates_buf: params.get_updates_buf ?? "" }, params.botAgent),
      token: params.token,
      timeoutMs: timeout,
      label: "getUpdates",
      abortSignal: params.abortSignal,
      routeTag: params.routeTag,
    });
    return parseWeixinApiJson(rawText);
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      return { ret: 0, msgs: [], get_updates_buf: params.get_updates_buf };
    }
    throw err;
  }
}

export async function sendMessage(params) {
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/sendmessage",
    body: withBaseInfo(params.body, params.botAgent),
    token: params.token,
    timeoutMs: params.timeoutMs ?? DEFAULT_API_TIMEOUT_MS,
    label: "sendMessage",
    abortSignal: params.abortSignal,
    routeTag: params.routeTag,
  });
  const resp = parseWeixinApiJson(rawText);
  if (resp.ret && resp.ret !== 0) {
    throw new WeixinAdapterError(
      `sendMessage ret=${resp.ret} errmsg=${redactSecrets(resp.errmsg ?? "(none)")}`,
      { code: "API_ERROR", ret: resp.ret, errcode: resp.errcode },
    );
  }
  return resp;
}

export async function getUploadUrl(params) {
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/getuploadurl",
    body: withBaseInfo(
      {
        filekey: params.filekey,
        media_type: params.media_type,
        to_user_id: params.to_user_id,
        rawsize: params.rawsize,
        rawfilemd5: params.rawfilemd5,
        filesize: params.filesize,
        thumb_rawsize: params.thumb_rawsize,
        thumb_rawfilemd5: params.thumb_rawfilemd5,
        thumb_filesize: params.thumb_filesize,
        no_need_thumb: params.no_need_thumb ?? true,
        aeskey: params.aeskey,
      },
      params.botAgent,
    ),
    token: params.token,
    timeoutMs: params.timeoutMs ?? DEFAULT_API_TIMEOUT_MS,
    label: "getUploadUrl",
    abortSignal: params.abortSignal,
    routeTag: params.routeTag,
  });
  return parseWeixinApiJson(rawText);
}

export async function getConfig(params) {
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/getconfig",
    body: withBaseInfo(
      { ilink_user_id: params.ilinkUserId, context_token: params.contextToken },
      params.botAgent,
    ),
    token: params.token,
    timeoutMs: params.timeoutMs ?? DEFAULT_CONFIG_TIMEOUT_MS,
    label: "getConfig",
    abortSignal: params.abortSignal,
    routeTag: params.routeTag,
  });
  return JSON.parse(rawText);
}

export async function sendTyping(params) {
  await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/sendtyping",
    body: withBaseInfo(params.body, params.botAgent),
    token: params.token,
    timeoutMs: params.timeoutMs ?? DEFAULT_CONFIG_TIMEOUT_MS,
    label: "sendTyping",
    abortSignal: params.abortSignal,
    routeTag: params.routeTag,
  });
}

export async function notifyStart(params) {
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/msg/notifystart",
    body: withBaseInfo({}, params.botAgent),
    token: params.token,
    timeoutMs: params.timeoutMs ?? DEFAULT_CONFIG_TIMEOUT_MS,
    label: "notifyStart",
    abortSignal: params.abortSignal,
    routeTag: params.routeTag,
  });
  return JSON.parse(rawText);
}

export async function notifyStop(params) {
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/msg/notifystop",
    body: withBaseInfo({}, params.botAgent),
    token: params.token,
    timeoutMs: params.timeoutMs ?? DEFAULT_CONFIG_TIMEOUT_MS,
    label: "notifyStop",
    abortSignal: params.abortSignal,
    routeTag: params.routeTag,
  });
  return JSON.parse(rawText);
}

export async function fetchBotQrcode(params) {
  const payload = { local_token_list: params.localTokenList ?? [] };
  if (params.verifyPin === 1) {
    payload.bot_spam_business_data = Buffer.from(JSON.stringify({ verify_pin: 1 }), "utf-8").toString(
      "base64",
    );
  }
  if (params.botSpamTicket) payload.bot_spam_ticket = params.botSpamTicket;
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl ?? DEFAULT_BASE_URL,
    endpoint: `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(params.botType ?? DEFAULT_ILINK_BOT_TYPE)}`,
    body: JSON.stringify(payload),
    label: "fetchQRCode",
    timeoutMs: params.timeoutMs ?? DEFAULT_API_TIMEOUT_MS,
    routeTag: params.routeTag,
  });
  return JSON.parse(rawText);
}

export async function pollQrcodeStatus(params) {
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(params.qrcode)}`;
  if (params.verifyCode) endpoint += `&verify_code=${encodeURIComponent(params.verifyCode)}`;
  try {
    const rawText = await apiGetFetch({
      baseUrl: params.baseUrl ?? DEFAULT_BASE_URL,
      endpoint,
      timeoutMs: params.timeoutMs ?? QR_LONG_POLL_TIMEOUT_MS,
      label: "pollQRStatus",
      routeTag: params.routeTag,
    });
    return JSON.parse(rawText);
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") return { status: "wait" };
    return { status: "wait" };
  }
}

export function statusNeedsVerifyCode(status) {
  return String(status ?? "").includes("need_verifycode");
}

export function generateId(prefix) {
  return `${prefix}:${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
}

export function buildMessageReq({ to, items, contextToken, clientId, runId }) {
  const msg = {
    from_user_id: "",
    to_user_id: to,
    client_id: clientId,
    message_type: MessageType.BOT,
    message_state: MessageState.FINISH,
    item_list: items?.length ? items : undefined,
  };
  if (contextToken) msg.context_token = contextToken;
  if (runId) msg.run_id = runId;
  return { msg };
}

export function buildTextMessageReq({ to, text, contextToken, clientId, runId }) {
  const items = text ? [{ type: MessageItemType.TEXT, text_item: { text } }] : [];
  return buildMessageReq({ to, items, contextToken, clientId, runId });
}

/**
 * Official senders encode the 32-char hex AES key string itself as base64
 * (not the raw 16 key bytes). The downloader accepts both encodings.
 */
export function encodeAesKeyForMedia(aeskeyHex) {
  return Buffer.from(String(aeskeyHex), "utf8").toString("base64");
}

export function buildCdnMediaRef({ downloadEncryptedQueryParam, aeskeyHex, aeskey, fullUrl }) {
  const hex = aeskeyHex || aeskey;
  return {
    encrypt_query_param: downloadEncryptedQueryParam,
    aes_key: encodeAesKeyForMedia(hex),
    encrypt_type: 1,
    ...(fullUrl ? { full_url: fullUrl } : {}),
  };
}

export function buildImageMessageReq({ to, uploaded, contextToken, clientId, runId }) {
  return buildMessageReq({
    to,
    contextToken,
    clientId,
    runId,
    items: [
      {
        type: MessageItemType.IMAGE,
        image_item: {
          media: buildCdnMediaRef(uploaded),
          mid_size: uploaded.fileSizeCiphertext,
        },
      },
    ],
  });
}

export function buildVideoMessageReq({ to, uploaded, contextToken, clientId, runId }) {
  return buildMessageReq({
    to,
    contextToken,
    clientId,
    runId,
    items: [
      {
        type: MessageItemType.VIDEO,
        video_item: {
          media: buildCdnMediaRef(uploaded),
          video_size: uploaded.fileSizeCiphertext,
        },
      },
    ],
  });
}

export function buildFileMessageReq({ to, uploaded, fileName, contextToken, clientId, runId }) {
  return buildMessageReq({
    to,
    contextToken,
    clientId,
    runId,
    items: [
      {
        type: MessageItemType.FILE,
        file_item: {
          media: buildCdnMediaRef(uploaded),
          file_name: fileName,
          len: String(uploaded.fileSize),
        },
      },
    ],
  });
}

export function buildCdnDownloadUrl(encryptedQueryParam, cdnBaseUrl) {
  return `${cdnBaseUrl}/download?encrypted_query_param=${encodeURIComponent(encryptedQueryParam)}`;
}

export function buildCdnUploadUrl({ cdnBaseUrl, uploadParam, filekey }) {
  return `${cdnBaseUrl}/upload?encrypted_query_param=${encodeURIComponent(uploadParam)}&filekey=${encodeURIComponent(filekey)}`;
}

/** AES-128-ECB ciphertext size with PKCS#7 padding to a 16-byte boundary. */
export function aesEcbPaddedSize(plaintextSize) {
  return Math.ceil((plaintextSize + 1) / 16) * 16;
}

export function encryptAesEcb(plaintext, key) {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

export function decryptAesEcb(ciphertext, key) {
  const decipher = createDecipheriv("aes-128-ecb", key, null);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function parseAesKey(aesKeyBase64, label = "aes_key") {
  const decoded = Buffer.from(aesKeyBase64, "base64");
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString("ascii"))) {
    return Buffer.from(decoded.toString("ascii"), "hex");
  }
  throw new WeixinAdapterError(
    `${label}: aes_key must decode to 16 raw bytes or 32-char hex string, got ${decoded.length} bytes`,
    { code: "INVALID_AES_KEY" },
  );
}

export async function downloadAndDecryptBuffer({
  encryptedQueryParam,
  aesKeyBase64,
  aesKeyHex,
  cdnBaseUrl = CDN_BASE_URL,
  fullUrl,
  timeoutMs = 30_000,
  allowPlaintext = false,
}) {
  let key = null;
  if (aesKeyHex && /^[0-9a-fA-F]{32}$/.test(aesKeyHex)) {
    key = Buffer.from(aesKeyHex, "hex");
  } else if (aesKeyBase64) {
    key = parseAesKey(aesKeyBase64);
  } else if (!allowPlaintext) {
    throw new WeixinAdapterError("CDN decrypt needs aeskey hex or media.aes_key", {
      code: "MISSING_AES_KEY",
    });
  }
  const url = fullUrl || buildCdnDownloadUrl(encryptedQueryParam, cdnBaseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw httpError("CDN download", res.status, res.statusText);
    const body = Buffer.from(await res.arrayBuffer());
    return key ? decryptAesEcb(body, key) : body;
  } finally {
    clearTimeout(timer);
  }
}

export function summarizeMessage(msg) {
  const items = [];
  for (const item of msg.item_list ?? []) {
    const type = item.type ?? 0;
    const entry = { type, type_name: ITEM_TYPE_NAMES[type] ?? `type_${type}` };
    if (item.text_item?.text) entry.text = item.text_item.text;
    if (item.voice_item?.text) entry.voice_text = item.voice_item.text;
    if (item.file_item?.file_name) entry.file_name = item.file_item.file_name;
    if (item.image_item) entry.has_image = true;
    if (item.video_item) entry.has_video = true;
    if (item.voice_item) entry.has_voice = true;
    if (item.file_item) entry.has_file = true;
    if (item.media_path) entry.media_path = item.media_path;
    if (item.media_error) entry.media_error = item.media_error;
    items.push(entry);
  }
  return {
    message_id: msg.message_id,
    from_user_id: msg.from_user_id,
    to_user_id: msg.to_user_id,
    message_type: msg.message_type,
    create_time_ms: msg.create_time_ms,
    session_id: msg.session_id,
    context_token: msg.context_token ? "(present)" : undefined,
    items,
  };
}
