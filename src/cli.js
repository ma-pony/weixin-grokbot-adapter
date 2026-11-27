#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultStateDir, loadConfig } from "./config.js";
import { WeixinAdapterError, redactSecrets } from "./errors.js";
import { ADAPTER_VERSION, CHANNEL_VERSION, TypingStatus } from "./ilink.js";
import { runMcpStdio } from "./mcp-server.js";
import { lifecycle, pollOnce, sendMedia, sendText, typing } from "./session.js";
import { clearCredentials, publicStatus } from "./store.js";

function usage() {
  const cliPath = join(dirname(fileURLToPath(import.meta.url)), "cli.js");
  return `weixin-grokbot-adapter ${ADAPTER_VERSION}
Standalone WeChat ClawBot adapter for Grok Bot / Cursor as a local MCP stdio server.
Does not depend on or install OpenClaw. Uses the official iLink protocol (Tencent/openclaw-weixin ${CHANNEL_VERSION}).

Usage:
  weixin-grokbot status                         Show whether local credentials exist (no QR code)
  weixin-grokbot login                          Scan a QR code in a real terminal to bind
  weixin-grokbot logout                         Delete local credentials and session state
  weixin-grokbot mcp                            Start the MCP stdio server
  weixin-grokbot poll [--timeout MS] [--reset-cursor]
  weixin-grokbot send --text TEXT [--to USER]
  weixin-grokbot send-media --file PATH|--url URL [--to USER] [--caption TEXT] [--type image|video|file]
  weixin-grokbot typing [--to USER] [--cancel]
  weixin-grokbot forward                        Optional webhook forwarder (see env below)
  weixin-grokbot notify start|stop              Optional lifecycle notifyStart / notifyStop
  weixin-grokbot help

You can also run: node src/cli.js <command>

Environment:
  WEIXIN_GROKBOT_STATE_DIR             default ~/.weixin-grokbot-adapter
  WEIXIN_GROKBOT_BASE_URL              default https://ilinkai.weixin.qq.com
  WEIXIN_GROKBOT_CDN_BASE_URL          default https://novac2c.cdn.weixin.qq.com/c2c
  WEIXIN_GROKBOT_BOT_AGENT             default GrokBotAdapter/${ADAPTER_VERSION}
  WEIXIN_GROKBOT_LONG_POLL_TIMEOUT_MS  default 35000
  WEIXIN_GROKBOT_API_TIMEOUT_MS        default 15000
  WEIXIN_GROKBOT_MAX_UPLOAD_BYTES      default 104857600
  WEIXIN_FORWARD_WEBHOOK_URL           required for the optional forwarder
  WEIXIN_FORWARD_WEBHOOK_SECRET        required for the optional forwarder

Grok Bot / Cursor MCP (add a local stdio connector; do not auto-run login):
  command: node
  args:    ["${cliPath}", "mcp"]
  Log in from a real terminal first.
`;
}

function argValue(args, name) {
  const i = args.indexOf(name);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  const pref = `${name}=`;
  const hit = args.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : undefined;
}

export async function main(argv, io = {}) {
  const out = io.stdout || process.stdout;
  const args = argv.slice(2);
  const cmd = args[0] || "help";
  const stateDir = defaultStateDir();

  if (cmd === "help" || cmd === "-h" || cmd === "--help") {
    out.write(usage());
    return 0;
  }
  if (cmd === "status") {
    out.write(JSON.stringify(publicStatus(stateDir), null, 2) + "\n");
    return 0;
  }
  if (cmd === "mcp") {
    await runMcpStdio();
    return 0;
  }
  if (cmd === "poll") {
    const timeoutMs = argValue(args, "--timeout") ? Number(argValue(args, "--timeout")) : undefined;
    const result = await pollOnce({
      stateDir,
      timeoutMs,
      resetCursor: args.includes("--reset-cursor"),
    });
    out.write(JSON.stringify(result, null, 2) + "\n");
    return 0;
  }
  if (cmd === "send") {
    const text = argValue(args, "--text");
    if (!text) throw new WeixinAdapterError("send requires --text", { code: "VALIDATION" });
    const result = await sendText({ stateDir, text, to: argValue(args, "--to") });
    out.write(JSON.stringify(result, null, 2) + "\n");
    return 0;
  }
  if (cmd === "send-media") {
    const file = argValue(args, "--file");
    const url = argValue(args, "--url");
    if (!file && !url) {
      throw new WeixinAdapterError("send-media requires --file or --url", { code: "VALIDATION" });
    }
    const result = await sendMedia({
      stateDir,
      filePath: file,
      url,
      to: argValue(args, "--to"),
      caption: argValue(args, "--caption"),
      type: argValue(args, "--type"),
    });
    out.write(JSON.stringify(result, null, 2) + "\n");
    return 0;
  }
  if (cmd === "typing") {
    const result = await typing({
      stateDir,
      to: argValue(args, "--to"),
      status: args.includes("--cancel") ? TypingStatus.CANCEL : TypingStatus.TYPING,
    });
    out.write(JSON.stringify(result, null, 2) + "\n");
    return 0;
  }
  if (cmd === "login") {
    const { runLogin } = await import("./login.js");
    await runLogin({ stateDir, verifyPin: args.includes("--verify-pin") ? 1 : 0 });
    return 0;
  }
  if (cmd === "logout") {
    clearCredentials(stateDir);
    out.write(JSON.stringify({ ok: true, logged_in: false, state_dir: stateDir }, null, 2) + "\n");
    return 0;
  }
  if (cmd === "forward") {
    const cfg = loadConfig();
    const { runForwardPoller } = await import("./forward-poller.js");
    await runForwardPoller({ ...cfg, stateDir });
    return 0;
  }
  if (cmd === "notify") {
    const kind = args[1];
    if (kind !== "start" && kind !== "stop") {
      throw new WeixinAdapterError("notify requires start or stop", { code: "VALIDATION" });
    }
    const result = await lifecycle(kind, stateDir);
    out.write(JSON.stringify(result, null, 2) + "\n");
    return 0;
  }
  throw new WeixinAdapterError(`unknown command: ${cmd}\n${usage()}`, { code: "VALIDATION" });
}

const isDirect = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirect) {
  main(process.argv).then((code) => {
    if (typeof code === "number" && code !== 0) process.exit(code);
  }).catch((err) => {
    process.stderr.write(redactSecrets(String(err?.stack || err)) + "\n");
    process.exit(err?.code === "NOT_LOGGED_IN" ? 2 : 1);
  });
}

export { usage };
