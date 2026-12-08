/** 字幕：SRT 解析 + 无字幕视频的降级行为。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { parseSrt, formatLines, extractSubtitles, fmtClock } from '../lib/subtitles.js'
import { FFMPEG, FFPROBE, haveFFmpeg, makeVideo, workdir } from './helpers.mjs'
import { probeDuration, probeSize } from '../lib/probe.js'

const opts = { skip: haveFFmpeg ? false : '没装 ffmpeg/ffprobe，跳过' }

test('SRT 解析：时间与文本', () => {
  const srt = [
    '1',
    '00:00:01,500 --> 00:00:03,000',
    '第一句',
    '',
    '2',
    '00:01:02,000 --> 00:01:05,000',
    '<i>第二句</i> 带标签',
    '',
  ].join('\n')
  const lines = parseSrt(srt)
  assert.equal(lines.length, 2)
  assert.equal(lines[0].start, 1.5)
  assert.equal(lines[0].text, '第一句')
  assert.equal(lines[1].start, 62)
  assert.equal(lines[1].text, '第二句 带标签', 'HTML 标签应被剥掉')
})

test('时间格式化与整稿输出', () => {
  assert.equal(fmtClock(0), '0:00')
  assert.equal(fmtClock(65), '1:05')
  const text = formatLines([
    { start: 0, end: 2, text: '甲' },
    { start: 61, end: 63, text: '乙' },
  ])
  assert.equal(text, '0:00 甲\n1:01 乙')
  assert.equal(formatLines([]), '')
})

test('没有字幕的视频：不报错，返回空', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 6 })
  const duration = await probeDuration(FFPROBE, video)
  const size = await probeSize(FFPROBE, video)
  const res = await extractSubtitles(video, join(dir, 'subs'), {
    ffmpeg: FFMPEG, ffprobe: FFPROBE, tesseract: '', duration, size, logger: console,
  })
  assert.ok(['none', 'skipped'].includes(res.source), `来源应为 none/skipped，实际 ${res.source}`)
  assert.equal(res.lines.length, 0)
  assert.equal(res.text, '')
})

test('固定间隔采样：覆盖全程、不超上限', async () => {
  const { sampleBandTimes } = await import('../lib/subtitles.js')
  const t42 = sampleBandTimes(42, 32, 2)
  assert.ok(t42.length >= 15 && t42.length <= 32)
  assert.ok(t42[0] > 0 && t42.at(-1) < 42, '取样点应落在 0 与时长之间')
  const long = sampleBandTimes(600, 32, 2)
  assert.equal(long.length, 32, '长视频按上限截断')
  assert.ok(long[1] - long[0] > 2, '长视频间隔自动拉大')
  assert.deepEqual(sampleBandTimes(0, 32, 2), [])
})


test('字幕存在性检测：无字画面判无字幕', opts, async () => {
  const { detectSubtitlePresence } = await import('../lib/subtitles.js')
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 4 })
  const size = await probeSize(FFPROBE, video)
  const res = await detectSubtitlePresence(video, { ffmpeg: FFMPEG, size, maxSec: 10 })
  assert.equal(res.likely, false, `测试画面没有白字，应判无字幕（实际 ${res.ratio}）`)
})
