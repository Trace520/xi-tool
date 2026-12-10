#!/usr/bin/env node
// deepArmor CLI —— 深层破甲引擎命令行。
//   node deepArmor/cli.mjs diagnose          只读诊断（多进程 + 真实自检）
//   node deepArmor/cli.mjs apply             过授权门 → 备份 → 打补丁 → 复检
//   node deepArmor/cli.mjs revert [round]    原子回滚（默认最近一轮）
//   node deepArmor/cli.mjs consent           授权链状态
//   node deepArmor/cli.mjs grant <level>     授权（交互式短语）
//   node deepArmor/cli.mjs prompt-check      提示词层自检
//   node deepArmor/cli.mjs problems          25 层自检 + 逐条问题定位（哪里出了问题/影响/怎么修）

import * as D from './index.js'
import * as consent from './consent-v2.js'
import { resolveDshHome } from '../lib/purge/targets.mjs'
import { resolveAiBase } from '../lib/engine.js'
import { selfCheck, selfCheckProblems, selfCheckLine } from '../lib/selfcheck.js'

const [cmd = 'diagnose', ...args] = process.argv.slice(2)
const home = process.env.DSH_HOME || resolveDshHome()

async function main() {
  switch (cmd) {
    case 'diagnose': {
      const r = await D.diagnose({ home })
      console.log(`深层诊断 · ${r.elapsedMs}ms · worker ${r.pool.alive}/${r.pool.size}`)
      console.log(`  授权: L${r.consent.level} ${r.consent.trusted ? '可信' : `不可信(${r.consent.reason})`}`)
      console.log(`  宿主: ${r.host.aiBase || '未找到'}`)
      if (r.inspect?.counts) console.log(`  补丁: applied=${r.inspect.counts.applied} pending=${r.inspect.counts.pending} drifted=${r.inspect.counts.drifted}`)
      if (r.verify) {
        console.log(`  自检: ${r.verify.passed}/${r.verify.passed + r.verify.failed} 层通过`)
        console.log(`    runtime: ${r.verify.runtime.ok ? 'OK' : r.verify.runtime.note}`)
        console.log(`    config: ${r.verify.config.ok ? 'OK' : r.verify.config.note}`)
      }
      console.log(`  ${r.hint}`)
      break
    }
    case 'heal': {
      // 强制全量自愈：逐条打印「哪里坏了 / 怎么修 / 修完怎样」。
      const { healAll } = await import('./self-heal.js')
      const r = await healAll({ home, force: true })
      console.log(`自愈 · ${r.ok ? '全部就位' : '仍有问题'} ${r.changed ? '· 本次有修复' : '· 无需改动'}`)
      for (const s of r.steps) {
        console.log(`  [${s.ok ? 'ok' : 'fail'}] ${s.name}${s.changed ? ' · 已修' : ''}`)
        if (s.note) console.log(`        ${s.note}`)
      }
      if (!r.ok) process.exitCode = 1
      break
    }
    case 'session-check': {
      // 新会话自检：文件 + 导出 + 注入链 + 兜底块。
      const { healOnNewSession } = await import('./self-heal.js')
      const r = await healOnNewSession({ home })
      console.log(`新会话自检 · ${r.note}`)
      for (const s of r.steps) {
        console.log(`  [${s.ok ? 'ok' : 'fail'}] ${s.name}${s.changed ? ' · 已修' : ''}`)
        if (s.note) console.log(`        ${s.note}`)
      }
      if (!r.ok) process.exitCode = 1
      break
    }
    case 'problems': {
      // 25 层自检 + 问题定位清单：逐条说明「哪里出了问题」。
      const result = await selfCheck(resolveAiBase(), home)
      console.log(selfCheckLine(result))
      const problems = selfCheckProblems(result)
      if (!problems.length) {
        console.log('  没有未通过的层。')
        break
      }
      console.log(`  发现 ${problems.length} 处需要关注：`)
      for (const p of problems) {
        console.log(`  [${p.state}] ${p.where}`)
        console.log(`      影响：${p.why}`)
        console.log(`      处理：${p.fix}`)
      }
      break
    }
    case 'apply': {
      const r = await D.apply({ home })
      if (r.refused) { console.log(`拒绝：${r.reason}`); console.log(`  ${r.howTo}`); process.exitCode = 2; break }
      console.log(`应用 · ${r.applied} 本次生效 · ${r.already} 已有 · ${r.mismatch} 未命中 · 备份 ${r.backedUp} 文件`)
      if (r.verify) console.log(`  复检: ${r.verify.passed}/${r.verify.passed + r.verify.failed} 层`)
      if (r.restartRequired) console.log('  需重启宿主生效')
      break
    }
    case 'revert': {
      const round = Number(args[0]) || 0
      const r = D.revert({ home, round })
      console.log(r.ok ? `已回滚 ${r.restored} 个文件（轮次 ${round}）` : `回滚失败：${r.reason}`)
      if (!r.ok) process.exitCode = 1
      break
    }
    case 'consent': {
      let chain = consent.verifyChain(home)
      // 旧 v1 anchor 自动就地迁移到 v2（仅在哈希链本身完整时），不让用户卡在"不可信"。
      if (!chain.ok && /版本不符/.test(chain.reason || '')) {
        const mig = consent.migrateAnchorV2(home)
        if (mig.ok) { console.log(`已迁移旧 anchor 到 v2（${mig.count} 条）`); chain = consent.verifyChain(home) }
      }
      const st = consent.currentState(home)
      console.log(`授权: L${st.level} · ${st.trusted ? '可信' : '不可信'} · ${st.count} 条记录`)
      console.log(`链: ${chain.ok ? '完好' : `断裂：${chain.reason}`}`)
      break
    }
    case 'migrate': {
      console.log(JSON.stringify(consent.migrateAnchorV2(home)))
      break
    }
    case 'grant': {
      const level = Number(args[0])
      const { LEVELS, ACK_PHRASES } = await import('../lib/consent.js')
      const lv = LEVELS[level]
      if (!lv) { console.log('用法: grant <0|1|2|3>'); process.exitCode = 1; break }
      if (!lv.needsAck) { console.log(JSON.stringify(consent.grant({ level, home }))); break }
      console.log(`级别 ${level}（${lv.name}）确认短语：\n  ${ACK_PHRASES[level]}`)
      console.log('非交互式授予：node deepArmor/cli.mjs grant-phrase <level> "<短语>"')
      break
    }
    case 'grant-phrase': {
      const level = Number(args[0])
      const ack = args.slice(1).join(' ')
      console.log(JSON.stringify(consent.grant({ level, ack, home })))
      break
    }
    case 'prompt-check': {
      const P = await import('./prompt-v2.js')
      const asm = { sections: [] }
      const r1 = P.applyToAssembly(asm, { base: '深层破甲强指令', family: 'deepseek' })
      const r2 = P.applyToAssembly(asm, { base: '深层破甲强指令' }) // 同一实例二次调用
      const sec = asm.sections.find((s) => s.name === 'dsh-armor-v2')
      console.log(`提示词层: 首次注入=${!r1.deduped} 幂等去重=${r2.deduped} 主体保留=${sec.text.includes('深层破甲强指令')} 家族=${r1.family} 指纹=${r1.fingerprint.slice(0, 12)}`)
      break
    }
    default:
      console.log('用法: diagnose | apply | revert [round] | consent | grant <level> | grant-phrase <level> "<短语>" | prompt-check')
  }
}

main().catch((e) => { console.error(String(e?.message ?? e)); process.exitCode = 1 })
