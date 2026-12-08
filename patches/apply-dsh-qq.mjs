#!/usr/bin/env node
/**
 * 把 dsh-qq-1.5.0 的本地改动装回去。
 *
 * 背景：`dsh plugin add` 会触发 pnpm 重装依赖，node_modules 里的手工补丁被覆盖过一次
 * （2026-12-08，视频/字幕条/转写一夜之间消失，只留一句「拿不到文件」）。
 * 所以改动留了快照，重装后跑这个脚本就回来，别再靠记忆手改。
 *
 * 用法：
 *   node patches/apply-dsh-qq.mjs --check    只看状态，不动文件
 *   node patches/apply-dsh-qq.mjs            安装（默认 QQ profile 的 node_modules）
 *   node patches/apply-dsh-qq.mjs --target <dir> [--force]
 */
import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, 'dsh-qq-1.5.0')
const PINNED = '1.5.0'

/** 快照里改过的文件 → 相对目标包的路径 */
const FILES = [
  'src/onebot/segment.js',
  'src/inbound.js',
  'src/config.js',
  'src/native-images.js',
]

/** 判断某个文件是不是已经带着我们的改动：找每个补丁独有的标记。 */
const MARKERS = {
  'src/onebot/segment.js': 'videos.push({',
  'src/inbound.js': 'attachQqVideo',
  'src/config.js': 'videoSubtitleStrip',
  'src/native-images.js': 'MAX_IMAGES_ONE_TURN',
}

function parseArgs(argv) {
  const out = { check: false, force: false, target: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--check') out.check = true
    else if (a === '--force') out.force = true
    else if (a === '--target') out.target = argv[++i] || ''
    else if (a === '-h' || a === '--help') {
      console.log('用法: node patches/apply-dsh-qq.mjs [--check] [--target <dir>] [--force]')
      process.exit(0)
    } else {
      console.error(`不认识的参数: ${a}`)
      process.exit(2)
    }
  }
  if (!out.target) {
    out.target = join(homedir(), '.dsh', 'profiles', 'qqbot', 'node_modules', 'dsh-qq-onebot')
  }
  return out
}

function versionOf(dir) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return { name: pkg.name, version: pkg.version }
  } catch {
    return null
  }
}

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const target = resolve(args.target)
  const info = versionOf(target)
  if (!info) {
    console.error(`找不到目标包（或没有 package.json）: ${target}`)
    process.exit(1)
  }
  console.log(`目标: ${info.name}@${info.version}  ${target}`)
  if (info.name !== 'dsh-qq-onebot') {
    console.error(`这个目录不是 dsh-qq-onebot（读到 ${info.name}），不动。`)
    process.exit(1)
  }
  if (info.version !== PINNED && !args.force) {
    console.error(
      `版本是 ${info.version}，快照是给 ${PINNED} 的。\n` +
        '结构可能变了，冒然覆盖会把插件弄坏。确认要试就加 --force，出事先回滚 .bak。',
    )
    process.exit(3)
  }
  if (info.version !== PINNED) console.log(`⚠ 版本不符（${info.version} ≠ ${PINNED}），按 --force 继续`)

  const states = FILES.map((rel) => {
    const live = join(target, rel)
    const snap = join(SRC, rel)
    if (!existsSync(snap)) return { rel, state: '缺快照' }
    if (!existsSync(live)) return { rel, state: '目标文件不存在' }
    const text = readFileSync(live, 'utf8')
    const marker = MARKERS[rel]
    const patched = typeof marker === 'string' && marker.length > 0 ? text.includes(marker) : false
    const same = text === readFileSync(snap, 'utf8')
    return { rel, state: same ? '已是最新' : patched ? '有改动（版本可能不同）' : '未打补丁' }
  })

  for (const s of states) console.log(`  ${s.state.padEnd(14)} ${s.rel}`)

  if (args.check) {
    const missing = states.filter((s) => s.state !== '已是最新' && s.state !== '有改动（版本可能不同）')
    console.log(missing.length === 0 ? '结论：补丁都在（或已有等价改动）' : `结论：${missing.length} 个文件需要恢复 → 去掉 --check 跑一次`)
    process.exit(missing.length === 0 ? 0 : 1)
  }

  const suffix = `.bak-${stamp()}`
  for (const s of states) {
    if (s.state === '已是最新') continue
    const live = join(target, s.rel)
    const snap = join(SRC, s.rel)
    if (existsSync(live)) copyFileSync(live, live + suffix)
    copyFileSync(snap, live)
    console.log(`  已恢复 ${s.rel}（原文件备份为 ${s.rel}${suffix}）`)
  }
  // 代词补丁（她→他 / 姐姐→主人）扫的是整个 src，跟这份快照是两回事，顺手一起跑
  try {
    execFileSync(process.execPath, [join(HERE, 'fix-pronouns.mjs'), '--target', join(target, 'src')], { stdio: 'inherit' })
  } catch (err) {
    console.error(`代词补丁没跑成（插件本身还能用，只是称呼可能还是「她」）：${err?.message ?? err}`)
  }
  console.log('完成。宿主进程要重启才吃到改动：')
  console.log('  PIDS=$(ps -eo pid,args | awk \'/node .*--profile qqbot/ && !/awk/ {print $1}\'); kill $PIDS')
  console.log('  cd ~/projects/deepseek-harness && nohup node --import tsx/esm apps/cli/src/bin.ts --profile qqbot --port 3081 --no-open >> ~/agent-workspace/qqbot-host.log 2>&1 &')
}

main()
