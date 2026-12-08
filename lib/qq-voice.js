/**
 * QQ 语音条 → 文字。
 *
 * 为什么单独做：dsh-qq 自带的语音转写要 vosk，而 vosk 在这台 Android/Termux 上没装成
 * （`ModuleNotFoundError: No module named 'vosk'`）。视频那边早就用上了 sherpa-onnx + SenseVoice，
 * 语音条却只能回一句「听不了声」。这个文件把同一条 ASR 路给语音用。
 *
 * 分工和视频一样：插件只负责**把声音变成字**，听不听得懂、怎么回，还是模型的事。
 */
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { run, parseJson } from './probe.js'

const ASR_SCRIPT = fileURLToPath(new URL('../tools/asr_sensevoice.py', import.meta.url))

/**
 * 拿语音文件的字节。
 *
 * NapCat 的 `get_record` 三种给法都见过：落成本机路径（file/path）、给 base64、
 * 或者给一个下载地址。返回本地 wav 路径。
 */
async function fetchRecord({ client, file, dir, logger }) {
  const res = await client.call('get_record', { file, out_format: 'wav' }, 30000)
  const target = join(dir, `voice-${randomUUID()}.wav`)

  const hostPath = res?.file || res?.path || ''
  if (typeof hostPath === 'string' && hostPath) {
    const looksLocal = hostPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(hostPath)
    if (looksLocal) {
      // 容器内路径与 Termux 侧不一定同源：能直接读到就用，读不到就报清楚
      const ok = await stat(hostPath).then((s) => s.size > 0).catch(() => false)
      if (ok) return hostPath
      throw new Error(`get_record 给了本机路径但读不到：${hostPath}`)
    }
  }
  if (res?.base64) {
    const buf = Buffer.from(String(res.base64), 'base64')
    if (buf.length < 400) throw new Error('get_record 返回的音频太小，可能转码失败')
    await writeFile(target, buf)
    logger?.info?.(`语音拿到 ${(buf.length / 1024).toFixed(0)}KB`)
    return target
  }
  if (res?.url) {
    const r = await fetch(String(res.url), { signal: AbortSignal.timeout(60000) })
    if (!r.ok) throw new Error(`语音下载失败 HTTP ${r.status}`)
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length < 400) throw new Error('下载到的音频太小')
    await writeFile(target, buf)
    logger?.info?.(`语音下载 ${(buf.length / 1024).toFixed(0)}KB`)
    return target
  }
  throw new Error('get_record 没给路径、base64 或地址')
}

/**
 * 把一段 wav 转成文字。
 * @returns {Promise<{text:string, lines:number}>}
 */
export async function transcribeWav({ wavPath, modelDir, python = 'python', chunkSec = 20, logger }) {
  const dir = String(modelDir ?? '').trim()
  if (!dir) throw new Error('没配 SenseVoice 模型目录（senseVoiceDir），转不了')
  const out = await run(python, [ASR_SCRIPT, wavPath, dir, String(chunkSec)], 600000)
  const data = parseJson(out)
  if (!data?.ok) throw new Error(data?.error || '转写失败')
  const segments = (data.segments ?? []).filter((s) => String(s?.text ?? '').trim())
  // 语音条一般几秒到几十秒，带时间戳反而碍事，直接连成一句话
  const text = segments.map((s) => String(s.text).trim()).join('').trim()
  logger?.info?.(`语音转写 ${segments.length} 段，共 ${text.length} 字`)
  return { text, lines: segments.length }
}

/**
 * 主入口：QQ 语音段 → 文字。
 * @returns {Promise<{text:string, lines:number}>}
 */
export async function attachQqVoice({ record, client, dir, cfg = {}, logger = {} }) {
  const cacheDir = String(dir || '').trim()
  if (!cacheDir) throw new Error('没有可用的缓存目录')
  await mkdir(cacheDir, { recursive: true })

  const file = record?.file || record?.path || ''
  if (!file) throw new Error('语音段里没有文件标识')

  const modelDir = cfg.modelDir || cfg.senseVoiceDir || ''
  let wavPath = ''
  try {
    wavPath = await fetchRecord({ client, file, dir: cacheDir, logger })
    return await transcribeWav({
      wavPath,
      modelDir,
      python: cfg.python || 'python',
      chunkSec: Number(cfg.chunkSec) || 20,
      logger,
    })
  } finally {
    // 只有我们自己落盘的临时文件才删；宿主给的原路径不动
    if (wavPath && wavPath.includes(cacheDir)) await unlink(wavPath).catch(() => {})
  }
}
