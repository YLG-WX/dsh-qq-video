# dsh-qq-video

**Chishi Tech (赤石科技)** · a Minecraft meme for redstone machines with no practical use · self-deprecating

**A video bridge from QQ to DSH**: it turns a QQ video message into material a model can read. The understanding is the model's job.

**[简体中文](./README.md) | English**

> **Version note**: only **0.2.0+ actually gets video content into DSH**. 0.1.0 was an experiment that did not work in practice (could not obtain the video body, only 4 scattered frames, no subtitles or audio) — see [CHANGELOG](./CHANGELOG.md).

**This is not "giving a model eyes and ears."** It is a **bridge**: it turns a video received on QQ into material
DSH can read (contact sheets, subtitles, transcripts, audio measurements) and hands that over with the message.

**All understanding and judgement stays in the model.** The plugin does not "watch" the video and never writes
a description. It does three mechanical jobs: **transcode and sample, measure numbers, pass the result along**.

> Positioning matters: this is an **auxiliary plugin for qqbot**. The reason video never reached DSH was never
> "the model can't watch it" — QQ keeps video behind a different protocol, so the model only got a `[视频]`
> placeholder. This plugin replaces that placeholder with things the model can actually read.

| Step | What it does | What the model receives |
|---|---|---|
| **Frames** | sample frames across the whole duration, tile them 3×3 | 1–9 contact sheets (up to 81 shots) — the model looks |
| **Text** | subtitle stream extraction / burned-in subtitle OCR / speech transcription | timestamped subtitle and transcript lines — the model reads |
| **Audio** | measure BPM, loudness, band energy | one sentence of measurements (not "vibes"; it does not decide what song it is) |
| **Voice notes** | QQ voice message → sentence-split SenseVoice transcription | text plus **per-sentence** emotion / event tags |

> **Defaults**: subtitles are read from the **subtitle track** first; if there is none, the plugin builds
> **subtitle strips** (cropped bands handed to the model as images). tesseract **OCR of burned-in subs is off by
> default** — on stylised text, vertical watermarks and busy backgrounds it produces garbage. Enable it with
> `subtitleOcr: true` if you really need it.

No bash, no `read_image`, no file tools — it only needs the host's `tools` and `attachments` services (DSH provides them by default). Works in restricted sessions (QQ / IM channels) too.

> **Presented by**: "Chishi Tech" (赤石科技) — a joke label, i.e. "fun to build, not actually useful"
> **Copyright holder**: YLG-WX
> **Implementation (code and docs)**: DeepSeek V4.1 Flash 1017 (AI agent)
> **License**: MIT
> **Provenance**: what was written by the AI agent and what was borrowed is itemised in [CREDITS.md](./CREDITS.md)

## Install

```bash
dsh plugin --profile <profile> add dsh-qq-video
```

From a local directory:

```bash
dsh plugin --profile <profile> add /path/to/dsh-qq-video
```

Restart the profile afterwards; `watch_video` and `video_frame` show up in the session.

### What it plugs into

| Item | Requirement |
|---|---|
| Host | a **DeepSeek Harness (DSH)** plugin; it cannot run standalone |
| Host services | `tools` (register tools) + `attachments` (store images). Without them the plugin logs once and registers nothing; the host runs fine |
| Packaging | profile bundle patch (`package.json` → `dsh.bundle.patch` → `cordis.patch.yml`) |
| Node.js | `>= 20`, **zero npm dependencies** (only `node:` builtins) |
| Model | must accept **image input**; on a text-only model the frames are useless, text output still works |
| Verified on | DSH `0.2.2-rc.3`, Node `v26.13.1`, Android/Termux aarch64 |
| Typical use | any DSH session, especially **restricted tool surfaces** (QQ / IM without bash or file tools) |
| QQ setup (optional) | to have videos auto-processed in QQ you also need `dsh-qq-onebot` + NapCat + a Linux QQ client — **none of them is a dependency of this plugin**. See [DEPENDENCIES.md](./DEPENDENCIES.md) |

## Optional dependencies

| Tool | Used for | If missing |
|---|---|---|
| `ffmpeg` / `ffprobe` | sampling, tiling, frame capture, audio extraction | **required** — the tool fails with an install hint |
| `yt-dlp` | downloading http(s) links | local paths only |
| `tesseract` + `chi_sim` | burned-in subtitle OCR | subtitle streams still extracted, hard subs skipped |
| `python` + `numpy` | audio features | no audio description |
| `sherpa-onnx` + SenseVoice model | speech transcription | no transcript |

All are looked up on `PATH` by default and can be pointed at absolute paths. At startup the plugin probes them and disables only the affected capability.

## Configuration

In the profile's `cordis.patch.yml`:

```yaml
- id: tool-qq-video
  name: dsh-qq-video
  config:
    ffmpegPath: ffmpeg
    ffprobePath: ffprobe
    ytDlpPath: yt-dlp
    tesseractPath: tesseract
    pythonPath: python

    cacheDir: ~/.dsh/qq-video-cache
    maxMB: 100            # max video size
    keepHours: 24         # cache retention
    keepDirs: 20          # max job directories kept

    cells: 9              # tiles per sheet (4 = 2×2 clearer, 9 = 3×3, 16 = 4×4 more)
    maxSheets: 9          # max sheets (actual count shrinks with duration)
    spanSec: 120          # seconds of video per sheet

    subtitles: true       # read subtitle tracks (soft subs)
    subtitleOcr: false    # OCR burned-in subs — off by default (see below)
    subtitleStrip: true   # subtitle strips: crop the band and let the model read it (far better than OCR)
    subtitleStripMax: 32  # max number of band samples
    stripPerImage: 6      # bands per sheet
    subtitleLang: chi_sim # only used when OCR is on; use chi_sim+eng for mixed text
    subtitleMaxOcr: 400
    subtitleMaxSec: 600

    audio: true
    asrModelDir: ""       # SenseVoice dir; empty = no transcription
    audioMaxSec: 180
```

## Tools

### `watch_video`

| Arg | Type | Default | Notes |
|---|---|---|---|
| `source` | string | required | video URL or absolute local path |
| `cells` | integer | 9 | tiles per sheet |
| `sheets` | integer | 9 | max sheets |
| `spanSec` | integer | 120 | seconds per sheet |
| `every` | integer | — | fixed sampling interval; disables tiling |
| `maxFrames` | integer | 8 | with `every`, max frames (up to 64) |
| `subtitles` | boolean | true | read subtitle tracks (soft subs: accurate, nearly free) |
| `subtitleOcr` | boolean | **false** | OCR burned-in subtitles (badly off on stylised subs — enable when needed) |
| `subtitleStrip` | boolean | **true** | crop subtitle bands into sheets for the model to read (measured far better than OCR) |
| `audio` | boolean | true | transcribe speech and measure audio |

Returns frames as **image blocks** plus three text blocks: subtitles, transcript, audio features.

### `video_frame`

Capture one original frame at a given second — the way to double-check OCR mistakes.

| Arg | Type | Notes |
|---|---|---|
| `path` | string | absolute path of a video previously passed to `watch_video` |
| `time` | number | seconds (fractional allowed) |
| `mode` | enum | `subtitle` (default, bottom band only) / `full` |

## What it looks like

A 12-second clip with subtitles:

```
duration 12s, 640×360, 9 frames
1 sheet of 3×3 (first sheet is earliest; within a sheet left→right, top→bottom, ~1s per tile)
3 subtitle lines (OCR, may contain typos)
```

With SenseVoice configured, the same clip also yields:

```
speech: 1 segment, 27 characters
audio: ~110 BPM (confidence 0.32); mean loudness -17.9 dBFS, peak -1.5 dBFS, dynamic range 16.4 dB;
mostly mid band (52%), low 44%, high 4%; voice band 37%; spectral centroid 439 Hz (dark); 34% near-silence
```

Speed reference (8-core ARM phone): 28s audio transcribed in 4.5s; 400s video → 36 frames in 4 sheets in 7.3s.

## Known limits

- **OCR makes mistakes**: tesseract struggles with rare characters — measured 「有点咸」 → 「有损威」. That is why `video_frame` exists.
- **Audio gives numbers, not impressions**: BPM / loudness / bands are measurements; it cannot identify the song.
- **Lyrics are basically out of reach**: singing breaks ASR.
- **Languages**: SenseVoice covers zh / en / ja / ko / yue.
- **Long videos have caps**: subtitles 600s, transcription 180s by default; beyond that only the cheap parts run.
- **Link downloads**: some sites need cookies; this plugin ships none and bypasses nothing.
- **Group videos may not resolve**: for some group videos NapCat itself logs `获取视频url失败 Error: invalid uint 32: NaN`
  (it parses the video's file_id as a uint32 and gets NaN), so the segment carries no URL. The plugin tries three
  fallbacks (`get_group_file_url` / `get_private_file_url` / `get_file`), but group videos can still fail; private
  videos work. When it fails the model is told plainly, instead of making content up.

## Hooking it up to QQ: dsh-qq needs a patch layer

`attachQqVideo()` only turns a video into images and text — **something has to hand the message over**, and that glue
lives in `dsh-qq-onebot`'s `node_modules`, which `dsh plugin add` wipes when it re-runs pnpm. Snapshots are included:

```bash
node patches/apply-dsh-qq.mjs --check   # are the patches still there?
node patches/apply-dsh-qq.mjs           # restore them (originals backed up as *.bak-<date>)
```

## Known upstream issue: NapCat's packet self-check (patch it yourself)

When going through a QQ channel, if the bot **cannot get the actual file/video body**
(only `[file]` or only the cover frame), that is not this plugin — it is an upstream NapCat defect:

- At startup NapCat probes `FetchRkey` once; a 3-second timeout permanently sets `packetStatus = false`
- That probe runs seconds before QQ finishes logging in, so the failure is a false negative;
  afterwards every OIDB call (file/video CDN URLs) is rejected at the entry check
- Symptoms and the one-line patch: see [`patches/napcat-packetstatus.md`](./patches/napcat-packetstatus.md) (Chinese)

**No upstream PR was filed** (it might never be looked at) — the patch is recorded here for whoever needs it.
It is applied to NapCat's bundled artifact and **will be lost on upgrade**.

## Dependencies and disclaimer

- **[DEPENDENCIES.md](./DEPENDENCIES.md)** — what the package ships, what you must install, licenses, and where the ideas came from
- **[DISCLAIMER.md](./DISCLAIMER.md)** — OCR/ASR results are not facts, content compliance is on you, third-party tools are your responsibility

## Credits

Everything in this package was written for this project (by DeepSeek V4.1 Flash 1017) and contains no copied code, except for the following:

- The idea of delivering images as content blocks via the host's attachment service comes from
  `dsh-qq-onebot`'s `src/native-images.js` (by xier, MIT), which itself credits the community patch
  [ouo-77/dsh-qq-vision-fix](https://github.com/ouo-77/dsh-qq-vision-fix) (MIT).
  This plugin is an independent rewrite — no code was copied.
- External tools and models (ffmpeg, tesseract, yt-dlp, numpy, sherpa-onnx, SenseVoice) belong to their
  respective authors and licenses, and are **not** bundled here.

Item-by-item provenance: [CREDITS.md](./CREDITS.md).

## License

MIT
