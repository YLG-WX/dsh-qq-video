/**
 * 调外部命令的最小封装 + 视频探测。
 *
 * 所有外部工具路径都由调用方传进来（ffmpeg / ffprobe），
 * 默认从 PATH 找，不写死任何机器上的绝对路径——这个包是要发出去的。
 */
import { execFile } from 'node:child_process'

export function run(cmd, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message || '').trim().slice(0, 400)
        reject(new Error(`${cmd} 失败: ${detail}`))
        return
      }
      resolve(String(stdout))
    })
  })
}

/** 命令在不在（用来判断某个可选引擎装没装）。 */
export async function hasCommand(cmd) {
  if (!cmd) return false
  try {
    await run(cmd, ['--version'], 15000)
    return true
  } catch (err) {
    // 有的工具不认 --version（退出码非 0 但确实存在），再看一眼 errno
    const msg = String(err?.message ?? '')
    return !/ENOENT|not found|cannot find/i.test(msg)
  }
}

export async function probeDuration(ffprobe, file) {
  try {
    const out = await run(ffprobe, [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', file,
    ], 30000)
    const v = Number(String(out).trim())
    return Number.isFinite(v) ? v : 0
  } catch {
    return 0
  }
}

export async function probeSize(ffprobe, file) {
  try {
    const out = await run(ffprobe, [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'json', file,
    ], 30000)
    const s = JSON.parse(out).streams?.[0] ?? {}
    return { width: Number(s.width) || 0, height: Number(s.height) || 0 }
  } catch {
    return { width: 0, height: 0 }
  }
}

export async function hasAudioTrack(ffprobe, file) {
  try {
    const out = await run(ffprobe, [
      '-v', 'error', '-select_streams', 'a',
      '-show_entries', 'stream=index', '-of', 'json', file,
    ], 30000)
    return (JSON.parse(out).streams ?? []).length > 0
  } catch {
    return false
  }
}

export async function probeSubtitleStreams(ffprobe, file) {
  try {
    const out = await run(ffprobe, [
      '-v', 'error', '-select_streams', 's',
      '-show_entries', 'stream=index,codec_name', '-of', 'json', file,
    ], 30000)
    return JSON.parse(out).streams ?? []
  } catch {
    return []
  }
}

/** 从命令输出里捞 JSON（有的工具会先打日志再吐 JSON）。 */
export function parseJson(text) {
  const raw = String(text ?? '').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
}
