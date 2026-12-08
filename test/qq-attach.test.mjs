/** 入站入口：QQ 视频拿不到地址时要「说清楚」，不能编内容；有本地文件时要走完整条管道。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { attachQqVideo } from '../index.js'
import { FFMPEG, FFPROBE, haveFFmpeg, makeVideo, workdir } from './helpers.mjs'

const opts = { skip: haveFFmpeg ? false : '没装 ffmpeg/ffprobe，跳过' }

function fakeStore() {
  const refs = []
  return {
    refs,
    saveImages: async (inputs) => {
      const made = inputs.map((i, n) => ({
        attachmentId: `att-${refs.length + n}`,
        mediaType: i.mediaType,
        width: 0,
        height: 0,
        bytes: i.data.length,
      }))
      refs.push(...made)
      return made
    },
  }
}

test('没有任何地址和 file_id：报错而不是编内容', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qqattach-'))
  await assert.rejects(
    () => attachQqVideo({ video: {}, client: null, store: fakeStore(), dir }),
    /file_id|地址|客户端/,
  )
})

test('取地址失败时把失败原因带出来', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qqattach-'))
  const client = { call: async (action) => { throw new Error(`${action} 被拒绝`) } }
  await assert.rejects(
    () => attachQqVideo({ video: { file: 'abc', fileId: 'abc' }, client, store: fakeStore(), dir }),
    /取视频地址失败/,
  )
})

test('本地视频：出拼图 + 一句说明，不碰网络', opts, async () => {
  const dir = await workdir()
  const video = await makeVideo(dir, { duration: 12, size: '320x240' })
  const store = fakeStore()
  const res = await attachQqVideo({
    video: { path: video },
    client: null,
    store,
    dir: join(dir, 'cache'),
    cfg: { ffmpeg: FFMPEG, ffprobe: FFPROBE, audio: false, subtitleStrip: false },
  })
  assert.ok(res.images.length >= 1, '应该至少给一张拼图')
  assert.match(res.text, /QQ 视频/)
  assert.match(res.text, /时长/)
  assert.equal(store.refs.length, res.images.length)
})
