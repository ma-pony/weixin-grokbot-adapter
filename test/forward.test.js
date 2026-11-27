import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertForwarderConfig,
  buildWebhookHeaders,
  forwarderConfig,
  payloadFrom,
  postWebhook,
  runForwardPoller,
} from "../src/forward-poller.js";

test("forwarder config is fully env-driven and has no hardcoded secrets", () => {
  const cfg = forwarderConfig({
    WEIXIN_FORWARD_WEBHOOK_URL: "https://example.invalid/hooks/weixin",
    WEIXIN_FORWARD_WEBHOOK_SECRET: "s3cret",
    WEIXIN_FORWARD_WEBHOOK_HEADER: "X-Hook-Token",
    WEIXIN_FORWARD_WEBHOOK_SCHEME: "",
    WEIXIN_FORWARD_RETRY_MS: "2500",
  });
  assert.equal(cfg.webhookUrl, "https://example.invalid/hooks/weixin");
  assert.equal(cfg.webhookSecret, "s3cret");
  assert.equal(cfg.webhookHeader, "X-Hook-Token");
  assert.equal(cfg.webhookScheme, "");
  assert.equal(cfg.retryMs, 2500);
  const headers = buildWebhookHeaders(cfg);
  assert.equal(headers["X-Hook-Token"], "s3cret");
  assert.equal(buildWebhookHeaders({ ...cfg, webhookHeader: "Authorization", webhookScheme: "Bearer" }).Authorization, "Bearer s3cret");
});

test("assertForwarderConfig requires url and secret", () => {
  assert.throws(() => assertForwarderConfig({ webhookUrl: "", webhookSecret: "" }), /WEIXIN_FORWARD_WEBHOOK/);
});

test("payloadFrom keeps message summaries and does not invent secrets", () => {
  const body = payloadFrom({
    messages: [
      {
        message_id: "1",
        from_user_id: "peer@im.wechat",
        to_user_id: "bot@im.wechat",
        message_type: 1,
        items: [{ type: 1, type_name: "text", text: "hi" }],
      },
    ],
  });
  assert.equal(body.source, "weixin-grokbot-adapter");
  assert.equal(body.count, 1);
  assert.equal(body.messages[0].items[0].text, "hi");
  assert.ok(!JSON.stringify(body).includes("bot_token"));
});

test("postWebhook sends JSON and surfaces HTTP errors", async () => {
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    seen.push({ url, opts });
    return new Response("nope", { status: 500 });
  };
  try {
    await assert.rejects(
      () =>
        postWebhook(
          { source: "weixin-grokbot-adapter", count: 0, messages: [] },
          { webhookUrl: "https://example.invalid/hook", webhookSecret: "s", webhookHeader: "Authorization", webhookScheme: "Bearer" },
        ),
      /webhook 500/,
    );
    assert.equal(seen[0].url, "https://example.invalid/hook");
    assert.equal(seen[0].opts.headers.Authorization, "Bearer s");
  } finally {
    globalThis.fetch = original;
  }
});

test("runForwardPoller posts only when poll returns messages", async () => {
  const posts = [];
  let polls = 0;
  await runForwardPoller({
    webhookUrl: "https://example.invalid/hook",
    webhookSecret: "s",
    pollTimeoutMs: 10,
    retryMs: 1,
    log: { info() {}, log() {}, error() {} },
    shouldContinue: () => {
      polls += 1;
      return polls <= 2;
    },
    poll: async () => {
      if (polls === 1) return { ok: true, count: 0, messages: [] };
      return {
        ok: true,
        count: 1,
        messages: [{ message_id: "9", items: [{ type: 1, type_name: "text", text: "hello" }] }],
      };
    },
    post: async (body) => {
      posts.push(body);
    },
  });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].count, 1);
  assert.equal(posts[0].messages[0].items[0].text, "hello");
});
