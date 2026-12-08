# dsh-qq-onebot 1.5.0 的本地改动快照

这里放的是 `dsh-qq-onebot@1.5.0` 的**四个改动过的文件**，原样快照。
`patches/apply-dsh-qq.mjs` 会把它们覆盖回 `node_modules`，用来在 pnpm 重装后一条命令恢复。

## 为什么会有这个东西

2026-12-08 上午装另一个插件时触发了 `pnpm install`，`dsh-qq-onebot` 被重装成官方 1.5.0，
我们在 12-07/12-08 改在 `node_modules` 里的东西全没了：视频入站、字幕条、语音转写、
图片上限 9，全部退回原版。日志里只留下一句「这条视频我拿不到文件」，
从外面看就像功能「又坏了」，其实代码没了。

从此改成两层：

- **重活**放在本插件（`lib/qq-attach.js`），跟 dsh-qq 无关，重装不掉；
- **接线**（这几个文件）留快照，重装后跑一次 `apply-dsh-qq.mjs` 就回来。

## 改了哪四个文件

| 文件 | 改动 |
|---|---|
| `src/onebot/segment.js` | `video` 段保留 file / fileId / url / path / fileSize / duration / name；`file` 段保留 `file_id` 与文件名 |
| `src/inbound.js` | 视频消息调用 `dsh-qq-video` 的 `attachQqVideo()`（抽帧拼图 / 字幕条 / 转写 / 声音特征），图和说明接在正文后面 |
| `src/config.js` | 新增 `videoMaxMB` / `videoCells` / `videoSpanSec` / `videoMaxSheets` / `videoSubtitleStrip` / `videoStripPerImage` / `videoStripMaxSamples` / `videoAudio` / `videoAudioMaxSec` / `senseVoiceDir` / `ffmpegPath` / `ffprobePath` / `pythonPath` |
| `src/native-images.js` | 单轮图片上限 4 → 9（`MAX_IMAGES_ONE_TURN`），拼图与字幕条共用这个额度 |

另外全项目把「她」改成「他」、「姐姐」改成「主人」——这是**个人定制，不进上游**。

## 版权

这几个文件来自 [2710586329/dsh-qq](https://github.com/2710586329/dsh-qq)（MIT），
原许可证见 `LICENSE-upstream`。改动部分同样按 MIT 发布；出问题找我们，别去找上游。

## 用法

```bash
# 看当前装了什么、有没有丢改动
node patches/apply-dsh-qq.mjs --check

# 恢复（备份原文件到 *.bak-日期，可回滚）
node patches/apply-dsh-qq.mjs
```
