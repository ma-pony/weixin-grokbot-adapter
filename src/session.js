import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { WeixinAdapterError } from "./errors.js";
import {
  CDN_BASE_URL,
  MessageType,
  TypingStatus,
  buildFileMessageReq,
  buildImageMessageReq,
  buildTextMessageReq,
  buildVideoMessageReq,
  downloadAndDecryptBuffer,
  generateId,
  getConfig,
  getUpdates,
  notifyStart,
  notifyStop,
  sendMessage,
  sendTyping,
  summarizeMessage,
} from "./ilink.js";
import { detectMediaKind, fetchRemoteBuffer, guessExt, uploadMedia } from "./media.js";
import {
  defaultStateDir,
  getContextToken,
  lastPeerUserId,
  loadCredentials,
  loadState,
  mediaDir,
  rememberContextToken,
  saveState,
} from "./store.js";

export function requireSession(stateDir = defaultStateDir()) {
  const creds = loadCredentials(stateDir);
  if (!creds) {
    const err = new WeixinAdapterError(
      "Not logged in. Run in a real terminal: weixin-grokbot login   or   node src/cli.js login  (this shows a WeChat QR code). Do not start bind/login from the MCP server.",
      { code: "NOT_LOGGED_IN" },
    );
    throw err;
  }
  const cfg = loadConfig();
  return {
    creds,
    stateDir,
    cfg,
    api: {
      baseUrl: creds.baseurl,
      token: creds.bot_token,
      botAgent: cfg.botAgent,
    },
  };
}

function mediaRef(item) {
  if (item.image_item) {
    return {
      kind: "image",
      media: item.image_item.media,
      aeskeyHex: item.image_item.aeskey,
      hint: "image",
      allowPlaintext: true,
    };
  }
  if (item.voice_item) return { kind: "voice", media: item.voice_item.media, hint: "voice" };
  if (item.file_item) {
    return { kind: "file", media: item.file_item.media, hint: item.file_item.file_name || "file" };
  }
  if (item.video_item) return { kind: "video", media: item.video_item.media, hint: "video" };
  return null;
}

async function maybeDownloadMedia(item, stateDir, cdnBaseUrl, timeoutMs) {
  const ref = mediaRef(item);
  if (!ref?.media) return item;
  const media = ref.media;
  const param = media.encrypt_query_param;
  const fullUrl = media.full_url;
  if (!fullUrl && !param) return item;
  const aesKeyBase64 = media.aes_key;
  const aesKeyHex = ref.aeskeyHex;
  if (!aesKeyBase64 && !aesKeyHex && !ref.allowPlaintext) return item;
  try {
    const buf = await downloadAndDecryptBuffer({
      encryptedQueryParam: param,
      aesKeyBase64,
      aesKeyHex,
      cdnBaseUrl: cdnBaseUrl || CDN_BASE_URL,
      fullUrl,
      timeoutMs,
      allowPlaintext: Boolean(ref.allowPlaintext && !aesKeyBase64 && !aesKeyHex),
    });
    const ext = guessExt(buf, ref.hint);
    const file = path.join(mediaDir(stateDir), `${Date.now()}-${ref.kind}${ext}`);
    fs.writeFileSync(file, buf, { mode: 0o600 });
    return { ...item, media_path: file };
  } catch (err) {
    return { ...item, media_error: String(err?.message || err) };
  }
}

export async function pollOnce(options = {}) {
  const { creds, stateDir, api, cfg } = requireSession(options.stateDir);
  const state = loadState(stateDir);
  const resp = await getUpdates({
    ...api,
    get_updates_buf: options.resetCursor ? "" : (state.get_updates_buf ?? ""),
    timeoutMs: options.timeoutMs ?? cfg.longPollTimeoutMs,
  });
  if (resp.get_updates_buf !== undefined) {
    saveState({ get_updates_buf: resp.get_updates_buf }, stateDir);
  }
  if (resp.ret && resp.ret !== 0) {
    return {
      ok: false,
      ret: resp.ret,
      errcode: resp.errcode,
      errmsg: resp.errmsg,
      messages: [],
    };
  }
  const inbound = [];
  for (const raw of resp.msgs ?? []) {
    if (raw.context_token && raw.from_user_id && raw.message_type === MessageType.USER) {
      rememberContextToken(raw.from_user_id, raw.context_token, stateDir);
    }
    const items = [];
    for (const item of raw.item_list ?? []) {
      items.push(await maybeDownloadMedia(item, stateDir, creds.cdn_base_url, cfg.cdnTimeoutMs));
    }
    inbound.push({ ...raw, item_list: items });
  }
  return {
    ok: true,
    ret: resp.ret ?? 0,
    count: inbound.length,
    messages: inbound.map((m) => ({
      ...summarizeMessage(m),
      context_token_cached: Boolean(m.context_token && m.from_user_id),
    })),
  };
}

function resolvePeer(to, stateDir) {
  const peer = to || lastPeerUserId(stateDir);
  if (!peer) {
    throw new WeixinAdapterError(
      "No target user. Poll for an inbound message first, or pass to (usually id@im.wechat).",
      { code: "NO_PEER" },
    );
  }
  return peer;
}

export async function sendText({ to, text, contextToken, stateDir } = {}) {
  if (!text) {
    throw new WeixinAdapterError("sendText requires text", { code: "VALIDATION" });
  }
  const session = requireSession(stateDir);
  const peer = resolvePeer(to, session.stateDir);
  const token = contextToken || getContextToken(peer, session.stateDir);
  const clientId = generateId("grokbot-weixin");
  const body = buildTextMessageReq({ to: peer, text, contextToken: token, clientId });
  const resp = await sendMessage({ ...session.api, body, timeoutMs: session.cfg.apiTimeoutMs });
  return {
    ok: true,
    to: peer,
    client_id: clientId,
    message_id: resp.message_id ?? null,
    had_context_token: Boolean(token),
  };
}

/**
 * Upload a local file (or http(s) URL) and send it as an image, video, or file.
 * An optional caption is sent first as a separate text message, matching official
 * client behavior (docs/protocol.md).
 */
export async function sendMedia(options = {}) {
  const { to, filePath, url, caption, text, type, fileName, contextToken, stateDir } = options;
  const session = requireSession(stateDir);
  const peer = resolvePeer(to, session.stateDir);
  const token = contextToken || getContextToken(peer, session.stateDir);

  let buffer;
  let name = fileName;
  let resolvedPath = filePath;
  if (url && !filePath) {
    const remote = await fetchRemoteBuffer(url, {
      timeoutMs: session.cfg.cdnTimeoutMs,
      maxBytes: session.cfg.maxUploadBytes,
    });
    buffer = remote.buffer;
    name = fileName || remote.fileName;
  } else if (!filePath) {
    throw new WeixinAdapterError("sendMedia requires filePath or url", { code: "VALIDATION" });
  }

  const uploaded = await uploadMedia({
    filePath: resolvedPath,
    buffer,
    fileName: name,
    toUserId: peer,
    baseUrl: session.api.baseUrl,
    token: session.api.token,
    botAgent: session.api.botAgent,
    cdnBaseUrl: session.creds.cdn_base_url,
    kind: type,
    timeoutMs: session.cfg.apiTimeoutMs,
    cdnTimeoutMs: session.cfg.cdnTimeoutMs,
    maxBytes: session.cfg.maxUploadBytes,
  });

  const kind = type || uploaded.kind || detectMediaKind({ filePath: resolvedPath, fileName: uploaded.fileName });
  const results = [];
  const captionText = caption ?? text;
  if (captionText) {
    results.push(await sendText({ to: peer, text: captionText, contextToken: token, stateDir: session.stateDir }));
  }

  const clientId = generateId("grokbot-weixin");
  const builders = { image: buildImageMessageReq, video: buildVideoMessageReq, file: buildFileMessageReq };
  const build = builders[kind] || buildFileMessageReq;
  const body = build({
    to: peer,
    uploaded,
    fileName: uploaded.fileName,
    contextToken: token,
    clientId,
  });
  const resp = await sendMessage({ ...session.api, body, timeoutMs: session.cfg.apiTimeoutMs });
  results.push({
    ok: true,
    to: peer,
    kind,
    client_id: clientId,
    message_id: resp.message_id ?? null,
    file_name: uploaded.fileName,
    file_size: uploaded.fileSize,
    had_context_token: Boolean(token),
  });
  return {
    ok: true,
    to: peer,
    kind,
    file_name: uploaded.fileName,
    file_size: uploaded.fileSize,
    had_context_token: Boolean(token),
    caption_sent: Boolean(captionText),
    messages: results,
    message_id: results[results.length - 1].message_id,
    client_id: clientId,
  };
}

export async function typing({ to, status = TypingStatus.TYPING, stateDir } = {}) {
  const session = requireSession(stateDir);
  const peer = resolvePeer(to, session.stateDir);
  const state = loadState(session.stateDir);
  let ticket = state.typing_tickets?.[peer];
  if (!ticket) {
    const cfg = await getConfig({
      ...session.api,
      ilinkUserId: peer,
      contextToken: getContextToken(peer, session.stateDir),
      timeoutMs: session.cfg.configTimeoutMs,
    });
    if (cfg.ret && cfg.ret !== 0) {
      throw new WeixinAdapterError(`getConfig ret=${cfg.ret} errmsg=${cfg.errmsg ?? "(none)"}`, {
        code: "API_ERROR",
        ret: cfg.ret,
        errcode: cfg.errcode,
      });
    }
    ticket = cfg.typing_ticket;
    if (ticket) {
      saveState(
        { typing_tickets: { ...(state.typing_tickets || {}), [peer]: ticket } },
        session.stateDir,
      );
    }
  }
  if (!ticket) {
    throw new WeixinAdapterError("getConfig did not return typing_ticket", { code: "API_ERROR" });
  }
  await sendTyping({
    ...session.api,
    timeoutMs: session.cfg.configTimeoutMs,
    body: { ilink_user_id: peer, typing_ticket: ticket, status },
  });
  return { ok: true, to: peer, status };
}

export async function lifecycle(kind, stateDir) {
  const session = requireSession(stateDir);
  if (kind === "start") return notifyStart({ ...session.api, timeoutMs: session.cfg.configTimeoutMs });
  if (kind === "stop") return notifyStop({ ...session.api, timeoutMs: session.cfg.configTimeoutMs });
  throw new WeixinAdapterError(`unknown lifecycle ${kind}`, { code: "VALIDATION" });
}
