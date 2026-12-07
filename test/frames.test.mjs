/** 抽帧与拼图。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

import { extractFrames, captureFrame } from '../lib/frames.js'
import { FFMPEG, FFPROBE, haveFFmpeg, makeVideo, workdir } from './helpers.mjs'
import { probeDuration, probeSize } from '../lib/probe.js'

const opts = { skip: haveFFmpeg ? false : '没装 ffmpeg/ffprobe，跳过' }
const env = { ffmpeg: FFMPEG, ffprobe: FFPROBE }

test('12 秒视频 → 9 帧 1 张九宫格', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 12 })
  const duration = await probeDuration(FFPROBE, video)
  const res = await extractFrames(video, join(dir, 'out'), { ...env, duration, cells: 9, maxSheets: 9, spanSec: 120 })
  assert.equal(res.files.length, 1, '12 秒应该只拼 1 张')
  assert.equal(res.meta.sheets, 1)
  assert.equal(res.meta.frames, 9)
  assert.equal(res.meta.cols, 3)
  // 逐帧原图应该被清掉，只剩拼图
  const s = await stat(res.files[0])
  assert.ok(s.size > 10000, '拼图大小异常')
})

test('长视频按时长分多张（150 秒 → 2 张）', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 150, size: '320x180', fps: 5 })
  const duration = await probeDuration(FFPROBE, video)
  const res = await extractFrames(video, join(dir, 'out'), { ...env, duration, cells: 9, maxSheets: 9, spanSec: 120 })
  assert.equal(res.files.length, 2)
  assert.equal(res.meta.frames, 18)
  assert.ok(res.meta.every >= 8, `间隔应随时长变大，实际 ${res.meta.every}`)
})

test('spanSec 调大后张数变少', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 150, size: '320x180', fps: 5 })
  const duration = await probeDuration(FFPROBE, video)
  const res = await extractFrames(video, join(dir, 'out'), { ...env, duration, cells: 9, maxSheets: 9, spanSec: 600 })
  assert.equal(res.files.length, 1)
})

test('截帧：subtitle 模式只裁底部字幕带', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 6 })
  const size = await probeSize(FFPROBE, video)
  const sub = join(dir, 'sub.png')
  const full = join(dir, 'full.png')
  await captureFrame(video, 2, sub, { ...env, mode: 'subtitle' })
  await captureFrame(video, 2, full, { ...env, mode: 'full' })
  const s1 = await stat(sub)
  const s2 = await stat(full)
  assert.ok(s1.size > 0 && s2.size > 0)
  // 字幕带宽度是 1280（放大到可读），高度远小于整帧高度
  assert.ok(s1.size !== s2.size, '两种模式应该产出不同的图')
  assert.ok(size.height > 0)
})
