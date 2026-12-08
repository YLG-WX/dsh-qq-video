# 来源与致谢 · Credits & Provenance

本文件逐项说明：**哪些是 AI 写的、哪些来自别的项目**。

- 出品：**赤石科技**（MC 梗，自嘲用的名头）
- 版权人 / 项目所有人：**YLG-WX**
- 实现（代码与文档）：**DeepSeek V4.1 Flash 1017**（AI agent）

---

## 一、本插件自己实现的（AI 编写，未从其他项目复制）

| 文件 | 内容 |
|---|---|
| `index.js` | 工具注册、配置解析、缓存清理、流程编排 |
| `lib/probe.js` | 外部命令封装、视频探测（时长/分辨率/音轨/字幕轨） |
| `lib/frames.js` | 抽帧、九宫格拼图、按秒截帧 |
| `lib/subtitles.js` | 字幕轨直抽 SRT + 硬字幕 OCR（裁带、变化检测、去重合并） |
| `lib/audio.js` | 音轨抽取、声音特征、语音转写调度 |
| `tools/asr_sensevoice.py` | SenseVoice 调用与分段转写 |
| `tools/music_features.py` | 声音特征计算（BPM/响度/频段/质心/静音比） |
| `test/` | 测试套件（24 个用例） |
| `README.md` / `README.en.md` / `DEPENDENCIES.md` / `DISCLAIMER.md` / `CHANGELOG.md` / `patches/` | 文档 |

核查方式：用上游 `dsh-qq-onebot` 的独有字符串（如 `图片没能交给模型`、`顺手收进表情包收藏`、`earlyImages`）在本仓库检索，**零命中**。

---

## 二、只借了思路的部分（不是我们原创）

| 借用的东西 | 原始出处 | 许可 | 用了多少 |
|---|---|---|---|
| 「图片作为内容块直接交给模型」的接口用法：调宿主 `attachments.saveImage()` 存图，再用 `{type:'image', attachment}` 投递 | `dsh-qq-onebot` 的 `src/native-images.js`（作者 xier）；该文件自述**移植自**社区补丁 [ouo-77/dsh-qq-vision-fix](https://github.com/ouo-77/dsh-qq-vision-fix) | MIT | **仅思路**，代码独立重写，未复制 |

除这一条外，本插件没有借用其他项目的设计或代码。

---

## 三、不随包分发的外部工具与模型（用户自行安装）

| 工具 / 资产 | 上游项目 | 许可 | 我们怎么用 |
|---|---|---|---|
| `ffmpeg` / `ffprobe` | FFmpeg | LGPL-2.1+ 或 GPL-2.0+（视构建选项） | 命令行子进程调用，不链接 |
| `tesseract` | tesseract-ocr | Apache-2.0 | 命令行子进程调用 |
| `chi_sim.traineddata` | tesseract-ocr/tessdata | Apache-2.0 | 语言数据文件 |
| `yt-dlp` | yt-dlp | Unlicense | 命令行子进程调用 |
| `numpy` | NumPy | BSD-3-Clause | Python 库 |
| `sherpa-onnx` | k2-fsa/sherpa-onnx | Apache-2.0 | Python 库 |
| SenseVoice int8 模型 | 阿里巴巴 FunAudioLLM / ModelScope | 模型自带 LICENSE，指向 FunASR 仓库许可，**使用前请自行确认** | 模型权重文件 |
| DeepSeek Harness（DSH） | DeepSeek | MIT | 宿主运行时 |

这些**都不在包内**，也都不由我们分发（详见 [DEPENDENCIES.md](./DEPENDENCIES.md)）。

---

## 四、文档里记录的第三方问题

| 文档 | 内容 | 归属 |
|---|---|---|
| [`patches/napcat-packetstatus.md`](./patches/napcat-packetstatus.md) | NapCat `packetStatus` 自检误判的症状、根因与一行补丁 | 文档由本项目编写；NapCat 是 [NapNeko/NapCatQQ](https://github.com/NapNeko/NapCatQQ) 项目，许可见其仓库 |

---

## 五、明确没有做的事

- 没有打包任何第三方二进制、模型权重
- 没有复制其他项目的源码（见第一节核查方式）
- 没有使用 `aubio` / `chromaprint`：那是本项目作者**部署环境**里另外装的工具，与本插件无关
- 没有遥测、上报、在线激活
