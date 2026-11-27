import assert from "node:assert/strict";
import { test } from "node:test";
import { ADAPTER_VERSION } from "../src/ilink.js";
import { TOOLS, encodeMcpMessage, handleRpc } from "../src/mcp-server.js";

test("tools/list includes status, poll, send, send_media, typing and not login", async () => {
  const names = TOOLS.map((t) => t.name);
  assert.deepEqual(names, [
    "weixin_status",
    "weixin_poll",
    "weixin_send",
    "weixin_send_media",
    "weixin_typing",
  ]);
  assert.ok(!names.includes("weixin_login"));
  const reply = await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(reply.result.tools.length, 5);
});

test("initialize advertises the adapter and does not imply a login tool", async () => {
  const reply = await handleRpc({
    jsonrpc: "2.0",
    id: 7,
    method: "initialize",
    params: { protocolVersion: "2024-11-05" },
  });
  assert.equal(reply.result.serverInfo.name, "weixin-grokbot-adapter");
  assert.equal(reply.result.serverInfo.version, ADAPTER_VERSION);
  assert.equal(reply.result.capabilities.tools.listChanged, false);
});

test("notifications produce no response and unknown methods error", async () => {
  assert.equal(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const err = await handleRpc({ jsonrpc: "2.0", id: 3, method: "nope/thing" });
  assert.equal(err.error.code, -32601);
});

test("weixin_send_media validates input without starting login", async () => {
  const reply = await handleRpc({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "weixin_send_media", arguments: {} },
  });
  assert.equal(reply.result.isError, true);
  assert.match(reply.result.content[0].text, /path or url/);
});

test("unknown tool is returned as a tool error, not a crash", async () => {
  const reply = await handleRpc({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "weixin_login", arguments: {} },
  });
  assert.equal(reply.result.isError, true);
  assert.match(reply.result.content[0].text, /Unknown tool/);
});

test("encodeMcpMessage supports both framing styles", () => {
  const msg = { jsonrpc: "2.0", id: 1, result: {} };
  const lined = encodeMcpMessage(msg, false);
  assert.equal(lined, '{"jsonrpc":"2.0","id":1,"result":{}}\n');
  const framed = encodeMcpMessage(msg, true);
  assert.match(framed, /^Content-Length: \d+\r\n\r\n/);
});
