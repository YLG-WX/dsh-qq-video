/** QQ 语音条：拿不到 wav 要说清楚；有模型时能把音频变成字。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { attachQqVoice } from '../index.js'
import { FFMPEG, haveFFmpeg, workdir } from './helpers.mjs'

const MODEL = process.env.SENSEVOICE_DIR || ''
const speech = { skip: !haveFFmpeg || !MODEL ? '没装 ffmpeg 或没配 SENSEVOICE_DIR，跳过' : false }

test('语音段里没有文件标识：报错而不是返回空字符串', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qqvoice-'))
  const client = { call: async () => ({}) }
  await assert.rejects(() => attachQqVoice({ record: {}, client, dir }), /文件标识/)
})

test('get_record 什么都不给：说清楚没拿到', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qqvoice-'))
  const client = { call: async () => ({}) }
  await assert.rejects(
    () => attachQqVoice({ record: { file: 'abc.amr' }, client, dir }),
    /没给路径|太小/,
  )
})

test('get_record 返回 base64：能落盘并交给 SenseVoice', speech, async () => {
  const dir = await workdir()
  // 造一段两秒的 16k 单声道 wav，再用 base64 回给插件（模拟 NapCat 的给法）
  const wav = join(dir, 'fake.wav')
  const { run } = await import('./helpers.mjs')
  await run(FFMPEG, [
    '-y', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=2', '-ar', '16000', '-ac', '1', wav,
  ])
  const b64 = (await readFile(wav)).toString('base64')
  const client = { call: async () => ({ base64: b64 }) }
  const res = await attachQqVoice({
    record: { file: 'fake.amr' },
    client,
    dir: join(dir, 'cache'),
    cfg: { modelDir: MODEL },
    logger: {},
  })
  assert.equal(typeof res.text, 'string', '不管认没认出来，都得给一段文本')
  assert.ok(Number.isInteger(res.lines))
})

// 逐句标签：中性不标，非中性才加括注
import { formatVoiceSegments } from '../index.js'

test('逐句情绪/事件标注：中性不加、开心加、笑声加', () => {
  const text = formatVoiceSegments([
    { text: '你来了', emotion: 'NEUTRAL', event: 'Speech' },
    { text: '太好了', emotion: 'HAPPY', event: 'Speech' },
    { text: '哈哈哈', emotion: 'HAPPY', event: 'Laughter' },
    { text: '随便你', emotion: 'ANGRY' },
  ])
  assert.equal(text, '你来了（开心）太好了（开心·笑声）哈哈哈（生气）随便你')
})

test('逐句标注：未知情绪(EMO_UNKNOWN)不当作中性以外的信息', () => {
  const text = formatVoiceSegments([{ text: '嗯', emotion: 'EMO_UNKNOWN', event: 'Speech' }])
  assert.equal(text, '嗯')
})
