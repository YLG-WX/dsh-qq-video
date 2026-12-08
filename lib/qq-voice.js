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

/** SenseVoice 的情绪标签 → 中文括注。中性/未知一律不加，别让每句都顶着标记。 */
const EMOTION_WORDS = {
  HAPPY: '开心',
  SAD: '难过',
  ANGRY: '生气',
  DISGUSTED: '嫌弃',
  FEARFUL: '害怕',
  SURPRISED: '惊讶',
}

/** 非语音事件（笑声、哭声…）→ 中文括注；Speech 是人声正常说话，不加。 */
const EVENT_WORDS = {
  Laughter: '笑声',
  Cry: '哭',
  Applause: '掌声',
  BGM: '背景音乐',
  Sing: '唱',
  Cough: '咳',
  Sneeze: '喷嚏',
  Breath: '喘气',
}

/**
 * 把带标签的分句拼成文本。
 *
 * ⚠️ **默认不用**（`transcribeWav({ tags: true })` 才开）。2026-12-08 主人定的：
 * 情绪标签诱导性太强——模型看到「（生气）」会先入为主，而 SenseVoice-small 的 SER
 * 本来就是猜的，标错就是误会。默认只给纯文本。
 *
 * 「逐句标签」的来路：SenseVoice 每次解码给一组元数据标签（语言/情绪/事件），
 * 不是逐词输出。所以上游脚本按静音切句、一句一解码，标签才落到每个句子上。
 *
 * @param {Array<{text:string, emotion?:string, event?:string}>} segments
 * @returns {string}
 */
export function formatVoiceSegments(segments = []) {
  const parts = []
  for (const seg of segments) {
    const body = String(seg?.text ?? '').trim()
    if (!body) continue
    const marks = []
    const emotion = EMOTION_WORDS[String(seg?.emotion ?? '').toUpperCase()]
    if (emotion) marks.push(emotion)
    const event = EVENT_WORDS[String(seg?.event ?? '')]
    if (event) marks.push(event)
    parts.push(marks.length ? `（${marks.join('·')}）${body}` : body)
  }
  return parts.join('').trim()
}

/**
 * 把一段 wav 转成文字。
 * @returns {Promise<{text:string, lines:number, segments:Array}>}
 */
export async function transcribeWav({ wavPath, modelDir, python = 'python', chunkSec = 20, tags = false, logger }) {
  const dir = String(modelDir ?? '').trim()
  if (!dir) throw new Error('没配 SenseVoice 模型目录（senseVoiceDir），转不了')
  const out = await run(python, [ASR_SCRIPT, wavPath, dir, String(chunkSec)], 600000)
  const data = parseJson(out)
  if (!data?.ok) throw new Error(data?.error || '转写失败')
  const segments = (data.segments ?? []).filter((s) => String(s?.text ?? '').trim())
  const text = tags
    ? formatVoiceSegments(segments)
    : segments.map((s) => String(s.text).trim()).join('').trim()
  if (tags) {
    const marked = segments.filter((s) => EMOTION_WORDS[s.emotion] || EVENT_WORDS[s.event]).length
    logger?.info?.(`语音转写 ${segments.length} 段，共 ${text.length} 字（${marked} 段带标注，谨慎看待）`)
  } else {
    logger?.info?.(`语音转写 ${segments.length} 段，共 ${text.length} 字`)
  }
  return { text, lines: segments.length, segments }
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
