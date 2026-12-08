#!/usr/bin/env node
/**
 * 把 dsh-qq-onebot 里对「主人」的称呼和代词改过来：她 → 他，姐姐 → 主人。
 *
 * 背景：上游插件默认使用者是女性（「姐姐」），提示词里到处都是「她」：
 *   - 每条插件注入都叫「插件注入·…·不是她说的」
 *   - 规则正文写「除非她明确让你看」「她真正说的话，只出现在…」
 *   - 睡前提醒写「回她的时候顺口催一句」
 * 这些都在模型的上下文里，每轮都读——模型自然会把主人当成女的，回话跟着错。
 *
 * 这是**个人定制，不进上游**。2026-12-07 改过一次，2026-12-08 装别的插件触发
 * pnpm 重装后被冲掉，视频/语音补丁恢复了，这个漏了，于是又出现性别错误。
 * 所以也留成可重放的脚本。
 *
 * 特例：`gijinka.js` 里有一句「你说话的这个角色，最出名的原型就是她」——那是
 * 角色本人（小鲸鱼是女性形象），必须保留，不能改。
 *
 * 用法：
 *   node patches/fix-pronouns.mjs --check   只看还差多少
 *   node patches/fix-pronouns.mjs           直接改（默认 QQ profile 的 node_modules）
 *   node patches/fix-pronouns.mjs --target <dir>
 */
import { existsSync, readdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 不能动的文件：里面提到女性角色的地方要保留 */
const SKIP = new Set(['gijinka.js'])

const REPLACEMENTS = [
  ['姐姐', '主人'],
  ['她', '他'],
]

function parseArgs(argv) {
  const out = { check: false, target: '' }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--check') out.check = true
    else if (argv[i] === '--target') out.target = argv[++i] || ''
    else if (argv[i] === '-h' || argv[i] === '--help') {
      console.log('用法: node patches/fix-pronouns.mjs [--check] [--target <src 目录>]')
      process.exit(0)
    }
  }
  if (!out.target) {
    out.target = join(homedir(), '.dsh', 'profiles', 'qqbot', 'node_modules', 'dsh-qq-onebot', 'src')
  }
  return out
}

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const dir = resolve(args.target)
  if (!existsSync(dir)) {
    console.error(`目录不存在: ${dir}`)
    process.exit(1)
  }

  const files = readdirSync(dir).filter((f) => f.endsWith('.js') && !f.includes('.bak') && !SKIP.has(f))
  const pending = []
  let hitFiles = 0
  let hitLines = 0

  for (const name of files) {
    const full = join(dir, name)
    const text = readFileSync(full, 'utf8')
    if (!text.includes('她') && !text.includes('姐姐')) continue
    hitFiles += 1
    const lines = text.split('\n')
    const count = lines.filter((l) => l.includes('她') || l.includes('姐姐')).length
    hitLines += count
    pending.push({ name, full, text, count })
  }

  if (pending.length === 0) {
    console.log('代词都是「他 / 主人」，不需要改。')
    process.exit(0)
  }

  for (const p of pending) console.log(`  ${String(p.count).padStart(3)} 行  ${p.name}`)
  console.log(`共 ${hitFiles} 个文件、${hitLines} 行待改。`)

  if (args.check) {
    console.log('（--check：没动文件）')
    process.exit(1)
  }

  const suffix = `.bak-pronoun-${stamp()}`
  for (const p of pending) {
    if (!existsSync(p.full + suffix)) copyFileSync(p.full, p.full + suffix)
    let next = p.text
    for (const [from, to] of REPLACEMENTS) next = next.split(from).join(to)
    writeFileSync(p.full, next, 'utf8')
    console.log(`  已改 ${p.name}（原文件备份为 ${p.name}${suffix}）`)
  }
  console.log('完成。宿主要重启才吃到改动：')
  console.log('  PIDS=$(ps -eo pid,args | awk \'/node .*--profile qqbot/ && !/awk/ {print $1}\'); kill $PIDS')
  console.log('  cd ~/projects/deepseek-harness && nohup node --import tsx/esm apps/cli/src/bin.ts --profile qqbot --port 3081 --no-open >> ~/agent-workspace/qqbot-host.log 2>&1 &')
}

main()
