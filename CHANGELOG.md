# Changelog

## 1.1.0

First public packaging of the standalone adapter, with feature and documentation work on top of the original private 1.0.0 snapshot.

### Added

- Outbound image, video, and file sending: `getuploadurl`, AES-128-ECB encryption, CDN `POST`, and `sendmessage` media items. Available as `weixin-grokbot send-media` and the MCP tool `weixin_send_media` (local path or `http(s)` URL, optional caption).
- Generalized optional webhook forwarder (`weixin-grokbot forward`) configured only through environment variables (`WEIXIN_FORWARD_WEBHOOK_URL`, `WEIXIN_FORWARD_WEBHOOK_SECRET`, and optional header/scheme/timing). The module no longer starts a loop on import and is not tied to a single deployment.
- `logout` and `notify start|stop` CLI commands.
- `src/config.js` for state directory, API/CDN base URLs, bot agent, timeouts, and upload size limits.
- Structured `WeixinAdapterError` and secret redaction in CLI, MCP, and webhook error paths.
- Library entry point (`src/index.js`) and publish-oriented `package.json` metadata.
- CONTRIBUTING, changelog, Chinese README, `.env.example`, and a broader Node.js test suite (`node:test`).

### Changed

- MCP stdio handling is serialized so overlapping stdin chunks cannot interleave.
- Inbound image items without an AES key are saved as plaintext when the official download rules allow it.
- README and CLI help no longer assume a particular machine’s Node path or a private webhook.

### Security

- Credentials remain mode `600` in a mode `700` state directory. Status output still hides `bot_token` and cached context tokens.
- Login remains CLI-only; the MCP server does not expose a login tool.

## 1.0.0

Internal snapshot: stdio MCP (`weixin_status`, `weixin_poll`, `weixin_send`, `weixin_typing`), CLI login/poll/send/typing, inbound media download, and a deployment-specific forwarder. Outbound media upload was not implemented.
