/**
 * dsh-qq-video：QQ → DSH 的视频桥。
 *
 * 它不是"给模型装上眼睛和耳朵"——理解全在大模型自己。它只把 QQ 里那条视频
 * 变成模型能读的素材，跟着消息一起递过去：
 *   · 图 —— 按整段时长抽帧，拼成九宫格（一张图 9 个画面，多张就能看几十个）；
 *   · 字 —— 字幕（字幕轨直抽 / 硬字幕 OCR）+ 语音转写（SenseVoice）+ 声音特征（BPM、响度、频段）。
 * 定位是 qqbot 的辅助插件：视频进不了 DSH，是因为 QQ 只给了个 [视频] 占位符，
 * 不是模型不会看。
 *
 * 依赖是可选的，缺谁少谁：
 *   ffmpeg/ffprobe  必需（抽帧、拼图、截帧、抽音轨）
 *   yt-dlp          只在给链接时需要
 *   tesseract       硬字幕 OCR（+ chi_sim 语言包）
 *   python          声音特征（numpy）；语音转写再加 sherpa-onnx + SenseVoice 模型
 */
import { mkdir, readFile, readdir, rm, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'

import { run, hasCommand, probeDuration, probeSize, hasAudioTrack } from './lib/probe.js'
import { extractFrames, captureFrame, captureBand } from './lib/frames.js'
import { extractSubtitles, sampleBandTimes, detectSubtitlePresence } from './lib/subtitles.js'
import { analyzeAudio } from './lib/audio.js'

export const name = 'dsh-qq-video'
export const inject = ['tools', 'attachments']

const DEFAULTS = {
  ffmpegPath: 'ffmpeg',
  ffprobePath: 'ffprobe',
  ytDlpPath: 'yt-dlp',
  tesseractPath: 'tesseract',
  pythonPath: 'python',
  cacheDir: '',
  maxMB: 100,
  cells: 9,
  maxSheets: 9,
  spanSec: 120,
  maxFrames: 8,
  every: 0,
  subtitles: true,
  // 硬字幕 OCR 默认关：实测对花字/特效字偏得厉害，字幕轨能读就读，读不到就靠语音转写
  subtitleOcr: false,
  // 字幕条：把字幕带裁下来拼成图交给模型自己读（比 tesseract 准得多）
  subtitleStrip: true,
  subtitleStripMax: 32,
  stripPerImage: 6,
  subtitleLang: 'chi_sim',
  subtitleMaxOcr: 400,
  subtitleMaxSec: 600,
  audio: true,
  asrModelDir: '',
  audioMaxSec: 180,
  keepHours: 24,
  keepDirs: 20,
}

function makeLogger() {
  const tag = '[dsh-qq-video]'
  return {
    info: (m) => console.log(`${tag} ${m}`),
    warn: (m) => console.warn(`${tag} ${m}`),
  }
}

export function apply(ctx, config = {}) {
  const tools = ctx.get?.('tools')
  const attachments = ctx.get?.('attachments')
  if (!tools?.register || !attachments?.saveImage) {
    console.log('[dsh-qq-video] tools/attachments 服务不可用，工具未注册')
    return
  }

  const cfg = { ...DEFAULTS, ...(config ?? {}) }
  const logger = makeLogger()
  const cacheDir = String(cfg.cacheDir || '').trim() || join(homedir(), '.dsh', 'qq-video-cache')
  const env = {
    ffmpeg: String(cfg.ffmpegPath || 'ffmpeg'),
    ffprobe: String(cfg.ffprobePath || 'ffprobe'),
    ytDlp: String(cfg.ytDlpPath || 'yt-dlp'),
    tesseract: String(cfg.tesseractPath || 'tesseract'),
    python: String(cfg.pythonPath || 'python'),
    logger,
  }
  const maxBytes = (Number(cfg.maxMB) || 100) * 1024 * 1024

  /** 可选引擎有没有装：没有就把对应能力关掉，而不是让工具报错。 */
  let hasTesseract = true
  let hasPython = true
  void Promise.all([hasCommand(env.tesseract), hasCommand(env.python)]).then(([t, p]) => {
    hasTesseract = t
    hasPython = p
    if (!t) logger.info('没找到 tesseract，硬字幕 OCR 关闭（字幕轨仍可直抽）')
    if (!p) logger.info('没找到 python，声音特征与语音转写关闭')
  })

  function envForFeature({ subtitles = cfg.subtitles, subtitleOcr = cfg.subtitleOcr, audio = cfg.audio } = {}) {
    const wantSubs = subtitles !== false
    return {
      ...env,
      subtitlesWanted: wantSubs,
      // tesseract 只负责「硬字幕 OCR」。关掉它不影响读字幕轨。
      tesseract: wantSubs && subtitleOcr && hasTesseract ? env.tesseract : '',
      python: audio !== false && hasPython ? env.python : '',
    }
  }

  /**
   * 跑外部命令，把「找不到程序」翻译成人话。
   * 原来直接抛 `spawn yt-dlp ENOENT`，模型和人都不知道下一步该干什么。
   */
  async function runTool(cmd, args, timeoutMs, hint) {
    try {
      return await run(cmd, args, timeoutMs)
    } catch (err) {
      const msg = String(err?.message ?? '')
      if (/ENOENT|not found|cannot find/i.test(msg)) throw new Error(hint)
      throw err
    }
  }

  /** 必需工具在不在；不在就带着「怎么装」一起报错。 */
  async function requireTool(cmd, hint) {
    const ok = await hasCommand(cmd)
    if (!ok) throw new Error(hint)
  }

  /** 下载 / 定位源文件；返回本地路径和「是不是我们下的」。 */
  async function resolveSource(source, dir) {
    const isUrl = /^https?:\/\//i.test(source)
    if (!isUrl) {
      const ok = await stat(source).then((s) => s.isFile()).catch(() => false)
      if (!ok) throw new Error(`本地文件不存在：${source}`)
      return { path: source, downloaded: false }
    }
    await requireTool(env.ytDlp, `没装 yt-dlp：下载链接要靠它。装法：pip install yt-dlp（或 apt/pkg install yt-dlp），也可以用本地文件路径绕过。`)
    await runTool(env.ytDlp, [
      '--no-playlist', '-f', 'mp4/best',
      '--max-filesize', `${Math.round(maxBytes / 1048576)}M`,
      '-o', join(dir, 'video.%(ext)s'), source,
    ], 900000, `yt-dlp 执行失败，检查它是否可正常运行：${env.ytDlp}`)
    const files = await readdir(dir)
    const video = files.find((f) => f.startsWith('video.'))
    if (!video) throw new Error(`下载完成但没找到视频（可能超过 ${Math.round(maxBytes / 1048576)}MB 被跳过）`)
    return { path: join(dir, video), downloaded: true }
  }

  async function pruneCache() {
    try {
      const entries = await readdir(cacheDir)
      const dirs = []
      for (const e of entries) {
        const p = join(cacheDir, e)
        const s = await stat(p).catch(() => null)
        if (s?.isDirectory()) dirs.push({ p, mtime: s.mtimeMs })
      }
      dirs.sort((a, b) => b.mtime - a.mtime)
      const cutoff = Date.now() - (Number(cfg.keepHours) || 24) * 3600 * 1000
      const keep = Math.max(1, Number(cfg.keepDirs) || 20)
      for (const [i, d] of dirs.entries()) {
        if (i >= keep || d.mtime < cutoff) await rm(d.p, { recursive: true, force: true }).catch(() => {})
      }
    } catch {
      /* 清缓存失败不影响主流程 */
    }
  }

  // ── watch_video ───────────────────────────────────────────────────
  tools.register({
    name: 'watch_video',
    description:
      '看视频：给 http(s) 链接（B站/A站等，需要 yt-dlp）或本机绝对路径。' +
      '会抽帧拼成九宫格交给你看，并把字幕、语音转写、声音特征一并给你。看完再回答。',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: '视频链接（http/https）或本机绝对路径' },
        cells: { type: 'integer', description: '每张拼图几格（默认 9 = 3×3；4 更清楚，16 看得更多）' },
        sheets: { type: 'integer', description: '最多拼几张图（默认 9；实际张数还会按视频长度收缩）' },
        spanSec: { type: 'integer', description: '平均每多少秒配一张拼图（默认 120）' },
        every: { type: 'integer', description: '指定抽帧间隔（秒）；给了就按它抽，忽略上面的按长度分配' },
        maxFrames: { type: 'integer', description: '指定抽几帧（配合 every 用，上限 64）' },
        subtitles: { type: 'boolean', description: '要不要读字幕轨（软字幕，默认 true）' },
        subtitleOcr: {
          type: 'boolean',
          description: '要不要对硬字幕做 OCR（默认 false——实测对花字/特效字幕偏得厉害；需要时再打开）',
        },
        subtitleStrip: {
          type: 'boolean',
          description: '要不要把字幕带裁成条拼成图交给你自己读（默认 true，比 OCR 准得多）',
        },
        audio: { type: 'boolean', description: '要不要转写语音和量声音特征（默认 true）' },
      },
      required: ['source'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          source: { type: 'string' },
          images: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                attachmentId: { type: 'string' },
                mediaType: { type: 'string' },
                width: { type: 'integer' },
                height: { type: 'integer' },
                bytes: { type: 'integer' },
              },
              required: ['attachmentId', 'mediaType', 'width', 'height', 'bytes'],
            },
          },
          subtitleSource: { type: 'string' },
          subtitleText: { type: 'string' },
          audioTranscript: { type: 'string' },
          audioMusic: { type: 'string' },
          note: { type: 'string' },
        },
        required: ['source', 'images', 'subtitleSource', 'subtitleText', 'audioTranscript', 'audioMusic', 'note'],
      },
      render: (_args, v) => {
        const blocks = [{ type: 'text', text: v.note }]
        for (const img of v.images) {
          blocks.push({
            type: 'image',
            attachment: {
              attachmentId: img.attachmentId,
              mediaType: img.mediaType,
              bytes: img.bytes,
              width: img.width,
              height: img.height,
            },
          })
        }
        if (v.subtitleText) blocks.push({ type: 'text', text: `[视频字幕]\n${v.subtitleText}` })
        if (v.audioTranscript) blocks.push({ type: 'text', text: `[视频里的说话]\n${v.audioTranscript}` })
        if (v.audioMusic) blocks.push({ type: 'text', text: `[声音特征] ${v.audioMusic}` })
        return blocks
      },
    },
    async execute(args) {
      const source = String(args?.source ?? '').trim()
      if (!source) throw new Error('source 不能为空')
      await requireTool(env.ffmpeg, '没装 ffmpeg：抽帧、拼图、抽音轨全靠它。装法：apt install ffmpeg / pkg install ffmpeg')
      await requireTool(env.ffprobe, '没装 ffprobe：读视频时长/分辨率要用它，通常随 ffmpeg 一起装。')
      const started = Date.now()
      const jobDir = join(cacheDir, randomUUID())
      await mkdir(jobDir, { recursive: true })

      const { path: videoPath } = await resolveSource(source, jobDir)
      const bytes = await stat(videoPath).then((s) => s.size).catch(() => 0)
      if (bytes > maxBytes) throw new Error(`视频 ${(bytes / 1048576).toFixed(1)}MB，超过上限 ${Math.round(maxBytes / 1048576)}MB`)

      const duration = await probeDuration(env.ffprobe, videoPath)
      const size = await probeSize(env.ffprobe, videoPath)
      const featureEnv = envForFeature({
        subtitles: args?.subtitles,
        subtitleOcr: args?.subtitleOcr,
        audio: args?.audio,
      })

      // 指定 every/maxFrames 时按老路子均匀抽帧，不拼图（方便逐帧细看）
      let frameFiles = []
      let frameMeta = {}
      // 0 = 没指定，交给 extractFrames 按视频长度分（这里不能先 clamp 到 1，否则永远走固定间隔）
      const fixedEvery = Math.max(0, Math.round(Number(args?.every) || 0))
      const fixedMax = Math.min(64, Math.max(0, Math.round(Number(args?.maxFrames) || 0)))
      if (fixedEvery > 0) {
        const n = fixedMax || Math.min(16, Math.max(1, Math.ceil((duration || 30) / fixedEvery)))
        await run(env.ffmpeg, [
          '-y', '-loglevel', 'error', '-i', videoPath,
          '-vf', `fps=1/${fixedEvery},scale=640:-2`,
          '-frames:v', String(n), join(jobDir, 'frame_%03d.png'),
        ], 180000)
        frameFiles = (await readdir(jobDir))
          .filter((f) => /^frame_\d+\.png$/.test(f))
          .sort()
          .map((f) => join(jobDir, f))
        frameMeta = { frames: frameFiles.length, every: fixedEvery, sheets: 0 }
      } else {
        const res = await extractFrames(videoPath, jobDir, {
          ffmpeg: env.ffmpeg,
          duration,
          cells: args?.cells ?? cfg.cells,
          maxSheets: args?.sheets ?? cfg.maxSheets,
          spanSec: args?.spanSec ?? cfg.spanSec,
          logger,
        })
        frameFiles = res.files
        frameMeta = res.meta
      }

      const subs = featureEnv.tesseract
        ? await extractSubtitles(videoPath, join(jobDir, '字幕'), {
            ...featureEnv,
            duration,
            size,
            fps: 2,
            maxOcr: Number(cfg.subtitleMaxOcr) || 400,
            maxSec: Number(cfg.subtitleMaxSec) || 600,
            lang: cfg.subtitleLang,
          })
        : { source: 'none', lines: [], text: '' }

      let audioRes = { transcript: '', transcriptLines: 0, music: '' }
      if (featureEnv.python && await hasAudioTrack(env.ffprobe, videoPath)) {
        audioRes = await analyzeAudio(videoPath, join(jobDir, '声音'), {
          ...featureEnv,
          duration,
          modelDir: cfg.asrModelDir,
          maxSec: Number(cfg.audioMaxSec) || 180,
          chunkSec: 20,
        })
      }

      const images = []
      for (const f of frameFiles) {
        const data = await readFile(f)
        const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: f.split('/').pop() })
        images.push({
          attachmentId: ref.attachmentId,
          mediaType: ref.mediaType ?? 'image/png',
          width: Number(ref.width) || 0,
          height: Number(ref.height) || 0,
          bytes: Number(ref.bytes) || data.length,
        })
      }

      // ── 字幕条：把字幕带裁下来拼成图，让模型自己读 ──
      // tesseract 对花字/特效字/竖排水印偏得离谱（实测整段乱码），而模型看着图能读准。
      const stripImages = []
      let stripInfo = null
      let stripSkipped = false
      const wantStrip = args?.subtitleStrip ?? cfg.subtitleStrip
      if (wantStrip && featureEnv.subtitlesWanted) {
        try {
          const bandDir = join(jobDir, '字幕带')
          await mkdir(bandDir, { recursive: true })
          // 先看有没有白字字幕：没字幕的视频（风景/楼/路）别白占图片位
          const presence = await detectSubtitlePresence(videoPath, {
            ffmpeg: env.ffmpeg,
            size,
            maxSec: Math.min(120, Math.max(10, duration)),
          })
          const times = presence.likely ? sampleBandTimes(duration, Number(cfg.subtitleStripMax) || 32, 2) : []
          stripSkipped = !presence.likely
          if (presence.likely) logger.info(`字幕检测：近白峰值 ${(presence.ratio * 100).toFixed(2)}%，按有字幕处理`)
          else logger.info('字幕检测：底部没有白字，跳过字幕条')
          if (times.length > 0) {
            const perImage = Math.max(1, Math.min(16, Math.round(Number(cfg.stripPerImage)) || 8))
            for (let i = 0; i < times.length; i += 1) {
              await captureBand(videoPath, times[i], join(bandDir, `band_${String(i).padStart(3, '0')}.png`), {
                ffmpeg: env.ffmpeg,
              })
            }
            const groups = Math.min(4, Math.ceil(times.length / perImage))
            for (let g = 0; g < groups; g += 1) {
              const sheet = join(bandDir, `strip_${g + 1}.png`)
              await run(env.ffmpeg, [
                '-y', '-loglevel', 'error',
                '-start_number', String(g * perImage),
                '-i', join(bandDir, 'band_%03d.png'),
                '-vf', `tile=1x${perImage}:padding=2:color=black`,
                '-frames:v', '1', sheet,
              ], 60000).catch(() => {})
              const ok = await stat(sheet).then((st) => st.size > 0).catch(() => false)
              if (!ok) continue
              const data = await readFile(sheet)
              const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: `strip-${g + 1}.png` })
              stripImages.push({
                attachmentId: ref.attachmentId,
                mediaType: ref.mediaType ?? 'image/png',
                width: Number(ref.width) || 0,
                height: Number(ref.height) || 0,
                bytes: Number(ref.bytes) || data.length,
              })
            }
            stripInfo = { count: times.length, images: stripImages.length, perImage }
            logger.info(`字幕条：${times.length} 条 → ${stripImages.length} 张图`)
          }
        } catch (err) {
          logger.warn(`字幕条生成失败：${err?.message ?? err}`)
        }
      }

      const notes = []
      notes.push(`时长 ${Math.round(duration)}s，画面 ${size.width}×${size.height}，共 ${frameMeta.frames ?? 0} 帧`)
      if (frameMeta.sheets > 0) {
        notes.push(`拼成 ${frameMeta.sheets} 张 ${frameMeta.cols}×${frameMeta.rows} 九宫格（第 1 张最早，内部从左到右、从上到下，每格约 ${frameMeta.every}s）`)
      } else if (frameMeta.frames > 0) {
        notes.push(`按每 ${frameMeta.every}s 一帧给出，按时间顺序`)
      }
      if (subs.lines?.length) {
        notes.push(subs.source === 'embedded' ? `字幕 ${subs.lines.length} 条（取自字幕轨，原文准确）` : `字幕 ${subs.lines.length} 条（OCR，可能有错字）`)
      } else if (featureEnv.tesseract) {
        notes.push('这个视频没有可提取的字幕')
      } else if (stripSkipped) {
        notes.push('底部没有检测到白字字幕，跳过字幕条')
      } else if (stripInfo) {
        notes.push(`字幕带 ${stripInfo.count} 条 → ${stripInfo.images} 张图（每张 ${stripInfo.perImage} 条，按时间先后；这些是原始画面，字比任何 OCR 都准）`)
      } else if (featureEnv.subtitlesWanted) {
        // 没开 OCR、也没有字幕轨/字幕条：说清楚，免得模型以为"没字幕"就是没说话
        notes.push('没有抓到字幕（硬字幕 OCR 默认关闭，靠语音转写）')
      }
      if (audioRes.transcriptLines) notes.push(`语音转写 ${audioRes.transcriptLines} 段`)
      if (audioRes.music) notes.push('附了声音特征')
      notes.push(`耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`)
      const note = notes.join('；')

      logger.info(`watch_video ${source} → ${images.length} 图 / 字幕 ${subs.lines?.length ?? 0} / 转写 ${audioRes.transcriptLines}`)
      void pruneCache()

      return {
        source,
        images: [...images, ...stripImages],
        subtitleSource: subs.source,
        subtitleText: subs.text ?? '',
        audioTranscript: audioRes.transcript ?? '',
        audioMusic: audioRes.music ?? '',
        note,
      }
    },
  })

  // ── video_frame ───────────────────────────────────────────────────
  tools.register({
    name: 'video_frame',
    description:
      '从某个视频里截指定秒数的原始画面。默认只裁底部字幕带（用来核对 OCR 认的字），mode=full 给整帧。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '视频绝对路径（watch_video 返回过的本地文件）' },
        time: { type: 'number', description: '第几秒，可带小数' },
        mode: {
          type: 'string',
          enum: ['subtitle', 'full'],
          description: 'subtitle = 只裁底部字幕带（默认）；full = 整帧',
        },
      },
      required: ['path', 'time'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          time: { type: 'number' },
          path: { type: 'string' },
          attachmentId: { type: 'string' },
          mediaType: { type: 'string' },
          width: { type: 'integer' },
          height: { type: 'integer' },
          bytes: { type: 'integer' },
          note: { type: 'string' },
        },
        required: ['time', 'path', 'attachmentId', 'mediaType', 'width', 'height', 'bytes', 'note'],
      },
      render: (_args, v) => [
        { type: 'text', text: v.note },
        {
          type: 'image',
          attachment: {
            attachmentId: v.attachmentId,
            mediaType: v.mediaType,
            bytes: v.bytes,
            width: v.width,
            height: v.height,
          },
        },
      ],
    },
    async execute(args) {
      const video = String(args?.path ?? '').trim()
      if (!video) throw new Error('path 不能为空')
      await requireTool(env.ffmpeg, '没装 ffmpeg：截帧要靠它。装法：apt install ffmpeg / pkg install ffmpeg')
      const ok = await stat(video).then((s) => s.isFile()).catch(() => false)
      if (!ok) throw new Error(`视频不存在：${video}`)
      const t = Math.max(0, Number(args?.time) || 0)
      const mode = args?.mode === 'full' ? 'full' : 'subtitle'
      const dir = join(cacheDir, 'frames')
      await mkdir(dir, { recursive: true })
      const out = join(dir, `frame-${randomUUID()}.png`)
      try {
        await captureFrame(video, t, out, { ffmpeg: env.ffmpeg, ffprobe: env.ffprobe, mode })
        const data = await readFile(out)
        const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: `frame-${t}s.png` })
        return {
          time: t,
          path: video,
          attachmentId: ref.attachmentId,
          mediaType: ref.mediaType ?? 'image/png',
          width: Number(ref.width) || 0,
          height: Number(ref.height) || 0,
          bytes: Number(ref.bytes) || data.length,
          note:
            mode === 'subtitle'
              ? `第 ${t}s 的原始字幕带（未压缩、未拼图），照这张核对文字。`
              : `第 ${t}s 的整帧原图。`,
        }
      } finally {
        await unlink(out).catch(() => {})
      }
    },
  })

  logger.info('watch_video / video_frame 已注册')
}

// 给 dsh-qq 用的入站入口（QQ 视频消息 → 图块 + 说明）。
// 单独一个文件，宿主侧的接线只有几行；这一层被 pnpm 重装冲掉时，
// 重活还在这个包里，patches/apply.js 一条命令就能补回来。
export { attachQqVideo } from './lib/qq-attach.js'
// QQ 语音条 → 文字（dsh-qq 自带的 vosk 在这台机器上装不起来，走同一条 SenseVoice）
export { attachQqVoice, transcribeWav, formatVoiceSegments } from './lib/qq-voice.js'
