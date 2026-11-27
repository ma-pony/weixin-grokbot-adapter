# Contributing

Thanks for helping improve this adapter. The goal is a small, well-tested, zero-dependency Node.js client for WeChat ClawBot — using the official Weixin iLink protocol — that Grok Bot and Cursor can run as a local MCP stdio server.

## Setup

- Node.js 20 or newer
- Clone this repository and run tests with `npm test` or `node --test test/*.test.js`
- Do not install OpenClaw or `@tencent-weixin/openclaw-weixin-cli` as part of development or CI

Optional: `npm install qrcode-terminal` if you want to try the login QR rendering locally.

## Protocol changes

Prefer [Tencent/openclaw-weixin](https://github.com/Tencent/openclaw-weixin) `docs/protocol.md` (this repo tracks `3.0.0-beta-1`) over guesswork. When the official protocol adds a field, add a focused unit test that locks the request or response shape.

Reimplement against the documented HTTP JSON API. Do not copy OpenClaw plugin-sdk, Gateway, or CLI code, and do not take a runtime dependency on those packages.

## Code style

- Plain Node.js ESM (`"type": "module"`). Stay on the standard library unless a dependency is discussed and documented.
- Keep login out of the MCP server. `src/login.js` must only be loaded from the `login` CLI command.
- Failures should use `WeixinAdapterError` with a stable `code` where practical, and go through `redactSecrets` before they are printed.
- Configuration belongs in environment variables (see `src/config.js`), not hardcoded paths, webhook URLs, or tokens.

## Tests and secrets

- Add or update tests in `test/` for protocol helpers, upload retries, MCP method handling, and the optional forwarder.
- Never commit `credentials.json`, state directories, `.env` files with real values, bot tokens, webhook secrets, personal WeChat IDs, or machine-specific home paths.
- `test/repo-hygiene.test.js` fails the build if known secret or personal-path patterns appear. If you need to mention a pattern in a test, keep it in that file only.

Do not run `login` in CI, and do not point tests at the live iLink production API with real accounts.

## Pull requests

- Describe the protocol behavior you are implementing or fixing, and how you tested it.
- Keep the public CLI and MCP tool names stable unless the README and changelog are updated in the same change.
- Update `CHANGELOG.md` for user-visible changes.

## Releasing (maintainers)

This repository is set up so it *can* be published, but publishing is a separate, intentional step:

1. Confirm `npm test` passes on Node 20+.
2. Set `repository`, `homepage`, and `bugs` in `package.json` to the public GitHub (or other) URL.
3. Review the tarball with `npm pack --dry-run` and confirm credentials or state files are not included (`files` in `package.json` plus `.gitignore`).
4. Tag a version that matches `ADAPTER_VERSION` in `src/ilink.js` / `package.json`, then publish to npm and push the tag. Do not bump those versions independently.
