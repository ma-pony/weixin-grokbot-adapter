import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADAPTER_VERSION,
  CHANNEL_VERSION,
  ILINK_APP_CLIENT_VERSION,
  ILINK_APP_ID,
  MessageItemType,
  MessageState,
  MessageType,
  UPSTREAM_PLUGIN_VERSION,
  aesEcbPaddedSize,
  buildBaseInfo,
  buildCdnDownloadUrl,
  buildCdnUploadUrl,
  buildClientVersion,
  buildFileMessageReq,
  buildImageMessageReq,
  buildPostHeaders,
  buildTextMessageReq,
  buildVideoMessageReq,
  decryptAesEcb,
  encodeAesKeyForMedia,
  encryptAesEcb,
  parseAesKey,
  parseWeixinApiJson,
  sanitizeBotAgent,
  statusNeedsVerifyCode,
} from "../src/ilink.js";

test("client version encoding matches official 3.0.0-beta-1", () => {
  assert.equal(buildClientVersion("3.0.0-beta-1"), 0x00030000);
  assert.equal(ILINK_APP_CLIENT_VERSION, 196608);
  assert.equal(buildClientVersion("1.0.11"), 0x0001000b);
});

test("channel_version keeps official 3.x prefix and adapter suffix", () => {
  assert.match(CHANNEL_VERSION, new RegExp(`^${UPSTREAM_PLUGIN_VERSION}/grokbot-adapter-`));
  assert.match(CHANNEL_VERSION, new RegExp(`grokbot-adapter-${ADAPTER_VERSION}$`));
});

test("bot agent sanitizer accepts Name/Version and falls back", () => {
  assert.equal(sanitizeBotAgent("GrokBotAdapter/1.1.0"), "GrokBotAdapter/1.1.0");
  assert.equal(sanitizeBotAgent(""), "GrokBotAdapter/1.1.0");
  assert.equal(sanitizeBotAgent("not a product"), "GrokBotAdapter/1.1.0");
});

test("base_info and post headers follow protocol", () => {
  const info = buildBaseInfo("GrokBotAdapter/1.1.0");
  assert.equal(info.channel_version, CHANNEL_VERSION);
  assert.equal(info.bot_agent, "GrokBotAdapter/1.1.0");
  const headers = buildPostHeaders("secret-token");
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(headers.AuthorizationType, "ilink_bot_token");
  assert.equal(headers.Authorization, "Bearer secret-token");
  assert.equal(headers["iLink-App-Id"], ILINK_APP_ID);
  assert.equal(headers["iLink-App-ClientVersion"], String(ILINK_APP_CLIENT_VERSION));
  assert.ok(headers["X-WECHAT-UIN"]);
  const bare = buildPostHeaders();
  assert.equal(bare.Authorization, undefined);
});

test("parseWeixinApiJson quotes uint64 message ids", () => {
  const parsed = parseWeixinApiJson('{"ret":0,"message_id":18446744073709551615,"msgs":[{"msg_id":1}]}');
  assert.equal(parsed.message_id, "18446744073709551615");
  assert.equal(parsed.msgs[0].msg_id, "1");
});

test("text send body matches official buildTextMessageReq shape", () => {
  const req = buildTextMessageReq({
    to: "user@im.wechat",
    text: "hello",
    contextToken: "tok",
    clientId: "grokbot-weixin:1-abcd",
  });
  assert.deepEqual(req, {
    msg: {
      from_user_id: "",
      to_user_id: "user@im.wechat",
      client_id: "grokbot-weixin:1-abcd",
      message_type: MessageType.BOT,
      message_state: MessageState.FINISH,
      item_list: [{ type: MessageItemType.TEXT, text_item: { text: "hello" } }],
      context_token: "tok",
    },
  });
});

test("AES-128-ECB roundtrip, padded size, and key parsing", () => {
  const key = Buffer.from("0123456789abcdef");
  const plain = Buffer.from("hello weixin media!!");
  const enc = encryptAesEcb(plain, key);
  assert.equal(enc.length, aesEcbPaddedSize(plain.length));
  assert.equal(aesEcbPaddedSize(16), 32);
  assert.equal(aesEcbPaddedSize(15), 16);
  assert.equal(decryptAesEcb(enc, key).toString(), plain.toString());
  const b64 = key.toString("base64");
  assert.deepEqual(parseAesKey(b64), key);
  const hexWrapped = Buffer.from(key.toString("hex"), "utf8").toString("base64");
  assert.deepEqual(parseAesKey(hexWrapped), key);
});

test("CDN URL helpers and verify-code status", () => {
  const down = buildCdnDownloadUrl("abc+def", "https://novac2c.cdn.weixin.qq.com/c2c");
  assert.equal(
    down,
    "https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=abc%2Bdef",
  );
  const up = buildCdnUploadUrl({
    cdnBaseUrl: "https://novac2c.cdn.weixin.qq.com/c2c",
    uploadParam: "p+1",
    filekey: "fk",
  });
  assert.equal(
    up,
    "https://novac2c.cdn.weixin.qq.com/c2c/upload?encrypted_query_param=p%2B1&filekey=fk",
  );
  assert.equal(statusNeedsVerifyCode("need_verifycode"), true);
  assert.equal(statusNeedsVerifyCode("confirmed_but_need_verifycode"), true);
  assert.equal(statusNeedsVerifyCode("confirmed"), false);
});

test("media send bodies use hex-string-as-base64 aes_key and official size fields", () => {
  const uploaded = {
    downloadEncryptedQueryParam: "dl-param",
    aeskey: "00112233445566778899aabbccddeeff",
    fileSize: 20,
    fileSizeCiphertext: 32,
  };
  const aes = encodeAesKeyForMedia(uploaded.aeskey);
  assert.equal(aes, Buffer.from(uploaded.aeskey, "utf8").toString("base64"));
  assert.deepEqual(parseAesKey(aes), Buffer.from(uploaded.aeskey, "hex"));

  const image = buildImageMessageReq({
    to: "user@im.wechat",
    uploaded,
    contextToken: "tok",
    clientId: "c1",
  });
  assert.equal(image.msg.item_list[0].type, MessageItemType.IMAGE);
  assert.equal(image.msg.item_list[0].image_item.mid_size, 32);
  assert.equal(image.msg.item_list[0].image_item.media.encrypt_query_param, "dl-param");
  assert.equal(image.msg.item_list[0].image_item.media.aes_key, aes);
  assert.equal(image.msg.item_list[0].image_item.media.encrypt_type, 1);

  const video = buildVideoMessageReq({ to: "user@im.wechat", uploaded, clientId: "c2" });
  assert.equal(video.msg.item_list[0].type, MessageItemType.VIDEO);
  assert.equal(video.msg.item_list[0].video_item.video_size, 32);

  const file = buildFileMessageReq({
    to: "user@im.wechat",
    uploaded,
    fileName: "notes.pdf",
    clientId: "c3",
  });
  assert.equal(file.msg.item_list[0].type, MessageItemType.FILE);
  assert.equal(file.msg.item_list[0].file_item.file_name, "notes.pdf");
  assert.equal(file.msg.item_list[0].file_item.len, "20");
});
