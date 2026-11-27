import os from "node:os";
import path from "node:path";
import {
  ADAPTER_VERSION,
  CDN_BASE_URL,
  DEFAULT_API_TIMEOUT_MS,
  DEFAULT_BASE_URL,
  DEFAULT_BOT_AGENT,
  DEFAULT_CONFIG_TIMEOUT_MS,
  DEFAULT_LONG_POLL_TIMEOUT_MS,
} from "./ilink.js";

export const DEFAULT_STATE_DIR_NAME = ".weixin-grokbot-adapter";
export const DEFAULT_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const DEFAULT_FORWARD_RETRY_MS = 5_000;
export const DEFAULT_CDN_TIMEOUT_MS = 60_000;

function envString(env, name, fallback = "") {
  if (!Object.prototype.hasOwnProperty.call(env, name) || env[name] == null) return fallback;
  return String(env[name]).trim();
}

function envNumber(env, name, fallback) {
  const raw = env[name];
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${name} must be a non-negative number, got ${raw}`);
  }
  return n;
}

/**
 * Resolve runtime configuration from the environment.
 * Credential files still override API/CDN base URLs after a successful login
 * (the server may return a redirected baseurl).
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadConfig(env = process.env) {
  return {
    stateDir:
      envString(env, "WEIXIN_GROKBOT_STATE_DIR") ||
      path.join(os.homedir(), DEFAULT_STATE_DIR_NAME),
    baseUrl: envString(env, "WEIXIN_GROKBOT_BASE_URL", DEFAULT_BASE_URL),
    cdnBaseUrl: envString(env, "WEIXIN_GROKBOT_CDN_BASE_URL", CDN_BASE_URL),
    botAgent: envString(env, "WEIXIN_GROKBOT_BOT_AGENT", DEFAULT_BOT_AGENT),
    longPollTimeoutMs: envNumber(
      env,
      "WEIXIN_GROKBOT_LONG_POLL_TIMEOUT_MS",
      DEFAULT_LONG_POLL_TIMEOUT_MS,
    ),
    apiTimeoutMs: envNumber(env, "WEIXIN_GROKBOT_API_TIMEOUT_MS", DEFAULT_API_TIMEOUT_MS),
    configTimeoutMs: envNumber(
      env,
      "WEIXIN_GROKBOT_CONFIG_TIMEOUT_MS",
      DEFAULT_CONFIG_TIMEOUT_MS,
    ),
    cdnTimeoutMs: envNumber(env, "WEIXIN_GROKBOT_CDN_TIMEOUT_MS", DEFAULT_CDN_TIMEOUT_MS),
    maxUploadBytes: envNumber(env, "WEIXIN_GROKBOT_MAX_UPLOAD_BYTES", DEFAULT_MAX_UPLOAD_BYTES),
    webhookUrl: envString(env, "WEIXIN_FORWARD_WEBHOOK_URL"),
    webhookSecret: envString(env, "WEIXIN_FORWARD_WEBHOOK_SECRET"),
    webhookHeader: envString(env, "WEIXIN_FORWARD_WEBHOOK_HEADER", "Authorization"),
    webhookScheme: envString(env, "WEIXIN_FORWARD_WEBHOOK_SCHEME", "Bearer"),
    forwardPollTimeoutMs: envNumber(
      env,
      "WEIXIN_FORWARD_POLL_TIMEOUT_MS",
      DEFAULT_LONG_POLL_TIMEOUT_MS,
    ),
    forwardRetryMs: envNumber(env, "WEIXIN_FORWARD_RETRY_MS", DEFAULT_FORWARD_RETRY_MS),
    adapterVersion: ADAPTER_VERSION,
  };
}

export function defaultStateDir(env = process.env) {
  return loadConfig(env).stateDir;
}
