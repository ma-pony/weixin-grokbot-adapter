/**
 * Optional long-poll loop that forwards inbound messages to a caller-supplied
 * webhook. This is not required for the MCP or CLI send/poll flow.
 *
 * Configuration (no secrets are hardcoded):
 *   WEIXIN_FORWARD_WEBHOOK_URL      required
 *   WEIXIN_FORWARD_WEBHOOK_SECRET    required (sent as Authorization: Bearer <secret>
 *                                    unless you change the header/scheme)
 *   WEIXIN_FORWARD_WEBHOOK_HEADER    default Authorization
 *   WEIXIN_FORWARD_WEBHOOK_SCHEME    default Bearer; use an empty value to send the
 *                                    secret as the raw header value
 *   WEIXIN_FORWARD_POLL_TIMEOUT_MS   default 35000
 *   WEIXIN_FORWARD_RETRY_MS          default 5000
 *   WEIXIN_GROKBOT_STATE_DIR         same state directory as the rest of the adapter
 *
 * This module does not start a loop when imported. Use `node src/cli.js forward`
 * or call runForwardPoller().
 */
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { WeixinAdapterError, redactSecrets } from "./errors.js";
import { pollOnce } from "./session.js";

export function forwarderConfig(env = process.env) {
  const cfg = loadConfig(env);
  return {
    webhookUrl: cfg.webhookUrl,
    webhookSecret: cfg.webhookSecret,
    webhookHeader: cfg.webhookHeader || "Authorization",
    webhookScheme: cfg.webhookScheme,
    pollTimeoutMs: cfg.forwardPollTimeoutMs,
    retryMs: cfg.forwardRetryMs,
    stateDir: cfg.stateDir,
  };
}

export function assertForwarderConfig(cfg) {
  if (!cfg.webhookUrl || !cfg.webhookSecret) {
    throw new WeixinAdapterError(
      "Webhook forwarder requires WEIXIN_FORWARD_WEBHOOK_URL and WEIXIN_FORWARD_WEBHOOK_SECRET",
      { code: "MISSING_CONFIG" },
    );
  }
}

export function payloadFrom(result) {
  const messages = (result.messages || []).map((m) => ({
    message_id: m.message_id,
    from_user_id: m.from_user_id,
    to_user_id: m.to_user_id,
    message_type: m.message_type,
    create_time_ms: m.create_time_ms,
    items: (m.items || []).map((i) => ({
      type: i.type,
      type_name: i.type_name,
      text: i.text,
      voice_text: i.voice_text,
      file_name: i.file_name,
      has_image: i.has_image,
      has_video: i.has_video,
      has_voice: i.has_voice,
      has_file: i.has_file,
      media_path: i.media_path,
    })),
  }));
  return { source: "weixin-grokbot-adapter", count: messages.length, messages };
}

export function buildWebhookHeaders(cfg) {
  const headers = { "Content-Type": "application/json" };
  const scheme = cfg.webhookScheme ?? "Bearer";
  const value = scheme ? `${scheme} ${cfg.webhookSecret}` : cfg.webhookSecret;
  headers[cfg.webhookHeader || "Authorization"] = value;
  return headers;
}

export async function postWebhook(body, cfg) {
  assertForwarderConfig(cfg);
  const res = await fetch(cfg.webhookUrl, {
    method: "POST",
    headers: buildWebhookHeaders(cfg),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = redactSecrets(await res.text().catch(() => "")).slice(0, 200);
    throw new WeixinAdapterError(`webhook ${res.status} ${text}`, {
      code: "WEBHOOK_ERROR",
      status: res.status,
    });
  }
}

export async function runForwardPoller(options = {}) {
  const cfg = { ...forwarderConfig(options.env), ...options };
  assertForwarderConfig(cfg);
  const log = options.log || console;
  const poll = options.poll || ((opts) => pollOnce(opts));
  const post = options.post || ((body) => postWebhook(body, cfg));
  const shouldContinue = options.shouldContinue || (() => true);

  log.info?.("weixin forward poller started", new Date().toISOString()) ||
    log.log?.("weixin forward poller started", new Date().toISOString());

  while (shouldContinue()) {
    try {
      const result = await poll({ timeoutMs: cfg.pollTimeoutMs, stateDir: cfg.stateDir });
      if (result?.ok && result.count > 0) {
        await post(payloadFrom(result));
        log.info?.("forwarded", result.count, "messages", new Date().toISOString()) ||
          log.log?.("forwarded", result.count, "messages", new Date().toISOString());
      }
    } catch (err) {
      const message = redactSecrets(err?.message || err);
      log.error?.("poll/forward error", message) || log.log?.("poll/forward error", message);
      await new Promise((r) => setTimeout(r, cfg.retryMs));
    }
  }
}

const isDirect = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirect) {
  runForwardPoller().catch((err) => {
    process.stderr.write(redactSecrets(String(err?.stack || err)) + "\n");
    process.exit(1);
  });
}
