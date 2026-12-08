# 依赖声明 · Dependency Declaration

> 本文件说明 `dsh-qq-video` **自带什么、依赖什么、不包含什么**。
> 最后更新：2026-12-08 · 对应版本 0.2.0

## 一句话

**本插件自身不含任何第三方二进制、模型或 npm 依赖。**它只做两件事：
调用你自己装的命令行工具，和在 DSH 提供的能力接口上注册工具。
下面的东西**都要你自己准备**，插件只“声明使用”，不“随包分发”。

---

## 一、主体依赖：DeepSeek Harness（DSH）

本插件是 **DSH 的插件**，只能跑在 DSH 里，不能独立运行。它通过 DSH 的两个服务工作：

| 服务 | 用途 | 缺失时 |
|---|---|---|
| `tools` | 注册 `watch_video` / `video_frame` | 插件打印一行日志后**不注册任何工具**，宿主照常运行 |
| `attachments` | 把帧图存成附件、作为图片内容块交给模型 | 同上，不注册 |

### 安装方式与版本

- 安装：`dsh plugin --profile <profile> add dsh-qq-video`（本质是 profile 的 bundle 补丁）
- 补丁文件：`cordis.patch.yml`（由 `package.json` 的 `dsh.bundle.patch` 声明）
- **已验证环境**：DSH `0.2.2-rc.3`、Node.js `v26.13.1`、Android/Termux aarch64
- `engines.node >= 20`：只用到 `node:child_process`、`node:fs/promises`、`node:crypto`（`randomUUID`）、`node:path`、`node:os`、`node:url`
- 更早的 DSH 版本**未经验证**；服务接口不同版本可能变化，装之前请先看宿主是否提供上面两个服务

### 模型侧前提

- 宿主使用的模型**必须支持图片输入**（多模态）。纯文本模型也能装上，但帧图等于白给
- OCR / 转写出来的文字对任何模型都可用，不受多模态限制

---

## 二、外部命令行工具（全部需自行安装）

插件通过 `execFile` / `spawn` **调用命令行**，不链接、不内嵌、不打包这些工具的代码。
默认从 `PATH` 找，也可以用配置指定绝对路径。

| 工具 | 实测版本 | 用途 | 必需 | 缺了会怎样 | 上游 | 许可 |
|---|---|---|---|---|---|---|
| `ffmpeg` | 9.0.2 | 抽帧、拼图、截帧、抽音轨 | **必需** | 工具调用直接报错 | ffmpeg.org | LGPL-2.1+ 或 GPL-2.0+（取决于构建选项） |
| `ffprobe` | 9.0.2（随 ffmpeg） | 读时长/分辨率/有无音轨字幕轨 | **必需** | 同上 | ffmpeg.org | 同上 |
| `yt-dlp` | 未固定 | 下载 http(s) 视频链接 | 可选 | 只能用本地文件路径 | github.com/yt-dlp/yt-dlp | Unlicense |
| `tesseract` | 5.5.5 | 硬字幕 OCR（**默认不启用**，需显式 `subtitleOcr: true`） | 可选 | 只读字幕轨 + 字幕条，硬字幕 OCR 关闭 | github.com/tesseract-ocr | Apache-2.0 |
| `chi_sim.traineddata` | 2019 版（Ubuntu 包内） | tesseract 中文语言包 | 可选 | 英文/无中文识别 | tesseract-ocr/tessdata | Apache-2.0 |
| `python`（3.9+） | 3.14.6 | 跑插件自带的两个脚本 | 可选 | 声音特征、语音转写关闭 | python.org | PSF-2.0 |
| `numpy` | 2.5.4 | 音乐/声音特征计算 | 可选（随 python） | 声音特征关闭 | numpy.org | BSD-3-Clause |
| `sherpa-onnx` | 2.0.3 | 语音转写推理 | 可选 | 语音转写关闭 | github.com/k2-fsa/sherpa-onnx | Apache-2.0 |
| SenseVoice int8 模型 | `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17`（约 155MB） | 中文等五语种转写 | 可选 | 语音转写关闭 | ModelScope FunAudioLLM | **模型自带的 LICENSE 指向 FunASR 仓库许可，使用前请自行确认** |

### 关于 ffmpeg 的许可提醒

FFmpeg 的许可取决于**你怎么编译/装的**（LGPL 还是 GPL 构建）。
本插件只是启动进程调用它，不做链接，所以插件本身的 MIT 许可不受影响；
但**你自己分发 ffmpeg 二进制时**要遵守它对应的许可条款，这跟本插件无关。

### 关于模型文件

SenseVoice 模型约 155MB，**不在 npm 包里**（npm 不适合塞模型）。
请自行从发行页下载解压，把目录路径填到配置项 `asrModelDir`。

---

## 三、本插件自己带的文件

```
index.js                  工具注册与流程编排
lib/probe.js              命令封装、视频探测
lib/frames.js             抽帧、九宫格拼图、按秒截帧
lib/subtitles.js          字幕轨直抽 + 硬字幕 OCR
lib/audio.js              音轨抽取、声音特征、语音转写
tools/asr_sensevoice.py   语音转写脚本（调用 sherpa-onnx）
tools/music_features.py   声音特征脚本（numpy）
cordis.patch.yml          profile 补丁
```

`tools/*.py` 是**本插件的一部分**（原创），不是外部依赖——但它们需要你自己装 `python` / `numpy` / `sherpa-onnx` 才能跑起来。

---

## 四、思路与代码来源

| 部分 | 来源 |
|---|---|
| 抽帧 / 拼图 / 字幕 OCR / 语音转写 / 声音特征 / 截帧工具 | 原创 |
| **「图片作为内容块直接交给模型」这套接口用法** | 思路来自 `dsh-qq-onebot`（作者 xier，MIT）的 `src/native-images.js`；该文件自述“移植自社区补丁 <https://github.com/ouo-77/dsh-qq-vision-fix>（MIT）”。本插件是**独立重写**，没有复制其代码，仅采用同一套思路：调用宿主 `attachments.saveImage()` 存图，再以 `{type:'image', attachment}` 内容块投递 |
| 其余第三方 | 无 |

---

## 五、本插件明确**不**包含

- 不包含 ffmpeg / ffprobe / yt-dlp / tesseract 的任何二进制
- 不包含任何 ASR / OCR 模型权重
- 不包含任何 npm 运行时依赖（`dependencies` 为空）
- 不包含遥测、统计上报、账号校验、在线激活
- 不包含任何绕过版权保护（DRM）、破解、模拟登录的代码

---

## 六、场景搭配：走 QQ 入口时才需要的东西

先划清界限：

- **代码层面**：本插件不 import 任何 QQ / NapCat / OneBot / dsh-qq-onebot 的东西（包名和缓存目录里带 `qq` 只是沿用最初的名字）。装在纯 DSH 网页环境里、手动给文件路径或链接，就能用。
- **场景层面**：本插件最初就是给“在 QQ 里发视频，机器人自己看懂”这个场景做的，而 QQ 那条链路上需要另外几个组件——它们**不属于本插件，也不是本插件的依赖**，只是常见搭配。

完整链路（走 QQ 时需要）：

```
QQ 小号 → Linux QQ（容器/机器）→ NapCat（OneBot 11）
   → dsh-qq-onebot（DSH 的 QQ 通道插件）→ DSH agent
   → 本插件（agent 主动调 watch_video / video_frame）
```

| 组件 | 角色 | 必需性 | 说明 |
|---|---|---|---|
| **dsh-qq-onebot**（作者 xier，MIT） | QQ 通道：收发消息、把 QQ 附件变成 DSH 内容块 | 走 QQ 时必需；纯 DSH 用法不需要 | **原版不含视频/字幕/语音能力**，需要本地补丁（见下） |
| **NapCat**（NapNeko/NapCatQQ，开源） | 把 QQ 协议暴露成 OneBot 11 接口 | 走 QQ 时必需 | 部分版本存在 `packetStatus` 自检误判，导致拿不到文件/视频的 CDN 链接，需要补丁 |
| **Linux QQ 客户端** | 登录小号 | 走 QQ 时必需 | 需在容器或机器上运行 |
| 运行它的设备 | CPU/内存/存储 | 是 | 手机 4GB 内存跑得动，但发热与杀后台是真问题 |

两个必须知道的事实：

1. **“收到视频自动处理”不在本插件里**。那是 `dsh-qq-onebot` 的入站补丁（`src/inbound.js`）干的；本插件是“模型自己决定调工具”。两者能力重叠但不互相调用。
2. **`dsh-qq-onebot` 的补丁是本地改在 `node_modules` 里的**，升级即丢，发布版仍需自行打补丁才能拿到完整效果（我们暂不向上游提 PR）。
3. **NapCat 需要一行补丁**才拿得到文件/视频本体：见 [`patches/napcat-packetstatus.md`](./patches/napcat-packetstatus.md)。同样是记录在案、自取自用，未提上游 PR。

### 默认启用哪些能力

| 能力 | 默认 | 依赖 |
|---|---|---|
| 抽帧 / 拼图 / 截帧 | 开 | ffmpeg（必需） |
| 读字幕轨（软字幕） | 开 | ffmpeg |
| 字幕条（裁字幕带拼图给模型读） | 开 | ffmpeg |
| 语音转写 | 配了 `asrModelDir` 才开 | python + sherpa-onnx + SenseVoice |
| 声音特征 | 开（有 python 时） | python + numpy |
| **硬字幕 OCR（tesseract）** | **关**（需 `subtitleOcr: true`） | tesseract + chi_sim |

也就是说：**只装 DSH + ffmpeg 就能用**，tesseract 不装、甚至不打开都不影响主流程。

如果你只是想在 DSH 网页端用：只需要本文第一、二节里的东西（DSH + ffmpeg），**不需要任何 QQ 相关组件**。

