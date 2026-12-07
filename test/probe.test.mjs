/** 探测层：时长、分辨率、有无音轨/字幕轨。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { probeDuration, probeSize, hasAudioTrack, probeSubtitleStreams, parseJson } from '../lib/probe.js'
import { FFMPEG, FFPROBE, haveFFmpeg, makeVideo, workdir } from './helpers.mjs'

const opts = { skip: haveFFmpeg ? false : '没装 ffmpeg/ffprobe，跳过' }

test('时长/分辨率/音轨探测', opts, async () => {
  const dir = await workdir()
  const plain = await makeVideo(dir, { duration: 12 })
  const withAudio = await makeVideo(dir, { duration: 8, audio: true, name: 'a8.mp4', size: '320x180' })

  const d1 = await probeDuration(FFPROBE, plain)
  assert.ok(Math.abs(d1 - 12) < 1.5, `时长应约 12s，实际 ${d1}`)

  const s1 = await probeSize(FFPROBE, plain)
  assert.equal(s1.width, 640)
  assert.equal(s1.height, 360)

  assert.equal(await hasAudioTrack(FFPROBE, plain), false)
  assert.equal(await hasAudioTrack(FFPROBE, withAudio), true)
  assert.equal((await probeSubtitleStreams(FFPROBE, plain)).length, 0)
})

test('解析命令输出里的 JSON', () => {
  assert.deepEqual(parseJson('log line\n{"ok":true}\n'), { ok: true })
  assert.equal(parseJson('no json here'), null)
  assert.equal(parseJson(''), null)
})

test('文件不存在时返回空值而不是抛错', async () => {
  const bad = join(await workdir(), 'nope.mp4')
  assert.equal(await probeDuration(FFPROBE, bad), 0)
  assert.deepEqual(await probeSize(FFPROBE, bad), { width: 0, height: 0 })
  assert.equal(await hasAudioTrack(FFPROBE, bad), false)
})
