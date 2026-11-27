import fs from "node:fs";
import path from "node:path";
import { defaultStateDir, loadConfig } from "./config.js";
import { CDN_BASE_URL, DEFAULT_BASE_URL } from "./ilink.js";

export { defaultStateDir };

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function paths(stateDir = defaultStateDir()) {
  return {
    dir: stateDir,
    credentials: path.join(stateDir, "credentials.json"),
    state: path.join(stateDir, "state.json"),
    tokens: path.join(stateDir, "context-tokens.json"),
    media: path.join(stateDir, "media", "inbound"),
  };
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // ignore on platforms that cannot chmod
  }
}

export function loadCredentials(stateDir = defaultStateDir()) {
  const data = readJson(paths(stateDir).credentials, null);
  if (!data || typeof data !== "object") return null;
  if (!data.bot_token) return null;
  const cfg = loadConfig();
  return {
    bot_token: data.bot_token,
    ilink_bot_id: data.ilink_bot_id ?? "",
    ilink_user_id: data.ilink_user_id ?? "",
    baseurl: data.baseurl || cfg.baseUrl || DEFAULT_BASE_URL,
    cdn_base_url: data.cdn_base_url || cfg.cdnBaseUrl || CDN_BASE_URL,
    bound_at: data.bound_at ?? null,
  };
}

export function saveCredentials(creds, stateDir = defaultStateDir()) {
  const cfg = loadConfig();
  writeJson(paths(stateDir).credentials, {
    bot_token: creds.bot_token,
    ilink_bot_id: creds.ilink_bot_id ?? "",
    ilink_user_id: creds.ilink_user_id ?? "",
    baseurl: creds.baseurl || cfg.baseUrl || DEFAULT_BASE_URL,
    cdn_base_url: creds.cdn_base_url || cfg.cdnBaseUrl || CDN_BASE_URL,
    bound_at: creds.bound_at ?? new Date().toISOString(),
  });
}

export function clearCredentials(stateDir = defaultStateDir()) {
  const p = paths(stateDir);
  for (const file of [p.credentials, p.state, p.tokens]) {
    try {
      fs.unlinkSync(file);
    } catch {
      // ignore
    }
  }
}

export function loadState(stateDir = defaultStateDir()) {
  return readJson(paths(stateDir).state, { get_updates_buf: "", typing_tickets: {} });
}

export function saveState(state, stateDir = defaultStateDir()) {
  const current = loadState(stateDir);
  writeJson(paths(stateDir).state, { ...current, ...state });
}

export function loadContextTokens(stateDir = defaultStateDir()) {
  return readJson(paths(stateDir).tokens, {});
}

export function rememberContextToken(userId, token, stateDir = defaultStateDir()) {
  if (!userId || !token) return;
  const all = loadContextTokens(stateDir);
  all[userId] = { context_token: token, updated_at: new Date().toISOString() };
  writeJson(paths(stateDir).tokens, all);
}

export function getContextToken(userId, stateDir = defaultStateDir()) {
  if (!userId) return undefined;
  return loadContextTokens(stateDir)[userId]?.context_token;
}

export function lastPeerUserId(stateDir = defaultStateDir()) {
  const all = loadContextTokens(stateDir);
  let latest = null;
  for (const [userId, rec] of Object.entries(all)) {
    if (!latest || (rec.updated_at || "") > (latest.updated_at || "")) {
      latest = { userId, ...rec };
    }
  }
  return latest?.userId;
}

export function mediaDir(stateDir = defaultStateDir()) {
  const dir = paths(stateDir).media;
  ensureDir(dir);
  return dir;
}

/**
 * Public status never includes bot_token or context tokens.
 */
export function publicStatus(stateDir = defaultStateDir()) {
  const creds = loadCredentials(stateDir);
  if (!creds) {
    return {
      logged_in: false,
      state_dir: stateDir,
      next_step:
        "Run in a real terminal (this will show a WeChat QR code): weixin-grokbot login   or   node src/cli.js login",
    };
  }
  return {
    logged_in: true,
    state_dir: stateDir,
    ilink_bot_id: creds.ilink_bot_id || null,
    ilink_user_id: creds.ilink_user_id || null,
    baseurl: creds.baseurl,
    bound_at: creds.bound_at,
    has_bot_token: true,
    known_peers: Object.keys(loadContextTokens(stateDir)).length,
  };
}
