/**
 * Minimal MCP stdio server (JSON-RPC 2.0). No extra npm dependencies.
 * Intended for Grok Bot / Cursor as a local stdio MCP connector.
 * Does not start QR login; login is a separate CLI command.
 */
import { WeixinAdapterError, redactSecrets } from "./errors.js";
import { ADAPTER_VERSION, TypingStatus } from "./ilink.js";
import { pollOnce, sendMedia, sendText, typing } from "./session.js";
import { publicStatus } from "./store.js";

export const TOOLS = [
  {
    name: "weixin_status",
    description:
      "Show whether this machine has a saved Weixin iLink bot token, and the local state directory. Does not start login or show a QR code.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "weixin_poll",
    description:
      "One getUpdates long-poll cycle (default ~35s). Returns new inbound Weixin messages and caches context_token. Empty result is normal when nobody wrote. Requires a prior CLI login.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        timeoutMs: { type: "number", description: "Client long-poll timeout in ms (default 35000)." },
        resetCursor: { type: "boolean", description: "If true, send an empty get_updates_buf." },
      },
    },
  },
  {
    name: "weixin_send",
    description:
      "Send a text message to a Weixin user via ilink/bot/sendmessage. Defaults to the last inbound peer. A cached context_token is attached when available.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["text"],
      properties: {
        text: { type: "string", description: "Plain text to send." },
        to: { type: "string", description: "Recipient id, usually from an inbound From field (id@im.wechat)." },
        context_token: { type: "string", description: "Override the cached context_token." },
      },
    },
  },
  {
    name: "weixin_send_media",
    description:
      "Upload a local file (or an http(s) URL) to the Weixin CDN and send it as an image, video, or file attachment. Optional caption is sent as a separate text message first. Requires a prior CLI login.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        path: { type: "string", description: "Absolute or relative path of a local file on this machine." },
        url: { type: "string", description: "http(s) URL to download and then upload. Ignored if path is set." },
        to: { type: "string", description: "Recipient id, usually id@im.wechat. Defaults to the last inbound peer." },
        caption: { type: "string", description: "Optional text sent as a separate message before the media." },
        type: {
          type: "string",
          enum: ["image", "video", "file"],
          description: "Override automatic type detection from the file extension or bytes.",
        },
        context_token: { type: "string", description: "Override the cached context_token." },
      },
    },
  },
  {
    name: "weixin_typing",
    description: "Show or cancel the official typing indicator for a user (ilink/bot/sendtyping).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        to: { type: "string" },
        cancel: { type: "boolean", description: "If true, send status=2 (cancel)." },
      },
    },
  },
];

function okText(obj) {
  return { content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] };
}

function errText(err) {
  const message = redactSecrets(err instanceof Error ? err.message : String(err));
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

export async function callTool(name, args = {}) {
  switch (name) {
    case "weixin_status":
      return okText(publicStatus());
    case "weixin_poll":
      return okText(await pollOnce({ timeoutMs: args.timeoutMs, resetCursor: args.resetCursor }));
    case "weixin_send":
      return okText(
        await sendText({ to: args.to, text: args.text, contextToken: args.context_token }),
      );
    case "weixin_send_media":
      if (!args.path && !args.url) {
        return errText(new WeixinAdapterError("weixin_send_media requires path or url", { code: "VALIDATION" }));
      }
      return okText(
        await sendMedia({
          to: args.to,
          filePath: args.path,
          url: args.url,
          caption: args.caption,
          type: args.type,
          contextToken: args.context_token,
        }),
      );
    case "weixin_typing":
      return okText(
        await typing({
          to: args.to,
          status: args.cancel ? TypingStatus.CANCEL : TypingStatus.TYPING,
        }),
      );
    default:
      return errText(new Error(`Unknown tool: ${name}`));
  }
}

/**
 * Handle one JSON-RPC message. Returns a response object, or null for notifications.
 */
export async function handleRpc(msg) {
  if (!msg || msg.jsonrpc !== "2.0") return null;
  const { id, method, params } = msg;
  if (method === "initialize") {
    return resultReply(id, {
      protocolVersion: params?.protocolVersion || "2024-11-05",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "weixin-grokbot-adapter", version: ADAPTER_VERSION },
    });
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") return null;
  if (method === "ping") {
    if (id !== undefined) return resultReply(id, {});
    return null;
  }
  if (method === "tools/list") {
    return resultReply(id, { tools: TOOLS });
  }
  if (method === "tools/call") {
    try {
      const result = await callTool(params?.name, params?.arguments || {});
      return resultReply(id, result);
    } catch (err) {
      return resultReply(id, errText(err));
    }
  }
  if (id !== undefined) {
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
  return null;
}

function resultReply(id, result) {
  return { jsonrpc: "2.0", id, result };
}

export function encodeMcpMessage(msg, useContentLength) {
  const json = JSON.stringify(msg);
  if (useContentLength) {
    return `Content-Length: ${Buffer.byteLength(json, "utf-8")}\r\n\r\n${json}`;
  }
  return json + "\n";
}

/**
 * Support both Content-Length framed MCP and newline-delimited JSON-RPC.
 * Request handling is serialized so overlapping stdin chunks cannot interleave.
 */
export async function runMcpStdio({ stdin = process.stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  stdin.setEncoding("utf8");
  let buf = "";
  let expected = null;
  let framed = null;
  let useContentLength = false;
  let chain = Promise.resolve();

  const writeMessage = (msg) => {
    stdout.write(encodeMcpMessage(msg, useContentLength));
  };

  const consumeLineMode = async () => {
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try {
        const reply = await handleRpc(JSON.parse(line));
        if (reply) writeMessage(reply);
      } catch (err) {
        stderr.write(`mcp parse error: ${redactSecrets(err)}\n`);
      }
    }
  };

  const consumeFramed = async () => {
    while (true) {
      if (expected == null) {
        const sep = buf.indexOf("\r\n\r\n");
        if (sep < 0) return;
        const header = buf.slice(0, sep);
        const m = header.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          buf = buf.slice(sep + 4);
          continue;
        }
        expected = Number(m[1]);
        buf = buf.slice(sep + 4);
      }
      const raw = Buffer.from(buf, "utf8");
      if (raw.length < expected) return;
      const body = raw.subarray(0, expected).toString("utf8");
      buf = raw.subarray(expected).toString("utf8");
      expected = null;
      try {
        const reply = await handleRpc(JSON.parse(body));
        if (reply) writeMessage(reply);
      } catch (err) {
        stderr.write(`mcp parse error: ${redactSecrets(err)}\n`);
      }
    }
  };

  stdin.on("data", (chunk) => {
    chain = chain
      .then(async () => {
        buf += chunk;
        if (framed == null) {
          framed = /^\s*Content-Length:/i.test(buf) || buf.includes("Content-Length:");
          useContentLength = framed;
        }
        if (framed) await consumeFramed();
        else await consumeLineMode();
      })
      .catch((err) => {
        stderr.write(`mcp error: ${redactSecrets(err)}\n`);
      });
  });
  stdin.on("end", () => {
    chain.finally(() => process.exit(0));
  });
  return { ready: () => chain };
}
