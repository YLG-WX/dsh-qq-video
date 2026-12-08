/** 插件层：伪造 ctx 跑 apply()，验证注册、工具返回、错误提示。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { apply } from '../index.js'
import { FFMPEG, FFPROBE, haveFFmpeg, makeVideo, workdir } from './helpers.mjs'

const opts = { skip: haveFFmpeg ? false : '没装 ffmpeg/ffprobe，跳过' }

/** 造一个最小的宿主上下文：tools 收集注册，attachments 假装存图。 */
async function boot(config = {}) {
  const tools = new Map()
  let saved = 0
  const store = {
    saveImage: async ({ data, mediaType }) => {
      saved += 1
      return {
        attachmentId: `att-${saved}`,
        mediaType,
        width: data.readUInt32BE(16),
        height: data.readUInt32BE(20),
        bytes: data.length,
      }
    },
  }
  const ctx = {
    get: (name) => {
      if (name === 'tools') return { register: (t) => tools.set(t.name, t) }
      if (name === 'attachments') return store
      return undefined
    },
  }
  const logs = []
  const logger = { info: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) }
  apply(ctx, {
    ffmpegPath: FFMPEG,
    ffprobePath: FFPROBE,
    cacheDir: config.cacheDir,
    subtitles: false,
    audio: false,
    ...config,
  })
  // 等能力自检（hasCommand）落定
  await new Promise((r) => setTimeout(r, 2500))
  return { tools, logs }
}

test('注册两个工具', opts, async () => {
  const dir = await workdir()
  const { tools } = await boot({ cacheDir: dir })
  assert.ok(tools.has('watch_video'))
  assert.ok(tools.has('video_frame'))
})

test('watch_video：出图 + render 出文本与图片块', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 12 })
  const { tools } = await boot({ cacheDir: join(dir, 'cache') })
  const out = await tools.get('watch_video').execute({ source: video })

  assert.equal(out.images.length, 1)
  assert.match(out.note, /九宫格/)
  const blocks = tools.get('watch_video').output.render({}, out)
  assert.equal(blocks[0].type, 'text')
  assert.equal(blocks[1].type, 'image')
  assert.ok(blocks[1].attachment.attachmentId)
})

test('watch_video：指定 every 时逐帧给、不拼图', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 12 })
  const { tools } = await boot({ cacheDir: join(dir, 'cache') })
  const out = await tools.get('watch_video').execute({ source: video, every: 3, maxFrames: 4 })
  assert.equal(out.images.length, 4)
  assert.match(out.note, /按每 3s 一帧/)
})

test('video_frame：subtitle 与 full 尺寸不同', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 6 })
  const { tools } = await boot({ cacheDir: join(dir, 'cache') })
  const frame = tools.get('video_frame')
  const sub = await frame.execute({ path: video, time: 2 })
  const full = await frame.execute({ path: video, time: 2, mode: 'full' })
  assert.ok(sub.width > full.width, '字幕带被放大到 1280 宽')
  assert.ok(sub.height < full.height, '字幕带只占底部一条')
  assert.equal(frame.output.render({}, sub).length, 2)
})

test('文件不存在：报错说人话', opts, async () => {
  const dir = await workdir()
  const { tools } = await boot({ cacheDir: join(dir, 'cache') })
  await assert.rejects(
    () => tools.get('watch_video').execute({ source: join(dir, 'nope.mp4') }),
    /本地文件不存在/,
  )
})

test('ffmpeg 不存在：报错带安装提示', async () => {
  const dir = await workdir()
  const { tools } = await boot({ cacheDir: join(dir, 'cache'), ffmpegPath: '/definitely/not/ffmpeg' })
  await assert.rejects(
    () => tools.get('watch_video').execute({ source: join(dir, 'x.mp4') }),
    /没装 ffmpeg/,
  )
})

test('yt-dlp 不存在：给链接时报安装提示', async () => {
  const dir = await workdir()
  const { tools } = await boot({ cacheDir: join(dir, 'cache'), ytDlpPath: '/definitely/not/yt-dlp' })
  await assert.rejects(
    () => tools.get('watch_video').execute({ source: 'https://example.com/v.mp4' }),
    /没装 yt-dlp/,
  )
})

test('默认不跑硬字幕 OCR（只看字幕轨）', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 6 })
  const { tools } = await boot({ cacheDir: join(dir, 'cache') })
  // 显式打开字幕，但 subtitleOcr 用默认（false）
  const out = await tools.get('watch_video').execute({ source: video, subtitles: true })
  assert.equal(out.subtitleSource, 'none', '默认不应触发 OCR')
  // 不跑 OCR；测试片底部没有白字，字幕条也应被跳过并说明
  assert.match(out.note, /字幕带|OCR 默认关闭|没有检测到白字/)
})
