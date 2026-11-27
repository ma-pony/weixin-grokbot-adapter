import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { main, usage } from "../src/cli.js";
import { redactSecrets, WeixinAdapterError } from "../src/errors.js";

test("CLI help mentions MCP, send-media, forward, and does not mention installing OpenClaw", () => {
  const text = usage();
  assert.match(text, /\bmcp\b/);
  assert.match(text, /send-media/);
  assert.match(text, /forward/);
  assert.match(text, /WEIXIN_GROKBOT_STATE_DIR/);
  assert.match(text, /WEIXIN_FORWARD_WEBHOOK_URL/);
  assert.doesNotMatch(text, /npm install -g openclaw/);
  assert.doesNotMatch(text, /openclaw-weixin-cli install/);
  assert.doesNotMatch(text, /ROUTINE_WEBHOOK_SECRET/);
});

test("help and status work without credentials", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "weixin-cli-"));
  const prev = process.env.WEIXIN_GROKBOT_STATE_DIR;
  process.env.WEIXIN_GROKBOT_STATE_DIR = dir;
  let out = "";
  try {
    await main(["node", "cli.js", "help"], { stdout: { write: (s) => { out += s; } } });
    assert.match(out, /weixin-grokbot-adapter/);
    out = "";
    await main(["node", "cli.js", "status"], { stdout: { write: (s) => { out += s; } } });
    const status = JSON.parse(out);
    assert.equal(status.logged_in, false);
    assert.ok(!JSON.stringify(status).includes("bot_token"));
  } finally {
    if (prev === undefined) delete process.env.WEIXIN_GROKBOT_STATE_DIR;
    else process.env.WEIXIN_GROKBOT_STATE_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("send and send-media validate required flags", async () => {
  await assert.rejects(() => main(["node", "cli.js", "send"]), /--text/);
  await assert.rejects(() => main(["node", "cli.js", "send-media"]), /--file or --url/);
  await assert.rejects(() => main(["node", "cli.js", "not-a-command"]), /unknown command/);
});

test("redactSecrets strips bearer tokens and credential fields", () => {
  const raw = 'Authorization Bearer abcdef.secret.token bot_token=super-secret {"aes_key":"AAAA"}';
  const cleaned = redactSecrets(raw);
  assert.doesNotMatch(cleaned, /abcdef\.secret\.token/);
  assert.doesNotMatch(cleaned, /super-secret/);
  assert.doesNotMatch(cleaned, /AAAA/);
  assert.match(cleaned, /\[redacted\]/);
  const err = new WeixinAdapterError('Bearer leaked-token-value');
  assert.doesNotMatch(err.message, /leaked-token-value/);
});
