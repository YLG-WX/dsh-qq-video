/**
 * QQ 视频入站：把一条 QQ 视频消息变成「模型能读的东西」。
 *
 * 为什么放在这个仓库、而不是写进 dsh-qq 的 node_modules：
 * 那层补丁被 `dsh plugin add` 触发的 pnpm 重装覆盖过一次（2026-12-08），
 * 视频、字幕条、转写一夜之间全没了，日志里却只有一句「拿不到文件」。
 * 现在重活留在插件本体，dsh-qq 那边只留几行接线，丢了也能一条命令补回来。
 *
 * 调用方（dsh-qq）负责给：
 *   client   OneBot 客户端，.call(action, params) → data
 *   store    宿主 attachments 服务（saveImages）
 *   video    段数据 {file, fileId, url, path, fileSize, duration, name}
 *
 * 依赖仍然全可选：没有 ffmpeg 就退化成一句说明，不抛异常把整轮消息带崩。
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import { run, probeDuration, probeSize } from './probe.js'
import { extractFrames, captureBand } from './frames.js'
import { extractSubtitles, sampleBandTimes, detectSubtitlePresence } from './subtitles.js'
import { analyzeAudio } from './audio.js'

const DEFAULTS = {
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffprobe',
  python: 'python',
  dir: '',
  maxMB: 100,
  cells: 9,
  spanSec: 120,
  maxSheets: 9,
  subtitleStrip: true,
  stripPerImage: 6,
  stripMaxSamples: 32,
  audio: true,
  asrModelDir: '',
  audioMaxSec: 180,
  maxImages: 9,
}

function pick(cfg, key) {
  const v = cfg?.[key]
  return v === undefined || v === null || v === '' ? DEFAULTS[key] : v
}

/**
 * 拿视频下载地址。
 *
 * 私聊视频和 group 视频在 NapCat 里是两套接口；段里已经带 url 的（最常见）直接用。
 * 全部失败时抛错，由调用方降级成一句话告诉模型「这条视频拿不到」，
 * 别让它自己编内容。
 */
async function resolveUrl({ video, isGroup, groupId, client, logger }) {
  if (typeof video?.url === 'string' && /^https?:\/\//i.test(video.url)) return video.url
  if (!client?.call) throw new Error('没有 OneBot 客户端')
  const ids = [video?.fileId, video?.file].filter((v) => typeof v === 'string' && v.trim())
  if (ids.length === 0) throw new Error('消息里没有视频地址也没有 file_id')

  const attempts = []
  for (const id of ids) {
    if (isGroup && groupId) {
      attempts.push(['get_group_file_url', { group_id: Number(groupId) || groupId, file_id: id }])
    }
    attempts.push(['get_private_file_url', { file_id: id }])
    attempts.push(['get_file', { file_id: id }])
  }
  const errors = []
  for (const [action, params] of attempts) {
    try {
      const data = await client.call(action, params, 15000)
      const url = data?.url || data?.file || ''
      if (/^https?:\/\//i.test(url) || /^base64:\/\//i.test(url)) {
        logger?.info?.(`视频地址取到了（${action}）`)
        return url
      }
      errors.push(`${action}: 没返回地址`)
    } catch (err) {
      errors.push(`${action}: ${err?.message ?? err}`)
    }
  }
  throw new Error(`取视频地址失败（${errors.slice(0, 3).join('；')}）`)
}

/** 下载到本地缓存目录，顺手卡大小。 */
async function download(url, dir, maxMB, logger) {
  const limit = Math.max(1, Number(maxMB) || 100) * 1048576
  if (url.startsWith('base64://')) {
    const buf = Buffer.from(url.slice(9), 'base64')
    if (buf.length > limit) throw new Error(`视频 ${(buf.length / 1048576).toFixed(1)}MB 超过上限`)
    const out = join(dir, `qqv-${randomUUID()}.mp4`)
    await writeFile(out, buf)
    return out
  }
  const controller = new AbortController()
  try {
    const res = await fetch(url, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
    })
    if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`)
    const declared = Number(res.headers.get('content-length')) || 0
    if (declared > limit) throw new Error(`视频 ${(declared / 1048576).toFixed(1)}MB 超过上限`)
    const out = join(dir, `qqv-${randomUUID()}.mp4`)
    const chunks = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.byteLength
      if (size > limit) throw new Error('视频超过大小上限')
      chunks.push(chunk)
    }
    await writeFile(out, Buffer.concat(chunks, size))
    logger?.info?.(`视频下载完成 ${(size / 1048576).toFixed(1)}MB`)
    return out
  } finally {
    controller.abort()
  }
}

/** 字幕条：先看底部有没有白字，再按时取样裁带、拼成图。 */
async function buildStrips(videoPath, dir, duration, size, cfg, logger) {
  const bandDir = join(dir, '字幕带')
  await mkdir(bandDir, { recursive: true })
  const presence = await detectSubtitlePresence(videoPath, {
    ffmpeg: pick(cfg, 'ffmpeg'),
    size,
    maxSec: Math.min(120, Math.max(10, duration)),
  })
  if (!presence.likely) {
    logger?.info?.('字幕检测：底部没有白字，跳过字幕条')
    return { paths: [], times: 0 }
  }
  logger?.info?.(`字幕检测：近白峰值 ${(presence.ratio * 100).toFixed(2)}%，按有字幕处理`)
  const times = sampleBandTimes(duration, Number(pick(cfg, 'stripMaxSamples')) || 32, 2)
  if (times.length === 0) return { paths: [], times: 0 }
  for (let i = 0; i < times.length; i += 1) {
    await captureBand(videoPath, times[i], join(bandDir, `band_${String(i).padStart(3, '0')}.png`), {
      ffmpeg: pick(cfg, 'ffmpeg'),
    }).catch(() => {})
  }
  const perImage = Math.max(1, Math.min(16, Math.round(Number(pick(cfg, 'stripPerImage'))) || 6))
  const groups = Math.min(4, Math.ceil(times.length / perImage))
  const paths = []
  for (let g = 0; g < groups; g += 1) {
    const sheet = join(bandDir, `strip_${g + 1}.png`)
    await run(pick(cfg, 'ffmpeg'), [
      '-y', '-loglevel', 'error',
      '-start_number', String(g * perImage),
      '-i', join(bandDir, 'band_%03d.png'),
      '-vf', `tile=1x${perImage}:padding=2:color=black`,
      '-frames:v', '1', sheet,
    ], 60000).catch(() => {})
    const ok = await stat(sheet).then((s) => s.size > 0).catch(() => false)
    if (ok) paths.push(sheet)
  }
  return { paths, times: times.length }
}

/**
 * 主入口。返回 { text, images }：
 *   text    给模型看的说明（时长、分辨率、字幕、转写、声音特征）
 *   images  已存进宿主附件库的 image 内容块
 */
export async function attachQqVideo({
  video,
  isGroup = false,
  groupId = '',
  client,
  store,
  dir,
  cfg = {},
  logger = {},
}) {
  const cacheDir = String(dir || pick(cfg, 'dir') || '').trim()
  if (!cacheDir) throw new Error('没有可用的缓存目录')
  await mkdir(cacheDir, { recursive: true })

  const started = Date.now()
  let videoPath = ''
  try {
    if (typeof video?.path === 'string' && video.path && (await stat(video.path).then(() => true).catch(() => false))) {
      videoPath = video.path
    } else {
      const url = await resolveUrl({ video, isGroup, groupId, client, logger })
      videoPath = await download(url, cacheDir, pick(cfg, 'maxMB'), logger)
    }

    const duration = await probeDuration(pick(cfg, 'ffprobe'), videoPath).catch(() => 0)
    const size = await probeSize(pick(cfg, 'ffprobe'), videoPath).catch(() => ({ width: 0, height: 0 }))
    const notes = [`时长 ${Math.round(duration) || '未知'}s`]
    if (size.width) notes.push(`画面 ${size.width}×${size.height}`)

    const images = []
    const pushImage = async (paths, label) => {
      if (!store?.saveImages || paths.length === 0) return 0
      const room = Math.max(0, Number(pick(cfg, 'maxImages')) - images.length)
      const take = paths.slice(0, room)
      if (take.length === 0) return 0
      const inputs = []
      for (const p of take) {
        inputs.push({ data: await readFile(p), mediaType: 'image/png' })
      }
      const refs = await store.saveImages(inputs)
      for (const attachment of refs) images.push({ type: 'image', attachment })
      if (take.length) logger?.info?.(`${label}：${take.length} 张图`)
      return take.length
    }

    // ── 画面：抽帧 + 九宫格 ──
    let frameMeta = { files: [], meta: {} }
    try {
      frameMeta = await extractFrames(videoPath, cacheDir, {
        ffmpeg: pick(cfg, 'ffmpeg'),
        duration,
        cells: Number(pick(cfg, 'cells')) || 9,
        maxSheets: Number(pick(cfg, 'maxSheets')) || 9,
        spanSec: Number(pick(cfg, 'spanSec')) || 120,
        logger,
      })
      await pushImage(frameMeta.files, '画面')
      const meta = frameMeta.meta ?? {}
      if (meta.sheets > 0) {
        notes.push(`画面 ${meta.frames} 帧拼成 ${meta.sheets} 张 ${meta.cols}×${meta.rows} 九宫格（第 1 张最早，格间从左到右、从上到下，每格约 ${meta.every}s）`)
      } else if (meta.frames > 0) {
        notes.push(`画面 ${meta.frames} 帧，按时间顺序`)
      }
    } catch (err) {
      logger?.warn?.(`抽帧失败：${err?.message ?? err}`)
      notes.push('画面抽帧失败')
    }

    // ── 字幕：字幕轨（准）→ 字幕条（给模型自己读） ──
    let subtitleLines = 0
    try {
      const subs = await extractSubtitles(videoPath, cacheDir, {
        ffmpeg: pick(cfg, 'ffmpeg'),
        ffprobe: pick(cfg, 'ffprobe'),
        duration,
        // 硬字幕 OCR 默认关：tesseract 对花字/水印几乎全错
        tesseract: '',
        logger,
      })
      subtitleLines = subs.lines?.length ?? 0
      if (subtitleLines > 0) {
        notes.push(`字幕 ${subtitleLines} 条（取自字幕轨，原文准确）：`, subs.text)
      }
    } catch (err) {
      logger?.warn?.(`字幕轨失败：${err?.message ?? err}`)
    }

    if (pick(cfg, 'subtitleStrip') && images.length < Number(pick(cfg, 'maxImages'))) {
      try {
        const { paths, times } = await buildStrips(videoPath, cacheDir, duration, size, cfg, logger)
        const added = await pushImage(paths, '字幕条')
        if (added > 0) {
          notes.push(`字幕带 ${times} 条 → ${added} 张图（每张 ${pick(cfg, 'stripPerImage')} 条，按时间先后；这些是原始画面，字比任何 OCR 都准）`)
        } else if (times > 0) {
          notes.push(`字幕带 ${times} 条，但图片额度用满，没附上`)
        }
      } catch (err) {
        logger?.warn?.(`字幕条失败：${err?.message ?? err}`)
      }
    }

    // ── 声音：特征 + 转写 ──
    if (pick(cfg, 'audio')) {
      try {
        const audio = await analyzeAudio(videoPath, cacheDir, {
          ffmpeg: pick(cfg, 'ffmpeg'),
          python: pick(cfg, 'python'),
          modelDir: pick(cfg, 'asrModelDir'),
          maxSec: Number(pick(cfg, 'audioMaxSec')) || 180,
          duration,
          logger,
        })
        if (audio.transcript) notes.push(`语音转写 ${audio.transcriptLines} 段：`, audio.transcript)
        if (audio.music) notes.push(`声音特征：${audio.music}`)
      } catch (err) {
        logger?.warn?.(`音频处理失败：${err?.message ?? err}`)
      }
    }

    notes.push(`处理耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`)
    return { text: `[QQ 视频] ${notes.join('；')}`, images }
  } finally {
    // 视频本体用完就删，缓存只留图（宿主已经存了附件）
    if (videoPath && !video?.path) {
      const { unlink } = await import('node:fs/promises')
      await unlink(videoPath).catch(() => {})
    }
  }
}
