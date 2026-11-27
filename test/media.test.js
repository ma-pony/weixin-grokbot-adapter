import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { encryptAesEcb, decryptAesEcb } from "../src/ilink.js";
import {
  detectMediaKind,
  mimeFromFilename,
  uploadBufferToCdn,
  uploadMedia,
} from "../src/media.js";

function stubFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET", headers: opts.headers, body: opts.body });
    return handler(calls[calls.length - 1], calls);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function jsonResponse(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("detectMediaKind uses type, mime, extension, and magic bytes", () => {
  assert.equal(detectMediaKind({ type: "file", filePath: "x.jpg" }), "file");
  assert.equal(detectMediaKind({ filePath: "photo.PNG" }), "image");
  assert.equal(detectMediaKind({ filePath: "clip.mp4" }), "video");
  assert.equal(detectMediaKind({ filePath: "notes.pdf" }), "file");
  assert.equal(detectMediaKind({ mime: "image/jpeg" }), "image");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
  assert.equal(detectMediaKind({ buffer: jpeg, fileName: "unknown.bin" }), "image");
  assert.equal(mimeFromFilename("a.WebP"), "image/webp");
});

test("uploadBufferToCdn encrypts, retries on 503, and returns x-encrypted-param", async () => {
  const key = Buffer.from("0123456789abcdef");
  const plain = Buffer.from("hello weixin media!!");
  let attempts = 0;
  const stub = stubFetch(async () => {
    attempts += 1;
    if (attempts === 1) return new Response("busy", { status: 503 });
    return new Response("", {
      status: 200,
      headers: { "x-encrypted-param": "dl-param" },
    });
  });
  try {
    const result = await uploadBufferToCdn({
      buf: plain,
      uploadFullUrl: "https://cdn.example/upload",
      filekey: "fk",
      cdnBaseUrl: "https://cdn.example/c2c",
      aeskey: key,
    });
    assert.equal(result.downloadParam, "dl-param");
    assert.equal(attempts, 2);
    const body = Buffer.from(stub.calls[0].body);
    assert.deepEqual(decryptAesEcb(body, key), plain);
    assert.equal(stub.calls[0].headers["Content-Type"], "application/octet-stream");
    assert.equal(stub.calls[0].method, "POST");
  } finally {
    stub.restore();
  }
});

test("uploadBufferToCdn aborts immediately on HTTP 4xx", async () => {
  let attempts = 0;
  const stub = stubFetch(async () => {
    attempts += 1;
    return new Response("nope", { status: 403, headers: { "x-error-message": "forbidden" } });
  });
  try {
    await assert.rejects(
      () =>
        uploadBufferToCdn({
          buf: Buffer.from("x"),
          uploadFullUrl: "https://cdn.example/upload",
          filekey: "fk",
          cdnBaseUrl: "https://cdn.example/c2c",
          aeskey: Buffer.from("0123456789abcdef"),
        }),
      /client error 403/,
    );
    assert.equal(attempts, 1);
  } finally {
    stub.restore();
  }
});

test("uploadBufferToCdn retries missing x-encrypted-param and then fails", async () => {
  let attempts = 0;
  const stub = stubFetch(async () => {
    attempts += 1;
    return new Response("", { status: 200 });
  });
  try {
    await assert.rejects(
      () =>
        uploadBufferToCdn({
          buf: Buffer.from("x"),
          uploadParam: "p",
          filekey: "fk",
          cdnBaseUrl: "https://cdn.example/c2c",
          aeskey: Buffer.from("0123456789abcdef"),
          maxRetries: 3,
        }),
      /x-encrypted-param/,
    );
    assert.equal(attempts, 3);
    assert.match(stub.calls[0].url, /\/upload\?encrypted_query_param=p&filekey=fk/);
  } finally {
    stub.restore();
  }
});

test("uploadMedia calls getuploadurl then CDN and returns official info fields", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "weixin-media-"));
  const filePath = path.join(dir, "photo.jpg");
  const plain = Buffer.from("hello weixin media!!");
  writeFileSync(filePath, plain);
  const stub = stubFetch(async (call) => {
    if (call.url.includes("getuploadurl")) {
      const body = JSON.parse(call.body);
      assert.equal(body.media_type, 1);
      assert.equal(body.to_user_id, "peer@im.wechat");
      assert.equal(body.rawsize, plain.length);
      assert.equal(body.no_need_thumb, true);
      assert.equal(body.aeskey.length, 32);
      assert.ok(body.filekey);
      assert.ok(body.base_info.channel_version);
      return jsonResponse({ upload_full_url: "https://cdn.example/upload", upload_param: "p" });
    }
    if (call.url === "https://cdn.example/upload") {
      return new Response("", { status: 200, headers: { "x-encrypted-param": "returned-dl" } });
    }
    throw new Error("unexpected url " + call.url);
  });
  try {
    const uploaded = await uploadMedia({
      filePath,
      toUserId: "peer@im.wechat",
      baseUrl: "https://ilinkai.weixin.qq.com",
      token: "test-token",
      cdnBaseUrl: "https://cdn.example/c2c",
    });
    assert.equal(uploaded.downloadEncryptedQueryParam, "returned-dl");
    assert.equal(uploaded.fileSize, plain.length);
    assert.equal(uploaded.kind, "image");
    assert.equal(uploaded.fileName, "photo.jpg");
    assert.equal(uploaded.aeskey.length, 32);
    const key = Buffer.from(uploaded.aeskey, "hex");
    const posted = Buffer.from(stub.calls[1].body);
    assert.deepEqual(decryptAesEcb(posted, key), plain);
    assert.equal(stub.calls[0].headers.Authorization, "Bearer test-token");
  } finally {
    stub.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("encryptAesEcb is PKCS#7 and invertible", () => {
  const key = Buffer.alloc(16, 7);
  const plain = Buffer.alloc(16, 3);
  const enc = encryptAesEcb(plain, key);
  assert.equal(enc.length, 32);
  assert.deepEqual(decryptAesEcb(enc, key), plain);
});
