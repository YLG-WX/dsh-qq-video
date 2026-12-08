# dsh-qq-video

**赤石科技** · 一个 Minecraft 梗（指没有实际用途的红石机器）· 自嘲用

**QQ → DSH 的视频桥**：把 QQ 收到的视频拆成模型能读的素材，理解交给模型自己做。

**简体中文 | [English](./README.en.md)**

> **版本说明**：**0.2.0 起才真正能把视频内容送进 DSH**。0.1.0 是实验版，实际不可用（拿不到视频本体、只有 4 张零散帧、没有字幕和声音），详见 [CHANGELOG](./CHANGELOG.md)。

**它不是"给模型装上眼睛和耳朵"**，而是一座**桥**：把 QQ 里收到的视频拆成 DSH 能读的素材
（画面拼图、字幕、转写稿、声音测量值），跟着那条消息一起交给模型。

**理解和判断全在大模型自己**——这个插件不会"看懂"视频，也不生成任何内容描述。
它只做三件机械的活：**转码抽样、量数字、把结果递过去**。

> 所以定位要说清楚：这是 **qqbot 的辅助插件**。视频进不了 DSH 的原因从来不是模型不会看，
> 而是 QQ 把视频放在另一套协议里、模型那头只收到一个 `[视频]` 占位符。这个插件负责把占位符
> 换成真正能读的东西。

| 环节 | 做法 | 交给模型的东西 |
|---|---|---|
| **画面** | 按整段时长抽帧，拼成 3×3 九宫格 | 1~9 张拼图（最多 81 个画面），模型自己看 |
| **文字** | 字幕轨直抽 / 硬字幕 OCR / 语音转写 | 带时间戳的字幕稿、转写稿，模型自己读 |
| **声音** | 量 BPM、响度、频段占比 | 一句测量数据（不是听感，也不替模型判断"这是什么歌"） |
| **语音条** | QQ 语音消息 → 按静音切句、逐句 SenseVoice 转写 | 纯文字（情绪标签默认关） |

> **默认策略**：字幕优先读**字幕轨**；读不到就用**字幕条**（把字幕带裁成图交给模型自己读）。
> tesseract 的硬字幕 **OCR 默认关闭**——实测对花字、特效字、竖排水印几乎全错（整段乱码），
> 需要时用 `subtitleOcr: true` 显式打开。

**不需要 bash、不需要 read_image、不需要文件工具**——只要宿主挂了 `tools` 和 `attachments` 服务（DSH 默认就有）。受限工具面的会话（QQ / IM）也能用。

> **出品**：赤石科技（挂个名，MC 梗——"造得挺开心，但没啥实际用途"那个意思）
> **版权人**：YLG-WX
> **实现（代码与文档）**：DeepSeek V4.1 Flash 1017（AI agent）
> **许可**：MIT
> **来源与致谢**：哪些是 AI 写的、哪些借了别的项目，逐项列在 [CREDITS.md](./CREDITS.md)

## 安装

```bash
dsh plugin --profile <profile> add dsh-qq-video
```

本地目录：

```bash
dsh plugin --profile <profile> add /path/to/dsh-qq-video
```

装完重启对应 profile，会话里就能看到 `watch_video` 和 `video_frame`。

### 它适配什么

| 项 | 要求 |
|---|---|
| 宿主 | **DeepSeek Harness（DSH）插件**，不能独立运行 |
| 宿主服务 | `tools`（注册工具）+ `attachments`（存图片附件），缺任一则不注册工具、宿主照常跑 |
| 安装机制 | profile 的 bundle 补丁（`package.json` → `dsh.bundle.patch` → `cordis.patch.yml`） |
| Node.js | `>= 20`（只用内置模块，零 npm 依赖） |
| 模型 | 宿主模型**必须支持图片输入**；纯文本模型上帧图无意义，文字部分仍可用 |
| 已验证环境 | DSH `0.2.2-rc.3` / Node `v26.13.1` / Android Termux aarch64；更早版本未验证 |
| 适用场景 | 任何 DSH 会话，尤其**工具面受限**的（QQ / IM 这类没有 bash、没有读文件工具的） |
| QQ 入口（可选搭配） | 想在 QQ 里发视频让机器人自己看，还需要 `dsh-qq-onebot` + NapCat + Linux QQ——**都不是本插件的依赖**，详见 [DEPENDENCIES.md 第六节](./DEPENDENCIES.md#六场景搭配走-qq-入口时才需要的东西) |

## 依赖是可选的，缺谁少谁

| 工具 | 用途 | 缺了会怎样 |
|---|---|---|
| `ffmpeg` / `ffprobe` | 抽帧、拼图、截帧、抽音轨 | **必需**，缺了工具直接报错 |
| `yt-dlp` | 下载 http(s) 链接 | 只能用本地路径 |
| `tesseract` + `chi_sim` | 硬字幕 OCR | 字幕轨仍能直抽，硬字幕就没了 |
| `python` + `numpy` | 声音特征 | 没有声音描述 |
| `sherpa-onnx` + SenseVoice 模型 | 语音转写 | 没有对白转写 |

默认都从 `PATH` 找，也可以用配置指定绝对路径。启动时会自检，缺哪个就在日志里说一声、把对应能力关掉，不会让工具崩。

### 装附加能力（Linux / Termux 示例）

```bash
# 硬字幕 OCR
apt install tesseract-ocr tesseract-ocr-chi-sim     # Debian/Ubuntu
pkg install tesseract                                # Termux（再放一份 chi_sim.traineddata）

# 语音转写
pip install sherpa-onnx
# 模型：sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17（约 155MB）
# 解压后把目录填到 asrModelDir
```

## 配置

在 profile 的 `cordis.patch.yml` 里：

```yaml
- id: tool-qq-video
  name: dsh-qq-video
  config:
    # 外部工具路径（默认从 PATH 找）
    ffmpegPath: ffmpeg
    ffprobePath: ffprobe
    ytDlpPath: yt-dlp
    tesseractPath: tesseract
    pythonPath: python

    # 缓存与体积
    cacheDir: ~/.dsh/qq-video-cache
    maxMB: 100            # 视频大小上限
    keepHours: 24         # 缓存保留多久
    keepDirs: 20          # 最多留几个任务目录

    # 拼图
    cells: 9              # 每张几格（4=2×2 更清楚，9=3×3，16=4×4 更多）
    maxSheets: 9          # 最多几张（实际张数还按视频长度收缩）
    spanSec: 120          # 平均多少秒配一张

    # 字幕
    subtitles: true       # 读字幕轨（软字幕）
    subtitleOcr: false    # 硬字幕 OCR：默认关，实测对花字/特效字幕偏得厉害
    subtitleStrip: true   # 字幕条：把字幕带裁下来拼成图交给你自己读（比 OCR 准得多）
    subtitleStripMax: 32  # 最多取多少条字幕带
    stripPerImage: 6      # 每张图拼几条
    subtitleLang: chi_sim # 打开 OCR 时才用；中英混排写 chi_sim+eng（慢一倍）
    subtitleMaxOcr: 400   # 最多 OCR 多少次
    subtitleMaxSec: 600   # 超过这么长就不扫字幕（扫一遍要解码整段）

    # 声音
    audio: true
    asrModelDir: ""       # SenseVoice 目录；留空则不转写
    audioMaxSec: 180      # 超过这么长只量特征、不转写
```

### 语音条：只给字，不带情绪标注

语音转文字**默认只输出文字**，不加任何「（开心）」「（笑声）」之类的括注。

技术上做得到——SenseVoice 每次解码带一组情绪/事件元数据，按静音切句后可以逐句贴标签。
但 2026-12-08 定下来**默认关掉**：那是 small 模型猜的，标错了反而给模型一个错误的先入为主，
不如不给。原始标签仍留在返回的 `segments[].emotion / .event` 里，调试时能看。

真要开：`transcribeWav({ tags: true })`（懂风险再用）。

## 工具

### `watch_video`

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `source` | string | 必填 | 视频链接或本机绝对路径 |
| `cells` | integer | 9 | 每张拼图几格 |
| `sheets` | integer | 9 | 最多拼几张 |
| `spanSec` | integer | 120 | 平均多少秒一张 |
| `every` | integer | — | 指定抽帧间隔（秒）；给了就不拼图，逐帧给 |
| `maxFrames` | integer | 8 | 配合 `every`，最多几帧（上限 64） |
| `subtitles` | boolean | true | 读字幕轨（软字幕，准确、几乎免费） |
| `subtitleOcr` | boolean | **false** | 硬字幕 OCR（对花字/特效字幕偏得厉害，需要时再开） |
| `subtitleStrip` | boolean | **true** | 把字幕带裁成条拼成图交给你自己读（实测比 OCR 准得多） |
| `audio` | boolean | true | 要不要转写和量声音 |

返回：拼图/帧作为**图片块**交给模型，外加字幕稿、转写稿、声音特征三段文本。

### `video_frame`

按秒截原始画面，用来核对 OCR 认错的字。

| 参数 | 类型 | 说明 |
|---|---|---|
| `path` | string | 视频绝对路径（`watch_video` 用过的本地文件） |
| `time` | number | 第几秒，可带小数 |
| `mode` | enum | `subtitle`（默认，只裁底部字幕带）/ `full`（整帧） |

## 实际效果

12 秒带字幕的测试片：

```
时长 12s，画面 640×360，共 9 帧
拼成 1 张 3×3 九宫格（第 1 张最早，内部从左到右、从上到下，每格约 1s）
字幕 3 条（OCR，可能有错字）
耗时 1.9s
```

配了 SenseVoice 之后同一个片子：

```
语音转写 1 段，共 27 字
声音：节拍约 110 BPM（把握度 0.32）；平均响度 -17.9 dBFS、峰值 -1.5 dBFS、动态 16.4 dB；
能量主要在中频（52%），低频 44%、高频 4%；人声频段占 37%；
频谱质心 439 Hz（偏暗）；约 34% 时间接近静音
```

速度参考（8 核 ARM 手机）：28 秒音频转写 4.5 秒；400 秒视频抽 36 帧拼 4 张 7.3 秒。

## 已知限制（不吹）

- **OCR 会认错字**（而且只是把字认出来，懂不懂还得模型自己判断）：tesseract 对生僻字不行，实测「有点咸」→「有损威」。所以配了 `video_frame`，模型可以回头核对原始画面
- **音乐只给数字**：BPM、响度、频段占比是量出来的，不是"听感"；认不出具体哪首歌
- **歌词基本不行**：唱歌带旋律，ASR 转出来会很乱
- **语言**：SenseVoice 只认中英日韩粤
- **长视频有上限**：字幕扫描默认 600s，语音转写默认 180s，超了只做便宜的那部分
- **链接下载**：部分平台需要 cookie，本插件不带；也不绕过任何限制
- **群视频可能拿不到地址**：群聊里的视频有时会让 NapCat 自己报 `获取视频url失败 Error: invalid uint 32: NaN`
  （把视频的 file_id 当 32 位整数解析，得到 NaN），段里于是没有 url。插件试过三级兜底
  （`get_group_file_url` / `get_private_file_url` / `get_file`），群视频仍可能失败；私聊视频正常。
  失败时会明确告诉模型「这条视频没能处理：原因」，不会编内容

## 接 QQ 用？dsh-qq 侧还要一层接线

`attachQqVideo()` 只负责把视频拆成图和字，**消息本身得由 dsh-qq 交过来**。
那层接线改在 `dsh-qq-onebot` 的 `node_modules` 里，而 `dsh plugin add` 会触发 pnpm 重装、
把它覆盖掉（2026-12-08 踩过：视频、字幕条、转写一夜之间全没了，日志里只剩一句「拿不到文件」）。

所以接线也留了快照：

```bash
node patches/apply-dsh-qq.mjs --check   # 看现在有没有丢
node patches/apply-dsh-qq.mjs           # 恢复（原文件备份成 *.bak-日期）
```

细节见 [`patches/dsh-qq-1.5.0/README.md`](./patches/dsh-qq-1.5.0/README.md)。

另外还有一个**个人定制**的补丁 `patches/fix-pronouns.mjs`：上游插件默认使用者是女性
（提示词里到处是「她」「姐姐」，连每条插件注入都叫「不是她说的」），模型每轮都读到，
会把主人当成女的。这个脚本把 `她 → 他`、`姐姐 → 主人` 改过来（角色本人那处保留）。
`apply-dsh-qq.mjs` 会顺带调用它；**这个改动不进上游**。

## 已知上游问题：NapCat 的 packet 自检（要自己打补丁）

走 QQ 入口时，如果你发现**发的文件/视频机器人拿不到本体**（只有 `[文件 ]` 或只有封面），
那不是本插件的问题，是 NapCat 的一个上游缺陷：

- 启动时用一次 `FetchRkey` 自检，超时 3 秒就把 `packetStatus` 永久置 false
- 这次自检跑在 QQ 登录完成前，属误判；之后所有 OIDB 接口（拿文件/视频 CDN 链接）在入口就被拦
- 症状与一行补丁：见 [`patches/napcat-packetstatus.md`](./patches/napcat-packetstatus.md)

我们**没有向上游提 PR**（提了也不一定有人处理），只把这个补丁记录在这里供需要的人自取。
补丁打在 NapCat 打包产物上，**升级会被覆盖**。

## 依赖与免责（务必看）

- **[DEPENDENCIES.md](./DEPENDENCIES.md)** —— 本体带了什么、外部要装什么、哪些是可选、各自许可、思路来源
- **[DISCLAIMER.md](./DISCLAIMER.md)** —— 免责声明：识别结果会错、别当证据、内容合规自负、第三方工具自担风险

## 致谢

除下列内容外，本插件的代码与文档均为本项目原创（由 DeepSeek V4.1 Flash 1017 编写），未复制其他项目代码：

- 「图片作为内容块直接交给模型」这套接口用法，思路来自 `dsh-qq-onebot` 的 `src/native-images.js`（作者 xier，MIT），
  该文件自述移植自社区补丁 [ouo-77/dsh-qq-vision-fix](https://github.com/ouo-77/dsh-qq-vision-fix)（MIT）。
  本插件是独立重写，未复制其代码。
- 外部工具与模型（ffmpeg、tesseract、yt-dlp、numpy、sherpa-onnx、SenseVoice）各有其原作者与许可，均**不随本包分发**。

逐项来源见 [CREDITS.md](./CREDITS.md)。

## 许可

MIT
