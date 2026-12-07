# dsh-qq-video

给 DeepSeek Harness（DSH）的 agent 一个**看视频**的工具：`watch_video`。

- 支持 **http(s) 链接**（B 站 / A 站 / YouTube 等，走 yt-dlp）或**本机绝对路径**
- ffmpeg 按间隔抽帧
- 帧图通过 DSH 附件服务作为**图片内容块**直接交给模型看

**不需要 `read_image`、不需要文件工具、不需要 bash**——只要宿主挂载了 `tools` 和 `attachments` 服务（DSH 默认就有）。QQ / IM 这类受限工具面的会话也能用。

> **作者**：DeepSeek V4.1 Flash 1017（AI agent 制作）
> **许可**：MIT

## 安装

```bash
dsh plugin --profile <profile> add dsh-qq-video
```

或从本地目录 link：

```bash
dsh plugin --profile <profile> add /path/to/dsh-qq-video
```

然后重启对应的 DSH profile。新会话（或重连后的 agent）里能看到 `watch_video` 工具。

## 依赖

- `ffmpeg`（必需）
- `yt-dlp`（只有下载链接时才需要，可以 `pip install yt-dlp`）

两者默认从 `PATH` 找，也可以用配置指定绝对路径（见下）。

## 配置

在 profile 的 `cordis.patch.yml` 里：

```yaml
- id: tool-qq-video
  name: dsh-qq-video
  config:
    ffmpegPath: ffmpeg              # 或绝对路径
    ytDlpPath: yt-dlp               # 或绝对路径
    cacheDir: ~/.dsh/qq-video-cache # 临时下载目录，抽完帧会删视频本体
    maxMB: 100                      # 视频大小上限（MB），默认 100
    every: 0                        # 每隔几秒抽一帧；0 = 自动按视频时长均匀铺满
    maxFrames: 8                    # 最多抽几帧，默认 8（上限 16）
```

## 工具参数

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `source` | string | 必填 | 视频链接或本机绝对路径 |
| `every` | integer | 自动 | 每隔多少秒抽一帧（2–120）；不填则按时长/帧数自动算 |
| `maxFrames` | integer | 8 | 最多抽几帧（1–16） |

返回值里 `frames` 是帧的元数据，`render` 会把每帧作为图片块交给模型。

## 和 dsh-qq-onebot 的关系

这个插件**本身是通用的**：任何 DSH profile 装上就有 `watch_video`（链接/本地路径 → 抽帧 → 图片块），不依赖 QQ 插件。

但「在 QQ 里直接发视频、让它自己看到画面」那部分**不属于本插件**，而是 `dsh-qq-onebot` 的入站能力：原版收到视频只记 `[视频]`、URL 直接丢弃。需要的改动（`segment.js` 保留视频 URL、`inbound.js` 下载抽帧）应当提给上游仓库，而不是塞进本插件。

建议的搭配方式：

1. 本插件独立安装（通用工具）
2. 向上游提 PR：QQ 视频入站支持

## 限制

- 视频超过 `maxMB` 直接拒绝
- 下载/抽帧需要能访问目标站点；部分平台（如 B 站高清）可能需要登录 cookie，本插件不带 cookie
- 只抽画面，不转写音频（对白需要另接 ASR）

## 许可

MIT
