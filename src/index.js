/**
 * Public library surface. Most users will run the CLI or MCP server instead:
 *   npx weixin-grokbot login
 *   npx weixin-grokbot mcp
 */
export { loadConfig, defaultStateDir } from "./config.js";
export { WeixinAdapterError, redactSecrets } from "./errors.js";
export {
  ADAPTER_VERSION,
  CHANNEL_VERSION,
  CDN_BASE_URL,
  DEFAULT_BASE_URL,
  DEFAULT_BOT_AGENT,
  ILINK_APP_CLIENT_VERSION,
  MessageItemType,
  MessageState,
  MessageType,
  TypingStatus,
  UPSTREAM_PLUGIN_VERSION,
  UploadMediaType,
  aesEcbPaddedSize,
  buildBaseInfo,
  buildCdnDownloadUrl,
  buildCdnUploadUrl,
  buildFileMessageReq,
  buildImageMessageReq,
  buildTextMessageReq,
  buildVideoMessageReq,
  decryptAesEcb,
  encryptAesEcb,
  generateId,
  getConfig,
  getUpdates,
  getUploadUrl,
  parseAesKey,
  parseWeixinApiJson,
  sanitizeBotAgent,
  sendMessage,
  sendTyping,
  summarizeMessage,
} from "./ilink.js";
export { detectMediaKind, fetchRemoteBuffer, uploadBufferToCdn, uploadMedia } from "./media.js";
export { lifecycle, pollOnce, requireSession, sendMedia, sendText, typing } from "./session.js";
export {
  clearCredentials,
  getContextToken,
  lastPeerUserId,
  loadCredentials,
  publicStatus,
  rememberContextToken,
  saveCredentials,
} from "./store.js";
export { TOOLS, callTool, handleRpc } from "./mcp-server.js";
export {
  assertForwarderConfig,
  buildWebhookHeaders,
  forwarderConfig,
  payloadFrom,
  postWebhook,
  runForwardPoller,
} from "./forward-poller.js";
export { main, usage } from "./cli.js";
