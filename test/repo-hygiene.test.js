import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

test("repository does not contain personal secrets, machine paths, or one-off webhook names", () => {
  const files = walk(root);
  const banned = [
    /ROUTINE_WEBHOOK_SECRET/i,
    /116D0E35C52F/,
    /\/Users\/rccpony\//,
    /hooks\.grok\.com/i,
    /xai\.com\/api\/webhooks/i,
  ];
  const offenders = [];
  for (const file of files) {
    const rel = path.relative(root, file);
    if (rel.startsWith("test" + path.sep) || rel === "test/repo-hygiene.test.js") continue;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue;
    for (const re of banned) {
      if (re.test(text)) offenders.push(`${rel} matches ${re}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("gitignore covers credentials, state, env, and logs", () => {
  const gi = readFileSync(path.join(root, ".gitignore"), "utf8");
  for (const line of [".env", "credentials.json", "context-tokens.json", "state.json", "*.log", "node_modules/", ".weixin-grokbot-adapter/"]) {
    assert.ok(gi.includes(line), `missing ${line}`);
  }
});
