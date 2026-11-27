/**
 * Self-bind QR login (official default: promptBindOwner is off).
 * Implements docs/protocol.md "Self bind" and "Poll bind status and the PIN".
 * This module is never auto-run; call it only from `cli.js login` in a real terminal.
 * The MCP server must not import or invoke this flow on startup.
 */
import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { loadConfig } from "./config.js";
import { WeixinAdapterError } from "./errors.js";
import { DEFAULT_BASE_URL, fetchBotQrcode, pollQrcodeStatus, statusNeedsVerifyCode } from "./ilink.js";
import { loadCredentials, saveCredentials } from "./store.js";

const MAX_QR_REFRESH_COUNT = 3;
const LOGIN_WAIT_MS = 480_000;

async function printQr(url) {
  stdout.write(`\nWeChat bind URL (scan with the WeChat client that has the ClawBot plugin enabled):\n${url}\n\n`);
  try {
    const qrterm = await import("qrcode-terminal");
    const gen = qrterm.default?.generate || qrterm.generate;
    if (typeof gen === "function") gen(url, { small: true });
  } catch {
    stdout.write("(Optional: npm install qrcode-terminal to print a QR code here. You can also turn the URL into a QR code yourself.)\n");
  }
}

async function ask(prompt) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    return (await rl.question(prompt)).trim();
  } finally {
    rl.close();
  }
}

export async function runLogin({ stateDir, verifyPin = 0, baseUrl: baseUrlOverride } = {}) {
  const cfg = loadConfig();
  const initialBase = baseUrlOverride || cfg.baseUrl || DEFAULT_BASE_URL;
  stdout.write(`Requesting a bind QR code from ${initialBase}. Scan it with WeChat after enabling the official ClawBot plugin.\n`);
  const existing = loadCredentials(stateDir);
  const localTokenList = existing?.bot_token ? [existing.bot_token] : [];
  let baseUrl = initialBase;
  let qrRefreshCount = 0;
  let pendingVerifyCode;
  const started = Date.now();

  async function newQr() {
    const qr = await fetchBotQrcode({
      baseUrl: initialBase,
      localTokenList,
      verifyPin,
    });
    if (!qr?.qrcode || !qr?.qrcode_img_content) {
      throw new WeixinAdapterError("get_bot_qrcode returned an incomplete response", {
        code: "API_ERROR",
      });
    }
    await printQr(qr.qrcode_img_content);
    return qr;
  }

  let qr = await newQr();
  baseUrl = initialBase;

  while (Date.now() - started < LOGIN_WAIT_MS) {
    const status = await pollQrcodeStatus({
      baseUrl,
      qrcode: qr.qrcode,
      verifyCode: pendingVerifyCode,
    });
    const st = status.status || "wait";

    if (statusNeedsVerifyCode(st)) {
      pendingVerifyCode = await ask("A verification code is shown on the phone. Type the digits here and press Enter: ");
      continue;
    }
    if (st === "scaned") {
      pendingVerifyCode = undefined;
      stdout.write("QR code scanned, waiting for confirmation on the phone…\n");
      continue;
    }
    if (st === "scaned_but_redirect") {
      if (status.redirect_host) {
        baseUrl = `https://${status.redirect_host}`;
        stdout.write(`Switching poll host to ${status.redirect_host}\n`);
      }
      pendingVerifyCode = undefined;
      continue;
    }
    if (st === "binded_redirect") {
      throw new WeixinAdapterError(
        "This bot is already bound to an existing instance; the server did not issue new credentials (binded_redirect).",
        { code: "ALREADY_BOUND" },
      );
    }
    if (st === "expired" || st === "verify_code_blocked") {
      pendingVerifyCode = undefined;
      qrRefreshCount += 1;
      if (qrRefreshCount > MAX_QR_REFRESH_COUNT) {
        throw new WeixinAdapterError("QR code expired or verification was blocked too many times. Try login again later.", {
          code: "LOGIN_EXPIRED",
        });
      }
      stdout.write("QR code is no longer valid, requesting a new one…\n");
      qr = await newQr();
      baseUrl = initialBase;
      continue;
    }
    if (st === "confirmed") {
      if (!status.bot_token) {
        throw new WeixinAdapterError("confirmed but no bot_token was returned", { code: "API_ERROR" });
      }
      saveCredentials(
        {
          bot_token: status.bot_token,
          ilink_bot_id: status.ilink_bot_id,
          ilink_user_id: status.ilink_user_id,
          baseurl: status.baseurl || baseUrl || initialBase,
        },
        stateDir,
      );
      stdout.write(
        `Bound successfully. Credentials were written to the local state directory (mode 600). ilink_bot_id=${status.ilink_bot_id || "(none)"}\n`,
      );
      return { ok: true, ilink_bot_id: status.ilink_bot_id, ilink_user_id: status.ilink_user_id };
    }
    // wait or unknown
  }
  throw new WeixinAdapterError("Timed out waiting for a scan (8 minutes). Run login again.", {
    code: "LOGIN_TIMEOUT",
  });
}
