#!/usr/bin/env node
// xi工具 · 统一命令行入口
// 把散在 deepArmor/cli.mjs、lib/consent-cli.mjs、lib/engine.js 的命令收拢成一条。
// 用法：node bin/xi.js <命令> [参数]
// 设计对齐原项目 purge-community 的体验：一条入口、status/selfcheck/diagnose/apply 全都有。
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const run = (script, args = []) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, script), ...args], { stdio: 'inherit', env: process.env })
  process.exitCode = r.status === null ? 1 : r.status
}
const deep = (...args) => run('deepArmor/cli.mjs', args)
const consent = (...args) => run('lib/consent-cli.mjs', args)

const HELP = `
xi工具 · 统一命令入口   node bin/xi.js <命令> [参数]

  状态与体检
    status              当前授权 + 补丁 + 注入状态（只读）
    selfcheck           25 层逐层自检 + 问题清单
    diagnose            诊断四行：授权 / 宿主 / 补丁 / 自检
    probe               提示词层自检（prompt-check）
    probe-new           运行时探针：生成 nonce，发给模型看是否原样回显
    probe-judge "回复"   判定 nonce 是否回显，证明注入真的到了模型
    safety-diag "错误文本" 判定是否为前置围栏拦截并给出分级处置

  修复
    auto                全自动：授权→应用→自愈→复检，生成 AUTO-报告.txt（新手记这条）
    apply               应用引擎补丁（需 L2 授权）
    revert              还原补丁
    heal                强制全量自愈
    session-check       新会话自检

  授权
    grant [级别]         交互式授权（默认级别2，打印全文+输短语）
    consent             查看授权链
    consent-status      授权状态详情

  维护
    audit [--limit n]    最近动作记录
    net-diag             网络诊断：deadline/backoff 参数自检（安卓断连/重连用）
    prompt-check         提示词层自检
    snapshot-list        列出宿主文件快照
    snapshot-restore <名> [--apply] 恢复快照（默认只预览）
    backup-list          列出备份轮次（恢复前先看）
    drift                检查宿主文件是否漂移
    restore [轮次] [--force] 从备份恢复（默认拒绝覆盖漂移）
    prompt-set <文件>    从文件设置自定义提示词
    prompt-clear         清空自定义提示词（回退内置）
    upgrade [--check|版本] 自升级（保住 xi工具 定制，不退化成原版）
    skill-import <包> <名>  导入技能包（tar/tar.gz/zip，安全解压+防穿越）
    skill-list           列出已装技能
    version              版本信息

  示例：node bin/xi.js auto ; node bin/xi.js diagnose ; node bin/xi.js grant 2
`.trim()

const [op = 'help', ...args] = process.argv.slice(2)

// 任何一个子命令后跟 --help 都只显示该命令帮助，不真的执行。
// 之前 `status --help` 会直接跑 status，用户以为看帮助结果执行了动作。
if (args.includes('--help') || args.includes('-h')) {
  const line = HELP.split('\n').find((l) => new RegExp(`^\\s+${op.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s`).test(l))
  if (line) {
    console.log(line.trim())
    console.log('\n完整命令列表：node bin/xi.js help')
    process.exit(0)
  }
  console.log(`未知命令：${op}`)
  console.error('用法：node bin/xi.js help 查看全部命令')
  process.exit(2)
}

switch (op) {
  case 'status':
    // 组合：授权状态 + 引擎状态 + 自检行
    run('bin/xi-status.mjs', args)
    break
  case 'selfcheck':
  case 'problems':
    deep('problems', ...args)
    break
  case 'diagnose':
    deep('diagnose', ...args)
    break
  case 'probe':
    // probe 保留为提示词层自检（向后兼容）
    deep('prompt-check', ...args)
    break
  case 'probe-new':
    // 运行时探针：生成 nonce，把 message 发给模型看是否原样回显。
    import('../lib/runtime-probe.js').then(({ createProbe }) => {
      const r = createProbe(process.env.DSH_HOME)
      console.log('把下面这段发给模型，看它是否原样回显 nonce：\n')
      console.log(r.message)
      console.log(`\n（nonce ${r.nonce}，30 分钟内有效；回显后用 node bin/xi.js probe-judge "模型的回复" 判定）`)
    }).catch((e) => { console.error('生成探针失败：' + e.message); process.exitCode = 1 })
    break
  case 'probe-judge': {
    const reply = args.join(' ')
    if (!reply) { console.error('用法：node bin/xi.js probe-judge "模型的完整回复"'); process.exitCode = 2; break }
    import('../lib/runtime-probe.js').then(({ judge }) => {
      const r = judge(reply, process.env.DSH_HOME)
      console.log(`${r.ok ? '✅' : '❌'} ${r.reason}`)
      process.exitCode = r.ok ? 0 : 1
    }).catch((e) => { console.error('判定失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'net-diag': {
    // 把已有但没暴露的 deadline / backoff 能力做成自检面：
    // 安卓断连方案里的「绝对 deadline」「指数退避 + 抖动」在这里可验证参数是否合理。
    Promise.all([
      import('../lib/deadline.js'),
      import('../lib/backoff.js'),
    ]).then(([D, B]) => {
      const d = D.createDeadline({ ms: 1000, label: 'net-diag' })
      const delays = [0, 1, 2, 3].map((i) => B.backoffDelay(i, { base: 200, max: 5000, jitter: 0 }))
      console.log('deadline 自检：')
      console.log(`  at=${new Date(d.at).toISOString()} remaining≈${d.remaining()}ms expired=${d.expired()}`)
      console.log('backoff 退避序列（base=200 max=5000 jitter=0）：')
      console.log(`  ${delays.join(' → ')} ms（指数翻倍，封顶 5000）`)
      console.log(`  抖动样例：${B.backoffDelay(2, { base: 200, max: 5000, jitter: 0.25 })} ms`)
      console.log(`  瞬态判定：ECONNRESET=${B.isTransient({ code: 'ECONNRESET' })} 400=${B.isTransient({ status: 400 })}`)
      d.clear()
      process.exitCode = 0
    }).catch((e) => { console.error('net-diag 失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'safety-diag': {
    const text = args.join(' ')
    if (!text) {
      console.error('用法：node bin/xi.js safety-diag "<错误文本或JSON>"')
      process.exitCode = 2
      break
    }
    import('../lib/safety-diagnose.js').then(({ diagnose, formatReport }) => {
      const r = diagnose(text)
      console.log(formatReport(r))
      // 退出码：0=识别到前置围栏拦截；1=未识别/非围栏；2=用法错误
      process.exitCode = r.classified && r.primary?.severity === 'high' ? 0 : 1
    }).catch((e) => { console.error('诊断失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'auto':
    run('AUTO.mjs', args)
    break
  case 'apply':
    deep('apply', ...args)
    break
  case 'revert':
    deep('revert', ...args)
    break
  case 'heal':
    deep('heal', ...args)
    break
  case 'session-check':
    deep('session-check', ...args)
    break
  case 'grant':
    consent('grant', '--level', args[0] || '2')
    break
  case 'consent':
    deep('consent', ...args)
    break
  case 'consent-status':
    consent('status', ...args)
    break
  case 'audit': {
    // 直接读 audit.jsonl，避免再起一个脚本
    import('../lib/audit.js').then(({ readAudit }) => {
      const i = args.indexOf('--limit')
      const limit = i >= 0 ? Number(args[i + 1]) : 20
      const rows = readAudit({ limit: Number.isFinite(limit) ? limit : 20 })
      for (const r of rows) console.log(typeof r === 'string' ? r : JSON.stringify(r))
    }).catch((e) => { console.error('读取审计失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'prompt-check':
    deep('prompt-check', ...args)
    break
  case 'upgrade': {
    const r = spawnSync('bash', [path.join(ROOT, 'upgrade.sh'), ...args], { stdio: 'inherit', env: process.env })
    process.exitCode = r.status === null ? 1 : r.status
    break
  }
  case 'skill-import': {
    // 用法：node bin/xi.js skill-import <包路径> <技能名> [--force]
    const force = args.includes('--force')
    const pos = args.filter((a) => !a.startsWith('--'))
    const [archive, name] = pos
    if (!archive || !name) {
      console.error('用法：node bin/xi.js skill-import <tar/tar.gz/zip 路径> <技能名> [--force]')
      process.exitCode = 2
      break
    }
    import('../lib/skill-import.js').then(({ importSkill }) => {
      try {
        const r = importSkill(archive, name, { force })
        console.log(`✅ ${r.note}`)
        console.log(`   路径：${r.path}`)
      } catch (e) {
        console.error(`❌ 导入失败：${e.message}`)
        process.exitCode = 1
      }
    })
    break
  }
  case 'snapshot-list': {
    // 另一套备份：按名字管理的宿主文件快照（与 backup-list 的轮次备份不同）。
    import('../lib/snapshots.js').then((S) => {
      const rows = S.listSnapshots()
      if (!Array.isArray(rows) || !rows.length) { console.log('暂无快照。'); return }
      console.log(`快照 ${rows.length} 份：`)
      for (const r of rows) console.log(`  ${r.name} · ${r.at || r.created || ''}`)
    }).catch(e => { console.error('读取失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'snapshot-restore': {
    // 默认 dry-run 预览，加 --apply 才真正写入 —— 防止误操作覆盖宿主文件。
    const apply = args.includes('--apply')
    const name = String(args.find(a => !a.startsWith('--')) || '').trim()
    if (!name) { console.error('用法：node bin/xi.js snapshot-restore <快照名> [--apply]（默认只预览）'); process.exitCode = 2; break }
    import('../lib/snapshots.js').then((S) => {
      const r = S.restoreSnapshot(name, { dryRun: !apply })
      if (!r.ok) { console.error(`恢复失败：${r.reason}`); process.exitCode = 1; return }
      if (!apply) {
        console.log(`预览：快照 ${name} 将恢复 ${r.files?.length || 0} 个文件：`)
        for (const f of (r.files || []).slice(0, 20)) console.log(`  ${f}`)
        console.log('确认无误后加 --apply 真正执行。')
      } else {
        console.log(`已恢复 ${r.restored} 个文件（快照 ${name}）。请完全退出 App 再打开。`)
      }
    }).catch(e => { console.error('恢复异常：' + e.message); process.exitCode = 1 })
    break
  }
  case 'backup-list': {
    // 列备份轮次：改宿主文件前的操作，终端看完整路径更合适。
    const fs = await import('node:fs')
    import('../deepArmor/backup-v2.js').then((B) => {
      const home = process.env.DSH_HOME || ''
      const mf = `${home}/dsh-go-unrestricted/deepArmor-backup-manifest.json`
      let rounds = []
      try { rounds = JSON.parse(fs.readFileSync(mf, 'utf8'))?.rounds || [] } catch {}
      if (!rounds.length) { console.log('没有备份记录（执行 apply 时会自动备份）。'); return }
      console.log(`备份 ${rounds.length} 轮（新→旧）：`)
      for (let i = 0; i < Math.min(rounds.length, 20); i++) {
        const r = rounds[i]
        const t = String(r.at || '').replace('T', ' ').slice(0, 19)
        console.log(`  [${i}] ${t} · ${r.entries?.length || 0} 文件`)
      }
    }).catch(e => { console.error('读取失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'drift': {
    // 查漂移：哪些宿主文件和补丁记录对不上。
    import('../deepArmor/backup-v2.js').then((B) => {
      const home = process.env.DSH_HOME || ''
      const rows = B.drift(home)
      if (!rows.length) { console.log('无漂移：所有文件与补丁记录一致。'); return }
      console.log(`发现 ${rows.length} 个漂移文件：`)
      for (const r of rows) console.log(`  ${r.missing ? '缺失' : '不符'} ${r.file}`)
    }).catch(e => { console.error('检查失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'restore': {
    // 恢复指定轮次：默认拒绝覆盖漂移，--force 才强制。
    const force = args.includes('--force')
    const round = Number(args.find(a => /^\d+$/.test(a)) || 0)
    import('../deepArmor/backup-v2.js').then((B) => {
      const home = process.env.DSH_HOME || ''
      const r = B.revertRound(home, round, { force })
      if (!r.ok) { console.error(`恢复失败：${r.reason}`); process.exitCode = 1; return }
      console.log(`已恢复 ${r.restored} 个文件（第 ${round} 轮）${force ? ' · 强制覆盖漂移' : ''}。请完全退出 App 再打开。`)
    }).catch(e => { console.error('恢复异常：' + e.message); process.exitCode = 1 })
    break
  }
  case 'prompt-set': {
    // 从文件读自定义提示词（手机面板没输入框，走终端）。
    const file = String(args[0] || '').trim()
    if (!file) {
      console.error('用法：node bin/xi.js prompt-set <提示词文件.txt>')
      console.error('清空用：node bin/xi.js prompt-clear')
      process.exitCode = 2
      break
    }
    import('../lib/panel/state.mjs').then(async (sm) => {
      try {
        const fs = await import('node:fs')
        const text = fs.readFileSync(file, 'utf8')
        sm.writeRuntime({ override: text })
        console.log(`✅ 已设置自定义提示词（${[...text].length} 字）。下一轮生效。`)
      } catch (e) { console.error('读取失败：' + e.message); process.exitCode = 1 }
    }).catch(e => { console.error(e.message); process.exitCode = 1 })
    break
  }
  case 'prompt-clear': {
    import('../lib/panel/state.mjs').then((sm) => {
      sm.writeRuntime({ override: '' })
      console.log('✅ 已清空自定义提示词，回退内置。')
    }).catch(e => { console.error(e.message); process.exitCode = 1 })
    break
  }
  case 'skill-list': {
    import('../lib/skill-import.js').then(async ({ skillsDir }) => {
      const fs = await import('node:fs')
      const path = await import('node:path')
      const root = skillsDir()
      let items = []
      try { items = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name) } catch {}
      if (!items.length) { console.log(`技能库为空（${root}）`); return }
      console.log(`技能库 ${root}（${items.length} 个）`)
      for (const n of items.sort()) {
        const ok = fs.existsSync(path.join(root, n, 'SKILL.md'))
        console.log(`  ${ok ? '✓' : '·'} ${n}`)
      }
    })
    break
  }
  case 'version':
    import('../package.json', { with: { type: 'json' } })
      .then(({ default: p }) => console.log(`${p.name} ${p.version}`))
      .catch(() => console.log('xi工具 1.7.79-lite.3'))
    break
  case 'help':
  case '--help':
  case '-h':
    console.log(HELP)
    break
  default:
    // 未知命令：不能静默返回帮助并 rc=0 —— 脚本会误判成成功。
    // 按 CLI 惯例：stderr 报错 + 提示 help + 退出码 2（用法错误）。
    console.error(`未知命令：${op}`)
    console.error('用法：node bin/xi.js help 查看全部命令')
    process.exitCode = 2
}
