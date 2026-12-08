/**
 * 视频里的声音：说话内容 → 文字，背景声响 → 数字。
 *
 * 模型没有耳朵，音频必须先变成字或数才进得了对话：
 *   - 说话内容：sherpa-onnx + SenseVoice（离线，可选，没装就跳过）
 *   - 背景声响：tools/music_features.py 用 numpy 量 BPM / 响度 / 频段占比（只要 python）
 */
import { mkdir, unlink, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run, parseJson } from './probe.js'

const ASR_SCRIPT = fileURLToPath(new URL('../tools/asr_sensevoice.py', import.meta.url))
const MUSIC_SCRIPT = fileURLToPath(new URL('../tools/music_features.py', import.meta.url))

export function fmtClock(sec) {
  const s = Math.max(0, Math.round(sec))
  const m = Math.floor(s / 60)
  return `${m}:${String(s % 60).padStart(2, '0')}`
}

/** 抽 16k 单声道 wav（ASR 和音乐分析都用它）。 */
export async function extractWav(file, outPath, opts) {
  await run(opts.ffmpeg, [
    '-y', '-loglevel', 'error', '-i', file,
    '-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', outPath,
  ], 300000)
  return outPath
}

export function formatTranscript(segments, limit = 120) {
  const list = (segments ?? []).filter((s) => String(s?.text ?? '').trim())
  if (list.length === 0) return ''
  const picked = list.slice(0, limit)
  const body = picked.map((s) => `${fmtClock(s.start)} ${String(s.text).trim()}`).join('\n')
  const more = list.length > picked.length ? `\n（还有 ${list.length - picked.length} 段没列）` : ''
  return body + more
}

/** 把量出来的数字翻译成人话；节拍没把握就不报 BPM。 */
export function describeMusic(f) {
  if (!f) return ''
  const bits = []
  if (f.bpm > 0 && f.bpm_confidence >= 0.3) bits.push(`节拍约 ${Math.round(f.bpm)} BPM（把握度 ${f.bpm_confidence}）`)
  else bits.push('听不出稳定节拍')
  bits.push(`平均响度 ${f.rms_db} dBFS、峰值 ${f.peak_db} dBFS、动态 ${f.dynamic_db} dB`)
  const bands = [
    ['低频', f.band_low],
    ['中频', f.band_mid],
    ['高频', f.band_high],
  ].sort((a, b) => b[1] - a[1])
  bits.push(
    `能量主要在${bands[0][0]}（${(bands[0][1] * 100).toFixed(0)}%），` +
      `${bands[1][0]} ${(bands[1][1] * 100).toFixed(0)}%、${bands[2][0]} ${(bands[2][1] * 100).toFixed(0)}%`,
  )
  bits.push(`人声频段占 ${(f.band_voice * 100).toFixed(0)}%`)
  if (f.centroid_hz) {
    const feel = f.centroid_hz > 2000 ? '偏亮' : f.centroid_hz > 1200 ? '中等' : '偏暗'
    bits.push(`频谱质心 ${f.centroid_hz} Hz（${feel}）`)
  }
  if (f.silent_ratio > 0.2) bits.push(`约 ${(f.silent_ratio * 100).toFixed(0)}% 时间接近静音`)
  return bits.join('；')
}

/**
 * 声音总入口。
 * @param {string} file 本地视频
 * @param {string} dir  工作目录
 * @param {object} opts { ffmpeg, python, modelDir, maxSec, chunkSec, duration, logger }
 */
export async function analyzeAudio(file, dir, opts = {}) {
  const logger = opts.logger
  const empty = { transcript: '', transcriptLines: 0, music: '' }
  const duration = Number(opts.duration) || 0
  const maxSec = Number(opts.maxSec) || 0
  const tooLong = maxSec > 0 && duration > maxSec
  if (tooLong) logger?.info?.(`视频 ${Math.round(duration)}s 超过转写上限 ${maxSec}s，只做声音特征`)
  if (!opts.python) return empty
  // 没有音轨的视频（录屏、静音素材）先问一句，别让 ffmpeg 拉个空 wav 再报一堆错
  try {
    const { hasAudioTrack } = await import('./probe.js')
    if (!(await hasAudioTrack(opts.ffprobe || 'ffprobe', file))) {
      logger?.info?.('这条视频没有音轨，跳过声音处理')
      return empty
    }
  } catch {
    /* 探不到就照常试，反正下面还有 try */
  }

  await mkdir(dir, { recursive: true }).catch(() => {})
  const wav = join(dir, `audio-${Date.now()}.wav`)
  const t0 = Date.now()
  try {
    await extractWav(file, wav, opts)
    const bytes = await stat(wav).then((s) => s.size).catch(() => 0)
    if (bytes < 2000) return empty

    let music = ''
    try {
      const out = await run(opts.python, [MUSIC_SCRIPT, wav], 120000)
      const data = parseJson(out)
      if (data?.ok) {
        music = describeMusic(data)
        if (music) logger?.info?.(`声音特征：${music}`)
      }
    } catch (err) {
      logger?.warn?.(`声音特征算失败：${err?.message ?? err}`)
    }

    let transcript = ''
    let lines = 0
    const modelDir = String(opts.modelDir ?? '').trim()
    if (opts.asr !== false && modelDir && !tooLong) {
      try {
        const out = await run(opts.python, [ASR_SCRIPT, wav, modelDir, String(opts.chunkSec || 20)], 900000)
        const data = parseJson(out)
        if (!data?.ok) throw new Error(data?.error || '识别失败')
        transcript = formatTranscript(data.segments)
        lines = (data.segments ?? []).length
        logger?.info?.(`语音转写 ${lines} 段，共 ${String(data.text ?? '').length} 字`)
      } catch (err) {
        logger?.warn?.(`语音转写失败：${err?.message ?? err}`)
      }
    }
    logger?.info?.(`音频处理耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    return { transcript, transcriptLines: lines, music }
  } catch (err) {
    logger?.warn?.(`音频处理失败：${err?.message ?? err}`)
    return empty
  } finally {
    await unlink(wav).catch(() => {})
  }
}
