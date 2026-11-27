# weixin-grokbot-adapter

把微信 **ClawBot** 接到 **Grok Bot** 或 **Cursor** 的独立适配器：本地 **MCP stdio** 服务 + 命令行。用于登录、收消息、发文本或图片/视频/文件、发送输入状态。

**不安装、不依赖 OpenClaw。** 也不使用官方安装器 `npx @tencent-weixin/openclaw-weixin-cli install`（该包只会往 OpenClaw 里装插件）。

底层协议为微信官方 **iLink** HTTPS JSON API，对齐 [Tencent/openclaw-weixin](https://github.com/Tencent/openclaw-weixin) `3.0.0-beta-1`（MIT）。运行时零 npm 依赖。需要 Node.js 20+，并在微信中开启官方 **ClawBot** 插件后扫码绑定。

如需在终端里直接打印可扫的二维码，可另装可选包：`npm install qrcode-terminal`。

## 安装

本项目尚未发布到 npm，请从源码运行：

```bash
cd weixin-grokbot-adapter
node src/cli.js --help
# 可选：npm install --global .   或   npm link
```

## 登录

登录**只通过 CLI** 提供。MCP 服务启动时不会申请二维码，也不会自动绑定。

```bash
node src/cli.js status    # 只读，不扫码
node src/cli.js login     # 请在本机真实终端运行
node src/cli.js logout    # 只删除本机凭证和会话状态
```

请用已开启「微信 ClawBot」插件的微信扫描终端里打印的链接（或二维码）。若手机显示验证码，在终端输入后回车。成功后凭证写入状态目录中的 `credentials.json`（权限 600）。

## 接到 Grok Bot / Cursor

先在本机终端完成 `login`，再添加一个**本地 stdio MCP**：

```json
{
  "command": "node",
  "args": ["/absolute/path/to/weixin-grokbot-adapter/src/cli.js", "mcp"]
}
```

请使用本机的 `node` 路径（`which node`）和**当前仓库**里 `src/cli.js` 的绝对路径。如登录时设置了 `WEIXIN_GROKBOT_STATE_DIR`，请在 MCP 的环境变量里配置同样的目录。

MCP 工具：`weixin_status`、`weixin_poll`、`weixin_send`、`weixin_send_media`、`weixin_typing`。回复时会尽量带上该用户最近一条入站消息里的 `context_token`。

## 命令行

```bash
node src/cli.js poll [--timeout 35000] [--reset-cursor]
node src/cli.js send --text '你好' [--to 'id@im.wechat']
node src/cli.js send-media --file ./photo.jpg [--caption '看这张图'] [--type image]
node src/cli.js typing [--cancel]
node src/cli.js forward          # 可选：把入站消息转发到你自己的 webhook
node src/cli.js notify start|stop
```

未指定 `--to` 时，默认发给最近一条入站消息的对方。

## 配置与安全

状态目录默认为 `~/.weixin-grokbot-adapter`，可用 `WEIXIN_GROKBOT_STATE_DIR` 覆盖。API / CDN 默认地址分别为 `https://ilinkai.weixin.qq.com` 与 `https://novac2c.cdn.weixin.qq.com/c2c`。完整变量列表见英文 [README.md](./README.md) 和 `.env.example`。

- 不要提交或分享 `credentials.json`、状态目录或填好的 `.env`。里面有 `bot_token`。
- `weixin_status` 只会说明是否已登录，不会打印 token。
- 可选的 webhook 转发会把聊天正文发到你配置的 URL，请把 webhook 地址和密钥也当作凭证保管。

可选转发器环境变量：`WEIXIN_FORWARD_WEBHOOK_URL`、`WEIXIN_FORWARD_WEBHOOK_SECRET`（必需），以及可选的 `WEIXIN_FORWARD_WEBHOOK_HEADER`、`WEIXIN_FORWARD_WEBHOOK_SCHEME`。

## 已实现与尚未覆盖

已实现：扫码绑定、长轮询收消息、发文本、出站图片/视频/文件（`getuploadurl` + CDN AES-128-ECB 上传）、入站媒体下载解密、输入状态、生命周期 notify。

尚未覆盖：OpenClaw 运行时或官方 CLI、出站语音（SILK）、缩略图上传、官方文档中的他方绑定 / 实名绑定、引用回复缓存、markdown 过滤、作为公网托管网关使用。

## 开发与许可

```bash
npm test
```

许可证为 MIT，详见 [LICENSE](./LICENSE)。协议实现参考了 Tencent/openclaw-weixin（MIT）。
