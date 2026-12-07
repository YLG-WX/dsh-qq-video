// dsh-qq-video：给 agent 一个「看视频」工具。
// 支持 http(s) 链接（yt-dlp 下载，B站/A站等）或本机绝对路径；
// ffmpeg 按间隔抽帧，帧图通过附件服务作为图片块交给模型直接看。
import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'

function run(cmd, args, timeout = 300000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${cmd} 失败: ${String(stderr || err.message || '').slice(0, 400)}`))
        return
      }
      resolve(String(stdout || ''))
    })
  })
}

async function probeDuration(ffprobe, file) {
  try {
    const out = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], 30000)
    const value = Number(String(out).trim())
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

export const name = 'dsh-qq-video'
export const inject = ['tools', 'attachments']

export function apply(ctx, config = {}) {
  const tools = ctx.get?.('tools')
  const attachments = ctx.get?.('attachments')
  if (!tools?.register || !attachments?.saveImage) {
    console.log('[qq-video] tools/attachments 服务不可用，工具未注册')
    return
  }

  const cfg = config ?? {}
  const ffmpeg = String(cfg.ffmpegPath || 'ffmpeg')
  const ffprobe = String(cfg.ffprobePath || 'ffprobe')
  const ytDlp = String(cfg.ytDlpPath || 'yt-dlp')
  const cacheDir = String(cfg.cacheDir || join(homedir(), '.dsh', 'qq-video-cache'))
  const maxMB = Number(cfg.maxMB) || 100
  const defEvery = Number(cfg.every) || 0
  const defMaxFrames = Number(cfg.maxFrames) || 8

  tools.register({
    name: 'watch_video',
    description:
      '看视频：给一个 http(s) 视频链接（B站/A站等）或本机视频绝对路径，按间隔抽帧，' +
      '帧图会作为图片直接交给你看，返回抽帧说明。看完再回答对方。',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: '视频链接（http/https）或本机绝对路径' },
        every: { type: 'integer', description: '每隔多少秒抽一帧，默认 10' },
        maxFrames: { type: 'integer', description: '最多抽几帧，默认 8，最多 16' },
      },
      required: ['source'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          source: { type: 'string' },
          frames: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                index: { type: 'integer' },
                time: { type: 'number' },
                attachmentId: { type: 'string' },
                mediaType: { type: 'string' },
                width: { type: 'integer' },
                height: { type: 'integer' },
                bytes: { type: 'integer' },
              },
              required: ['index', 'time', 'attachmentId', 'mediaType', 'width', 'height', 'bytes'],
            },
          },
          note: { type: 'string' },
        },
        required: ['source', 'frames', 'note'],
      },
      render: (_args, value) => {
        const blocks = [{ type: 'text', text: value.note }]
        for (const f of value.frames) {
          blocks.push({
            type: 'image',
            attachment: {
              attachmentId: f.attachmentId,
              mediaType: f.mediaType,
              bytes: f.bytes,
              width: f.width,
              height: f.height,
            },
          })
        }
        return blocks
      },
    },
    async execute(args) {
      const source = String(args?.source ?? '').trim()
      if (!source) throw new Error('source 不能为空')
      const everyArg = Number(args?.every) || 0
      const maxFrames = Math.max(1, Math.min(16, Number(args?.maxFrames) || defMaxFrames))
      const isUrl = /^https?:\/\//i.test(source)

      await mkdir(cacheDir, { recursive: true })
      const dir = join(cacheDir, randomUUID())
      await mkdir(dir, { recursive: true })

      let videoPath = source
      if (isUrl) {
        await run(ytDlp, ['--no-playlist', '-f', 'mp4/best', '--max-filesize', `${maxMB}M`, '-o', join(dir, 'video.%(ext)s'), source])
        const files = await readdir(dir)
        const video = files.find((f) => f.startsWith('video.'))
        if (!video) throw new Error(`下载完成但没有找到视频文件（可能超过 ${maxMB}MB 被跳过）`)
        videoPath = join(dir, video)
      }

      const maxBytes = maxMB * 1024 * 1024
      const bytes = await stat(videoPath).then((s) => s.size).catch(() => 0)
      if (bytes > maxBytes) {
        throw new Error(`视频 ${(bytes / 1048576).toFixed(1)}MB，超过 ${maxMB}MB 上限，不处理`)
      }

      const duration = await probeDuration(ffprobe, videoPath)
      const every = everyArg || Math.max(2, Math.min(120, Math.ceil((duration || 30) / maxFrames)))

      const framePattern = join(dir, 'frame_%03d.png')
      await run(ffmpeg, [
        '-y', '-loglevel', 'error', '-i', videoPath,
        '-vf', `fps=1/${every},scale=640:-1`,
        '-frames:v', String(maxFrames),
        framePattern,
      ])

      const files = (await readdir(dir)).filter((f) => /^frame_\d+\.png$/.test(f)).sort()
      if (files.length === 0) throw new Error('没抽到帧，视频可能没有画面')

      const frames = []
      for (let i = 0; i < files.length; i += 1) {
        const data = await readFile(join(dir, files[i]))
        const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: files[i] })
        frames.push({
          index: i,
          time: i * every,
          attachmentId: ref.attachmentId,
          mediaType: ref.mediaType,
          width: ref.width,
          height: ref.height,
          bytes: ref.bytes,
        })
      }

      // 视频本体抽完帧就删；用户自己的本地文件不动。
      if (isUrl && videoPath.startsWith(cacheDir)) await unlink(videoPath).catch(() => {})
      for (const f of files) await unlink(join(dir, f)).catch(() => {})

      console.log(`[qq-video] 抽帧完成 ${source} -> ${frames.length} 帧`)
      return {
        source,
        frames,
        note: `已抽 ${frames.length} 帧（每 ${every} 秒一帧，按时间顺序排在下方），请逐帧看画面再回答。`,
      }
    },
  })
  console.log('[qq-video] watch_video 已注册')
}
