/**
 * Typed errors and secret redaction for logs and API failure messages.
 */

export class WeixinAdapterError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, status?: number, ret?: number, errcode?: number, cause?: unknown }} [opts]
   */
  constructor(message, opts = {}) {
    super(redactSecrets(message));
    this.name = "WeixinAdapterError";
    this.code = opts.code || "ADAPTER_ERROR";
    if (opts.status != null) this.status = opts.status;
    if (opts.ret != null) this.ret = opts.ret;
    if (opts.errcode != null) this.errcode = opts.errcode;
    if (opts.cause !== undefined) this.cause = opts.cause;
  }
}

/** Replace likely secrets so they are not printed in logs or thrown messages. */
export function redactSecrets(value) {
  if (value == null) return "";
  let text = typeof value === "string" ? value : String(value);
  text = text.replace(/Bearer\s+[A-Za-z0-9._\-+=/]+/gi, "Bearer [redacted]");
  text = text.replace(
    /("(?:bot_token|aes_key|aeskey|context_token|typing_ticket|Authorization|upload_param|encrypt_query_param|webhook_secret)"\s*:\s*")([^"]*)(")/gi,
    "$1[redacted]$3",
  );
  text = text.replace(
    /((?:bot_token|webhook_secret|secret|token|aeskey|aes_key)\s*[=:]\s*)([^\s,;]+)/gi,
    "$1[redacted]",
  );
  return text;
}

export function wrapError(err, fallbackCode = "ADAPTER_ERROR") {
  if (err instanceof WeixinAdapterError) return err;
  const message = err instanceof Error ? err.message : String(err);
  const code = err?.code && typeof err.code === "string" ? err.code : fallbackCode;
  return new WeixinAdapterError(message, { code, cause: err, status: err?.status, ret: err?.ret });
}
