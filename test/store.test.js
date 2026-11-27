import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import {
  clearCredentials,
  getContextToken,
  loadCredentials,
  publicStatus,
  rememberContextToken,
  saveCredentials,
} from "../src/store.js";

test("store writes credentials with 600-ish perms and hides token in status", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "weixin-grokbot-"));
  try {
    assert.equal(publicStatus(dir).logged_in, false);
    saveCredentials(
      {
        bot_token: "super-secret",
        ilink_bot_id: "bot1",
        ilink_user_id: "user1",
        baseurl: "https://ilinkai.weixin.qq.com",
      },
      dir,
    );
    const loaded = loadCredentials(dir);
    assert.equal(loaded.bot_token, "super-secret");
    const st = publicStatus(dir);
    assert.equal(st.logged_in, true);
    assert.equal(st.has_bot_token, true);
    assert.ok(!JSON.stringify(st).includes("super-secret"));
    rememberContextToken("peer@im.wechat", "ctx-secret", dir);
    assert.equal(getContextToken("peer@im.wechat", dir), "ctx-secret");
    assert.ok(!JSON.stringify(publicStatus(dir)).includes("ctx-secret"));
    const credPath = path.join(dir, "credentials.json");
    const raw = readFileSync(credPath, "utf8");
    assert.ok(raw.includes("super-secret"));
    const mode = statSync(credPath).mode & 0o777;
    assert.equal(mode, 0o600);
    clearCredentials(dir);
    assert.equal(publicStatus(dir).logged_in, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig reads generalized env vars with defaults", () => {
  const cfg = loadConfig({
    WEIXIN_GROKBOT_STATE_DIR: "/tmp/custom-weixin-state",
    WEIXIN_GROKBOT_BASE_URL: "https://example.invalid/ilink",
    WEIXIN_GROKBOT_CDN_BASE_URL: "https://example.invalid/cdn/c2c",
    WEIXIN_FORWARD_WEBHOOK_URL: "https://example.invalid/hook",
    WEIXIN_FORWARD_WEBHOOK_SECRET: "hook-secret",
    WEIXIN_GROKBOT_LONG_POLL_TIMEOUT_MS: "12000",
  });
  assert.equal(cfg.stateDir, "/tmp/custom-weixin-state");
  assert.equal(cfg.baseUrl, "https://example.invalid/ilink");
  assert.equal(cfg.cdnBaseUrl, "https://example.invalid/cdn/c2c");
  assert.equal(cfg.webhookUrl, "https://example.invalid/hook");
  assert.equal(cfg.webhookSecret, "hook-secret");
  assert.equal(cfg.longPollTimeoutMs, 12000);
  const defaults = loadConfig({});
  assert.match(defaults.stateDir, /\.weixin-grokbot-adapter$/);
  assert.equal(defaults.baseUrl, "https://ilinkai.weixin.qq.com");
});
