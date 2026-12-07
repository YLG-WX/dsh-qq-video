/** 声音：特征描述 + 无音轨/无模型的降级。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { describeMusic, analyzeAudio, formatTranscript } from '../lib/audio.js'
import { FFMPEG, FFPROBE, haveFFmpeg, makeVideo, workdir } from './helpers.mjs'
import { probeDuration } from '../lib/probe.js'

const opts = { skip: haveFFmpeg ? false : '没装 ffmpeg/ffprobe，跳过' }

const features = {
  bpm: 128,
  bpm_confidence: 0.8,
  rms_db: -14.2,
  peak_db: -1.1,
  dynamic_db: 13.1,
  centroid_hz: 2400,
  band_low: 0.2,
  band_mid: 0.5,
  band_high: 0.3,
  band_voice: 0.45,
  silent_ratio: 0.05,
}

test('节拍有把握时报 BPM', () => {
  const text = describeMusic(features)
  assert.match(text, /128 BPM/)
  assert.match(text, /dBFS/)
  assert.match(text, /偏亮/, '2400Hz 应判为偏亮')
})

test('节拍没把握时不硬编 BPM', () => {
  const text = describeMusic({ ...features, bpm: 90, bpm_confidence: 0.05 })
  assert.match(text, /听不出稳定节拍/)
  assert.doesNotMatch(text, /90 BPM/)
})

test('空特征返回空串', () => {
  assert.equal(describeMusic(null), '')
})

test('转写稿带时间戳', () => {
  const text = formatTranscript([
    { start: 0, end: 20, text: '第一段' },
    { start: 61, end: 80, text: '第二段' },
  ])
  assert.equal(text, '0:00 第一段\n1:01 第二段')
  assert.equal(formatTranscript([]), '')
})

test('有音轨但没配模型：只出声音特征，不出转写', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 8, audio: true })
  const duration = await probeDuration(FFPROBE, video)
  const res = await analyzeAudio(video, join(dir, 'audio'), {
    ffmpeg: FFMPEG,
    python: process.env.PYTHON || 'python',
    modelDir: '',
    duration,
    maxSec: 60,
    logger: { info: () => {}, warn: () => {} },
  })
  assert.equal(res.transcript, '')
  assert.equal(res.transcriptLines, 0)
  // 没装 numpy 的环境下 music 会是空串，两种都接受
  if (res.music) assert.match(res.music, /dBFS/)
})

test('没有音轨的视频：安静返回空，不抛错', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 6 })
  const duration = await probeDuration(FFPROBE, video)
  const res = await analyzeAudio(video, join(dir, 'audio'), {
    ffmpeg: FFMPEG, python: 'python', modelDir: '', duration, maxSec: 60,
    logger: { info: () => {}, warn: () => {} },
  })
  assert.equal(res.transcript, '')
  assert.equal(res.music, '')
})
