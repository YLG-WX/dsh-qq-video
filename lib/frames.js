/**
 * 抽帧 + 拼图。
 *
 * 模型一轮能吃的图有限（宿主默认按 4~20 张上限，各家不同），
 * 所以把画面拼成 3×3 九宫格：一张图 9 个画面，9 张拼图就是 81 个画面。
 * 张数按视频长度走，短视频不浪费额度，长视频多看几眼。
 */
import { mkdir, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { run } from './probe.js'

/**
 * 抽帧并（可选）拼图。
 *
 * @param {string} file    本地视频路径
 * @param {string} dir     工作目录（帧图、拼图都放这里）
 * @param {object} opts    { ffmpeg, duration, cells, maxSheets, spanSec, logger }
 * @returns {Promise<{files:string[], meta:object}>}
 */
export async function extractFrames(file, dir, opts) {
  const ffmpeg = opts.ffmpeg
  const logger = opts.logger
  const duration = Number(opts.duration) || 0
  const cells = clamp(Math.round(Number(opts.cells)) || 9, 1, 16)
  const maxSheets = clamp(Math.round(Number(opts.maxSheets)) || 9, 1, 9)
  const spanSec = clamp(Math.round(Number(opts.spanSec)) || 120, 10, 3600)

  const sheets = clamp(Math.ceil((duration || 30) / spanSec), 1, maxSheets)
  const count = cells * sheets
  // floor 而不是 ceil：ceil 时 20 秒要 18 帧会得到 2 秒一格、只抽出 10 帧，
  // 第二张拼图就只剩一两格。floor 保证帧数够，多出来的用 -frames:v 截掉。
  const every = Math.max(1, Math.floor((duration || 30) / count))

  const stamp = `v${Date.now()}`
  const pattern = join(dir, `${stamp}_f%03d.png`)
  await mkdir(dir, { recursive: true })

  if (duration > 60) {
    // 长视频不能走 fps 滤镜：它要把整段从头解码到尾，几十分钟的片子直接超时。
    // 逐帧 seek（-ss 在 -i 前面 = 关键帧跳转），只解需要的那些点。
    const made = []
    for (let i = 0; i < count; i += 1) {
      const t = Math.min(Math.max(0, duration - 0.2), i * every + every / 2)
      const out = join(dir, `${stamp}_f${String(i + 1).padStart(3, '0')}.png`)
      try {
        await run(ffmpeg, [
          '-y', '-loglevel', 'error', '-ss', t.toFixed(2), '-i', file,
          '-frames:v', '1', '-vf', 'scale=480:-2', out,
        ], 30000)
      } catch {
        continue
      }
      const ok = await stat(out).then((s) => s.size > 0).catch(() => false)
      if (ok) made.push(out)
    }
    // seek 失败会留空号，tile 按顺序读会断，先重编号成连续的
    for (let i = 0; i < made.length; i += 1) {
      const target = join(dir, `${stamp}_f${String(i + 1).padStart(3, '0')}.png`)
      if (made[i] !== target) {
        const { rename } = await import('node:fs/promises')
        await rename(made[i], target).catch(() => {})
      }
    }
  } else {
    await run(ffmpeg, [
      '-y', '-loglevel', 'error', '-i', file,
      '-vf', `fps=1/${every},scale=480:-2`,
      '-frames:v', String(count),
      pattern,
    ], 120000)
  }

  const frames = (await readdir(dir))
    .filter((f) => f.startsWith(`${stamp}_f`) && f.endsWith('.png'))
    .sort()
    .map((f) => join(dir, f))

  if (frames.length === 0) return { files: [], meta: { frames: 0, every, sheets: 0 } }

  const cols = Math.ceil(Math.sqrt(cells))
  const rows = Math.ceil(cells / cols)
  // 只拼装得满的：凑不满一格的那组拼出来是半张黑图
  const fullSheets = Math.min(sheets, Math.floor(frames.length / cells))
  if (fullSheets < 1) {
    logger?.warn?.(`只抽到 ${frames.length} 帧，不够拼一张 ${cells} 格，按帧返回`)
    return { files: frames, meta: { frames: frames.length, every, sheets: 0, cells, cols, rows } }
  }

  const out = []
  for (let s = 0; s < fullSheets; s += 1) {
    const startAt = s * cells + 1
    const sheet = join(dir, `${stamp}_sheet${s + 1}.png`)
    try {
      await run(ffmpeg, [
        '-y', '-loglevel', 'error',
        '-start_number', String(startAt), '-i', pattern,
        '-vf', `tile=${cols}x${rows}:padding=3:color=black`,
        '-frames:v', '1', sheet,
      ], 60000)
    } catch (err) {
      logger?.warn?.(`拼第 ${s + 1} 张失败：${err?.message ?? err}`)
      break
    }
    const ok = await stat(sheet).then((st) => st.size > 0).catch(() => false)
    if (!ok) break
    out.push(sheet)
  }

  if (out.length === 0) {
    return { files: frames, meta: { frames: frames.length, every, sheets: 0, cells, cols, rows } }
  }
  // 逐帧原图拼完就没用了
  for (const f of frames) await unlink(f).catch(() => {})
  return {
    files: out,
    meta: { frames: frames.length, every, sheets: out.length, cells, cols, rows },
  }
}

/** 截一条原始字幕带（不缩放，原分辨率宽度），给"字幕条拼图"用。 */
export async function captureBand(file, seconds, outPath, opts) {
  const t = Math.max(0, Number(seconds) || 0)
  const ratio = Number(opts.ratio) || 0.22
  await run(opts.ffmpeg, [
    '-y', '-loglevel', 'error', '-ss', t.toFixed(2), '-i', file,
    '-frames:v', '1',
    '-vf', `crop=iw:ih*${ratio}:0:ih*${1 - ratio}`,
    outPath,
  ], 60000)
  return outPath
}

/** 截一帧原始画面（核对字幕/看细节用）。mode=subtitle 只裁底部字幕带。 */
export async function captureFrame(file, seconds, outPath, opts) {
  const { probeSize } = await import('./probe.js')
  const ffmpeg = opts.ffmpeg
  const ffprobe = opts.ffprobe
  const t = Math.max(0, Number(seconds) || 0)
  const { width, height } = await probeSize(ffprobe, file)
  const args = ['-y', '-loglevel', 'error', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1']
  const mode = opts.mode === 'full' ? 'full' : 'subtitle'
  if (mode === 'subtitle' && width > 0 && height > 0) {
    const bandH = Math.max(24, Math.round((height * 0.32) / 2) * 2)
    const top = Math.max(0, height - bandH)
    args.push('-vf', `crop=${width}:${bandH}:0:${top},scale=1280:-2`)
  } else if (width > 1280) {
    args.push('-vf', 'scale=1280:-2')
  }
  args.push(outPath)
  await run(ffmpeg, args, 60000)
  return outPath
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v))
}
