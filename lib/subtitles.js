/**
 * 把视频里的字幕抠成文字。
 *
 * 两条路：
 *   1. 视频自带字幕流 → ffmpeg 直接抽 SRT，100% 准，几乎不花时间；
 *   2. 硬字幕（压进画面的）→ 裁底部字幕带 + 按帧率扫 + 画面变了才 OCR。
 *
 * OCR 依赖 tesseract（可选）。没装就只走第一条路，不影响抽帧。
 * 已知短板：tesseract 对生僻字会错（实测「有点咸」→「有损威」），
 * 所以调用方应该把「可以用 video_frame 回头看原始画面」这句话一并交给模型。
 */
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { run, parseJson } from './probe.js'

const BAND_RATIO = 0.32
const OCR_WIDTH = 960
const MIN_BRIGHT_PIXELS = 30
const CHANGE_THRESHOLD = 2.5

function srtTime(text) {
  const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(String(text ?? ''))
  if (!m) return 0
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000
}

export function parseSrt(text) {
  const lines = []
  for (const block of String(text ?? '').split(/\r?\n\r?\n/)) {
    const rows = block.split(/\r?\n/).filter(Boolean)
    if (rows.length < 2) continue
    const timeRow = rows.find((r) => r.includes('-->'))
    if (!timeRow) continue
    const [from, to] = timeRow.split('-->')
    const body = rows.slice(rows.indexOf(timeRow) + 1).join(' ')
    // 剥掉 <i>/<font> 之类的行内标签，顺手把标签留下的多余空白压成一个空格
    const clean = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    if (!clean) continue
    lines.push({ start: srtTime(from), end: srtTime(to), text: clean })
  }
  return lines
}

/** 中文里 OCR 出来的空格全是噪声。 */
function normalizeOcr(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/(?<=[\u4e00-\u9fff，。！？、；：""''（）])\s+|\s+(?=[\u4e00-\u9fff，。！？、；：""''（）])/g, '')
    .trim()
}

function looksLikeSubtitle(text) {
  const t = text.trim()
  if (t.length < 1 || t.length > 120) return false
  const meaningful = (t.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length
  return meaningful >= Math.max(1, Math.ceil(t.length * 0.4))
}

export function fmtClock(sec) {
  const s = Math.max(0, Math.round(sec))
  const m = Math.floor(s / 60)
  return `${m}:${String(s % 60).padStart(2, '0')}`
}

export function formatLines(lines, { limit = 200 } = {}) {
  const picked = (lines ?? []).slice(0, limit)
  if (picked.length === 0) return ''
  const body = picked.map((l) => `${fmtClock(l.start)} ${l.text}`).join('\n')
  const more = lines.length > picked.length ? `\n（还有 ${lines.length - picked.length} 条没列，只取前 ${limit} 条）` : ''
  return body + more
}

async function embeddedLines(file, dir, ffmpeg, streamIndex = 0) {
  const srt = join(dir, `embed-sub-${Date.now()}.srt`)
  await run(ffmpeg, ['-y', '-loglevel', 'error', '-i', file, '-map', `0:s:${streamIndex}`, '-f', 'srt', srt], 120000)
  const text = await readFile(srt, 'utf8').catch(() => '')
  await unlink(srt).catch(() => {})
  return parseSrt(text)
}

/**
 * 硬字幕 OCR。
 * @param {string} file   本地视频
 * @param {string} dir    工作目录
 * @param {object} opts   { ffmpeg, ffprobe, tesseract, lang, fps, maxOcr, duration, size, logger }
 */
export async function ocrLines(file, dir, opts) {
  const logger = opts.logger
  const ffmpeg = opts.ffmpeg
  const tesseract = opts.tesseract
  const fps = Math.min(4, Math.max(0.5, Number(opts.fps) || 2))
  const maxOcr = Math.max(1, Math.min(2000, Number(opts.maxOcr) || 400))
  const lang = String(opts.lang ?? '').trim() || 'chi_sim'
  const width = Number(opts.size?.width) || 0
  const height = Number(opts.size?.height) || 0
  if (!width || !height) return { lines: [], calls: 0 }

  const bandH = Math.max(24, Math.round((height * BAND_RATIO) / 2) * 2)
  const top = Math.max(0, height - bandH)
  const outH = Math.max(8, Math.round((bandH * OCR_WIDTH) / width / 2) * 2)
  const frameSize = OCR_WIDTH * outH
  const cols = 96
  const rows = 8
  const cellW = Math.max(1, Math.floor(OCR_WIDTH / cols))
  const cellH = Math.max(1, Math.floor(outH / rows))

  await mkdir(dir, { recursive: true })

  return new Promise((resolve) => {
    const ff = spawn(ffmpeg, [
      '-loglevel', 'error', '-i', file,
      '-vf', `fps=${fps},crop=${width}:${bandH}:0:${top},scale=${OCR_WIDTH}:${outH},format=gray`,
      '-f', 'rawvideo', '-',
    ], { windowsHide: true })

    let pending = Buffer.alloc(0)
    let frameIndex = 0
    let prevSig = null
    let lastText = ''
    let ocrCalls = 0
    let busy = false
    let finishing = false
    const collect = []

    const signature = (data) => {
      const sig = new Float32Array(cols * rows)
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          let sum = 0
          let n = 0
          for (let y = r * cellH; y < Math.min(outH, (r + 1) * cellH); y += 2) {
            const base = y * OCR_WIDTH + c * cellW
            for (let x = 0; x < cellW; x += 2) {
              sum += data[base + x]
              n += 1
            }
          }
          sig[r * cols + c] = n ? sum / n : 0
        }
      }
      return sig
    }

    const brightCount = (data) => {
      let count = 0
      for (let i = 0; i < data.length; i += 1) if (data[i] >= 200) count += 1
      return count
    }

    const ocrOne = async (data) => {
      const pgm = join(dir, `ocr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pgm`)
      const header = Buffer.from(`P5\n${OCR_WIDTH} ${outH}\n255\n`, 'ascii')
      await writeFile(pgm, Buffer.concat([header, data]))
      try {
        const out = await run(tesseract, [pgm, 'stdout', '-l', lang, '--psm', '6'], 30000)
        return normalizeOcr(out)
      } catch {
        return ''
      } finally {
        await unlink(pgm).catch(() => {})
      }
    }

    const handleFrame = async (data) => {
      const t = frameIndex / fps
      frameIndex += 1
      const sig = signature(data)
      let changed = true
      if (prevSig) {
        let diff = 0
        for (let i = 0; i < sig.length; i += 1) diff += Math.abs(sig[i] - prevSig[i])
        changed = diff / sig.length > CHANGE_THRESHOLD
      }
      prevSig = sig
      if (!changed) return
      if (brightCount(data) < MIN_BRIGHT_PIXELS) {
        lastText = ''
        return
      }
      if (ocrCalls >= maxOcr) return
      ocrCalls += 1
      const text = await ocrOne(data)
      if (!looksLikeSubtitle(text)) {
        lastText = ''
        return
      }
      if (text === lastText) return
      lastText = text
      collect.push({ start: t, text })
    }

    const drain = async () => {
      if (busy) return
      busy = true
      try {
        while (pending.length >= frameSize) {
          const frame = pending.subarray(0, frameSize)
          pending = pending.subarray(frameSize)
          await handleFrame(frame)
        }
      } finally {
        busy = false
      }
      if (finishing && pending.length === 0) done()
    }

    let resolved = false
    const done = () => {
      if (resolved) return
      resolved = true
      try {
        ff.kill()
      } catch {
        /* ignore */
      }
      const step = 1 / fps
      const lines = collect.map((item, i) => ({
        start: item.start,
        end: i + 1 < collect.length ? collect[i + 1].start : item.start + step * 2,
        text: item.text,
      }))
      resolve({ lines, calls: ocrCalls })
    }

    ff.stderr?.on('data', () => {})
    ff.on('error', () => done())
    ff.stdout.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk])
      drain().catch(() => done())
    })
    ff.on('close', () => {
      finishing = true
      if (!busy) drain().catch(() => done())
    })
  })
}

/**
 * 对外入口：先找字幕轨，没有就 OCR。
 * @returns {Promise<{source:'embedded'|'ocr'|'none'|'skipped', lines:Array, text:string}>}
 */
export async function extractSubtitles(file, dir, opts = {}) {
  const logger = opts.logger
  const ffmpeg = opts.ffmpeg
  const ffprobe = opts.ffprobe
  const duration = Number(opts.duration) || 0
  const maxSec = Number(opts.maxSec) || 0
  const empty = { source: 'none', lines: [], text: '' }

  // 1) 字幕轨
  try {
    const streams = await run(ffprobe, [
      '-v', 'error', '-select_streams', 's',
      '-show_entries', 'stream=index,codec_name', '-of', 'json', file,
    ], 30000).then((out) => parseJson(out)?.streams ?? [])
      .catch(() => [])
    if (streams.length > 0) {
      const lines = await embeddedLines(file, dir, ffmpeg, 0)
      if (lines.length > 0) {
        logger?.info?.(`字幕轨直接抽出 ${lines.length} 条`)
        return { source: 'embedded', lines, text: formatLines(lines) }
      }
    }
  } catch (err) {
    logger?.warn?.(`抽字幕轨失败（继续 OCR）：${err?.message ?? err}`)
  }

  // 2) 硬字幕 OCR
  if (!opts.tesseract) return empty
  if (maxSec > 0 && duration > maxSec) {
    logger?.info?.(`视频 ${Math.round(duration)}s 超过字幕扫描上限 ${maxSec}s，跳过 OCR`)
    return { source: 'skipped', lines: [], text: '' }
  }
  try {
    const t0 = Date.now()
    const size = opts.size ?? {}
    const { lines, calls } = await ocrLines(file, dir, { ...opts, size })
    const cost = ((Date.now() - t0) / 1000).toFixed(1)
    logger?.info?.(`字幕 OCR：${calls} 次识别 → ${lines.length} 条，耗时 ${cost}s`)
    return { source: lines.length ? 'ocr' : 'none', lines, text: formatLines(lines) }
  } catch (err) {
    logger?.warn?.(`字幕 OCR 失败：${err?.message ?? err}`)
    return empty
  }
}

/**
 * 不 OCR，只挑时间点：每隔一段取一条字幕带。
 *
 * 为什么不做"画面变化才取"：动画一个镜头一个背景，逐帧比像素会把每个镜头判成换台词，
 * 拼出来全是重复；而字幕本身是白字，靠视觉模型读比任何机审都准。
 * 固定间隔虽然可能重复同一条台词，但**不会漏**，而且代价可预期。
 *
 * @param {number} duration 视频时长（秒）
 * @param {number} max      最多取几条（后面按 maxSheets 限制张数）
 * @param {number} minGap   最小间隔（秒）
 * @returns {number[]} 时间点
 */
export function sampleBandTimes(duration, max = 32, minGap = 2) {
  const total = Math.max(0, Number(duration) || 0)
  const cap = Math.max(1, Math.min(64, Math.round(Number(max)) || 32))
  if (total <= 0) return []
  const gap = Math.max(Number(minGap) || 2, total / cap)
  const times = []
  for (let t = gap / 2; t < total; t += gap) {
    times.push(Number(t.toFixed(2)))
    if (times.length >= cap) break
  }
  return times
}

/**
 * 先判断「这条视频到底有没有白字字幕」，没有就别浪费图片位。
 *
 * 实测依据：有硬字幕的视频，底部中间那一窄条里近白像素（>=235）峰值占比 9%~33%；
 * 没字幕的（楼、天、路面）只有 2% 左右。拿 4% 当门槛，两边都留足余量。
 *
 * @returns {Promise<{ratio:number, likely:boolean}>}
 */
export async function detectSubtitlePresence(file, opts = {}) {
  const ffmpeg = opts.ffmpeg
  if (!ffmpeg) return { ratio: 0, likely: false }
  // 实测：有白字字幕的视频近白峰值 4%~33%，没字幕的接近 0%，所以 1% 就是很稳的门槛
  const threshold = Number(opts.threshold) || 0.01
  const limit = Math.max(1, Math.min(120, Number(opts.frames) || 30))
  // 尺寸已知就直接算，别再从字节数猜
  const width = Number(opts.size?.width) || 0
  const height = Number(opts.size?.height) || 0
  const bandH = width && height ? Math.max(8, Math.round((height * 0.16) / 2) * 2) : 0
  const knownFrame = bandH ? 320 * Math.max(8, Math.round((bandH * 320) / width / 2) * 2) : 0
  return new Promise((resolve) => {
    const ff = spawn(ffmpeg, [
      '-loglevel', 'error', '-i', file, '-t', String(Math.min(600, Number(opts.maxSec) || 120)),
      '-vf', 'fps=1,crop=iw*0.6:ih*0.16:iw*0.2:ih*0.82,scale=320:-2,format=gray',
      '-f', 'rawvideo', '-',
    ], { windowsHide: true })
    let pending = Buffer.alloc(0)
    let frameSize = knownFrame
    let best = 0
    let seen = 0
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      try {
        ff.kill()
      } catch {
        /* ignore */
      }
      resolve({ ratio: Number(best.toFixed(4)), likely: best >= threshold })
    }
    const drain = () => {
      if (!frameSize) return
      while (pending.length >= frameSize) {
        const frame = pending.subarray(0, frameSize)
        pending = pending.subarray(frameSize)
        let white = 0
        for (let i = 0; i < frame.length; i += 1) if (frame[i] >= 235) white += 1
        const r = white / frame.length
        if (r > best) best = r
        seen += 1
        if (seen >= limit || best >= threshold) {
          finish()
          return
        }
      }
    }
    ff.stderr?.on('data', () => {})
    ff.on('error', finish)
    ff.on('close', finish)
    ff.stdout.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk])
      if (!frameSize) {
        // 没给尺寸时退化成按字节数猜：取能整除的常见高度
        const estimate = pending.length
        for (const h of [64, 80, 96, 112, 128, 144, 160, 192, 224]) {
          if (estimate >= 320 * h && estimate % (320 * h) === 0) {
            frameSize = 320 * h
            break
          }
        }
        if (!frameSize && estimate > 320 * 400) finish()
      }
      drain()
    })
  })
}
