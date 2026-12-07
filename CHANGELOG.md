# Changelog

## 0.2.0 — 2026-12-08

拐点是「从只给画面」变成「画面 + 文字 + 声音」。

### 新增

- **九宫格拼图**：抽出的帧用 `tile` 拼成 3×3，张数按视频时长分配（默认每 2 分钟一张，上限 9 张 = 81 个画面）；短视频只用 1 张，不浪费额度
- **字幕提取**：有字幕轨直接抽 SRT（100% 准）；硬字幕走 tesseract OCR——裁底部 32% 字幕带、灰度缩放、96×8 签名检测画面变化、只在变化且检测到白字时才 OCR、连续重复合并
- **语音转写**：sherpa-onnx + SenseVoice（中英日韩粤），按 20 秒分段，产出带时间戳的稿子
- **声音特征**：BPM（含可信度）、平均响度/峰值/动态范围、低中高频占比、人声频段占比、频谱质心、静音比
- **新工具 `video_frame`**：按秒截原始画面，`subtitle` 模式只裁字幕带（核对 OCR 用）、`full` 给整帧
- **可选依赖自检与降级**：缺 tesseract 只关语义字幕、缺 python 只关声音，工具本身照常出图
- **外部工具路径全可配**：ffmpeg / ffprobe / yt-dlp / tesseract / python 都默认从 PATH 找，也可指定绝对路径
- `DISCLAIMER.md`（免责声明）、`DEPENDENCIES.md`（依赖声明）
- `test/` 测试套件（23 个用例，覆盖抽帧、拼图、字幕解析、声音特征、插件层与错误路径）
- GitHub Actions CI（Node 20/22/24 矩阵）

### 变更

- `watch_video` 参数扩展：新增 `cells` / `sheets` / `spanSec` / `subtitles` / `audio`，`every` + `maxFrames` 仍可逐帧细看
- **长视频改逐帧 seek**：超过 60 秒不再用 `fps` 滤镜整段解码（几十分钟的片子会直接超时），改为关键帧跳转逐个取点
- **缺工具时报可读错误**：以前是 `spawn yt-dlp ENOENT`，现在会说「没装 yt-dlp：下载链接要靠它，装法 pip install yt-dlp」
- 视频本体不再抽完即删：留在缓存目录里，供 `video_frame` 回头核对（按 `keepHours` / `keepDirs` 自动清）

### 修复

- 字幕 SRT 剥掉 `<i>` 等标签后会留下双空格
- 拼图张数为 0 时误报「按帧给出」，现在按实际张数描述

### 已知限制

- tesseract 对生僻字会认错（实测「有点咸」→「有损威」），所以配了 `video_frame` 回看原始画面
- 声音特征只是测量值，不是听感；认不出具体是哪首歌
- SenseVoice 只支持中/英/日/韩/粤；唱歌转写会乱

## 0.1.0 — 2026-12-07

首个版本。

- `watch_video`：http(s) 链接（yt-dlp）或本机路径 → 按间隔抽帧 → 帧图经宿主附件服务作为图片块交给模型
- 零 npm 依赖，不需要 bash / read_image / 文件工具
