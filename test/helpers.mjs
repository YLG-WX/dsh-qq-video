/**
 * 测试用的素材生成与工具探测。
 * 全部用 ffmpeg 现场造测试视频，不依赖任何仓库外的大文件。
 */
import { execFile } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
export const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe'

export function run(cmd, args, timeout = 180000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(String(stderr || err.message).trim().slice(0, 300)))
        return
      }
      resolve(String(stdout))
    })
  })
}

async function hasCmd(cmd, versionFlag = '-version') {
  try {
    await run(cmd, [versionFlag], 20000)
    return true
  } catch {
    return false
  }
}

/** 测试环境有没有 ffmpeg/ffprobe；没有就整组跳过，而不是报失败。 */
export const haveFFmpeg = (await hasCmd(FFMPEG)) && (await hasCmd(FFPROBE))

export async function workdir() {
  return mkdtemp(join(tmpdir(), 'dsh-video-test-'))
}

/**
 * 造一个测试视频。
 * @param {object} o { duration, size, fps, audio, name }
 */
export async function makeVideo(dir, o = {}) {
  const duration = o.duration ?? 12
  const size = o.size ?? '640x360'
  const fps = o.fps ?? 10
  const name = o.name ?? `v${duration}.mp4`
  const out = join(dir, name)
  const args = [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${duration}:size=${size}:rate=${fps}`,
  ]
  if (o.audio) {
    args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`)
    args.push('-c:a', 'aac', '-shortest')
  }
  args.push('-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '35', out)
  await run(FFMPEG, args)
  return out
}

/** 造假的环境变量：日志收集器。 */
export function collector() {
  const lines = []
  return {
    lines,
    logger: { info: (m) => lines.push(String(m)), warn: (m) => lines.push(String(m)) },
  }
}
