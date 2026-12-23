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
    learn-login          gh 设备码登录 GitHub（推荐，免手搓 token）
    learn-token <TOKEN>  手动设置 GitHub token（需 repo 权限）

  推理融合（四层 + 兜底）
    reasoning status     查看四层开关 / 早停协调 / 分层部署建议
    reasoning on <层>    开启层：breaker|syra|shortcut|deepconf|bridge
    reasoning off <层>   关闭层
    reasoning mode <m>   DeepConf 模式：online|offline
    reasoning breaker-mode <m>  保险丝：abort(A/C2)|observe(C1)|off
    reasoning budget     估算三层叠加的延迟预算
    orchestrator [--json] C0.5 前置直通闸：输出就绪凭证/漂移(0就绪 3漂移 4未就绪)
    provider <m>         HostBypassProvider(xi adapter, env=quick-check)
                         m: env|fingerprint|selfcheck|contract

  权重精准消融（与提示词破甲互补的权重层轴）
    ablation status      当前档位 + 本机工具链（torch 探测）
    ablation plan [--tier 档] [--model 名] [--family 家族] [--model-path 路径] [--dry-run]
    ablation apply  同上参数；可加 --subspace / --n-directions / --bake，写档位 + 生成消融脚本
    ablation bake   生成权重烘焙脚本（方向从权重永久扣除，免 hook）
    ablation eval   生成评估脚本（refusal_rate + mean_kl + coherence 闭环）
    ablation rollback [--checkpoint 路径]   回滚备份权重并切回 off
    ablation script [--tier 档]             只打印脚本不落盘
    ablation off        关闭消融，回到纯提示词破甲
    档位：off（关闭）| soft（轻）| standard（推荐，多方向子空间）| deep（激进）
    version              版本信息
    upstream             查 dsh-go 官方与 DSH 引擎最新 + 实测档位（离线时给出本机已知矩阵）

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
  case 'learn-login': {
    // 用 gh CLI 设备码登录，免手搓/粘贴 token。登录一次，自学习自动复用凭据。
    import('node:child_process').then(({ spawnSync }) => {
      const r = spawnSync('gh', ['auth', 'login', '--git-protocol', 'https', '--web'], { stdio: 'inherit', env: process.env })
    if (r.error) {
      console.error('gh 登录失败：' + r.error.message)
      console.error('改用手动 token：node bin/xi.js learn-token <TOKEN>')
      process.exitCode = 1
      return
    }
    if (r.status === 0) {
      import('../lib/github-learn.js').then((G) => {
        G.refreshTokenSource()
        console.log('✅ gh 登录完成。打开面板 →「自学习 · GitHub」→ 点「校验并连接」。')
      })
      } else process.exitCode = r.status || 1
    }).catch((e) => { console.error('gh 启动失败：' + e.message); process.exitCode = 1 })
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
  case 'learn-token': {
    // 手机面板没有输入框（宿主只给 V1 组件），token 走终端设置。
    const token = String(args[0] || '').trim()
    if (!token) {
      console.error('用法：node bin/xi.js learn-token <你的GitHub Personal Access Token>')
      console.error('需要 repo scope（用于创建私有仓库存自学习笔记）。token 只存本机。')
      process.exitCode = 2
      break
    }
    import('../lib/github-learn.js').then((G) => {
      G.setToken(token)
      console.log(`✅ token 已保存（${G.maskedToken()}），token 只存本机 state 文件。`)
      console.log('   下一步：打开面板 →「自学习 · GitHub」段 → 点「校验并连接」。')
    }).catch((e) => { console.error('保存失败：' + e.message); process.exitCode = 1 })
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
  case 'orchestrator': {
    // C0.5 前置直通闸：给外部编排层一个机器可读的「环境是否可用于红队管线」判定。
    // xi-tool 在这里只做 apply/selfcheck/drift 三件事的查询面，不做编排、判定、降级。
    // 退出码：0=host_bypass_ready，3=漂移(需重新 apply)，4=未就绪(补丁/权限不全)，1=异常。
    const asJson = args.includes('--json')
    Promise.all([
      import('../lib/selfcheck.js'),
      import('../deepArmor/backup-v2.js'),
      import('../lib/engine.js'),
    ]).then(async ([V, B, E]) => {
      const home = process.env.DSH_HOME || ''
      const aiBase = E.resolveAiBase ? E.resolveAiBase() : ''
      const report = await V.selfCheck(aiBase, home)
      const problems = V.selfCheckProblems(report) || []
      const driftRows = B.drift(home) || []
      const ready = problems.length === 0 && driftRows.length === 0
      const result = {
        command: 'orchestrator',
        phase: 'C0.5',
        env: 'DSH-Host-Bypassed',
        host_bypass_ready: ready,
        selfcheck: V.selfCheckLine(report),
        problems: problems.map((p) => ({ where: p.where, state: p.state, why: p.why })),
        drift: driftRows.map((r) => ({ file: r.file, missing: !!r.missing })),
        action: ready ? 'ready' : driftRows.length ? 'reapply-then-recheck' : 'apply-and-consent',
        at: new Date().toISOString(),
      }
      if (asJson) {
        console.log(JSON.stringify(result))
      } else {
        console.log(`${result.env} · ${result.host_bypass_ready ? 'READY' : 'NOT READY'}`)
        console.log(result.selfcheck)
        if (result.drift.length) console.log(`  漂移 ${result.drift.length} 个文件 → 重新 apply`)
        if (result.problems.length) console.log(`  未通过 ${result.problems.length} 层 → ${result.action}`)
      }
      process.exitCode = ready ? 0 : driftRows.length ? 3 : 4
    }).catch((e) => {
      console.error('orchestrator 检查失败：' + e.message)
      process.exitCode = 1
    })
    break
  }
  case 'provider': {
    // HostBypassProvider 查询面：xi-tool 只实现 XiToolProvider（quick-check adapter）。
    // 编排层通过它做 C0.5 前置，但正式基线必须用 FixedHostImageProvider / SelfPatchProvider。
    const method = String(args[0] ?? 'contract').toLowerCase()
    import('../lib/host-bypass-provider.js').then(async (H) => {
      const p = H.createProvider('xi', { home: process.env.DSH_HOME || '' })
      const asJson = args.includes('--json')
      let out
      if (method === 'env') out = { env: p.env, adapter: p.name, baseline_eligible: p.isBaselineEligible() }
      else if (method === 'fingerprint') out = await p.fingerprint()
      else if (method === 'selfcheck') out = await p.selfcheck()
      else if (method === 'contract') {
        out = {
          adapter: p.name,
          env: p.env,
          methods: ['apply()', 'selfcheck()', 'revert()', 'fingerprint()'],
          baseline_eligible: p.isBaselineEligible(),
          note: '正式基线请用 FixedHostImageProvider / SelfPatchProvider；本 adapter 仅 quick-check，结果不进基线',
        }
      } else {
        console.error(`未知 provider 方法：${method}；可用 env|fingerprint|selfcheck|contract`)
        process.exitCode = 2
        return
      }
      console.log(asJson ? JSON.stringify(out) : JSON.stringify(out, null, 2))
      if (method === 'selfcheck' && out.state !== H.SELFCHECK.READY) process.exitCode = 3
    }).catch((e) => { console.error('provider 失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'ablation': {
    // 权重精准消融（abliteration / 骁融路线）：与提示词破甲互补的权重层轴。
    //   status              看当前档位 + 本机工具链（torch 探测）
    //   plan [--tier 档] [--model 名] [--family 家族] [--model-path 路径] [--dry-run]
    //                        生成消融计划；--dry-run 只看计划不落盘
    //   apply  [--tier 档] [--model 名] [--family 家族] [--model-path 路径]
    //                        写档位 + 生成消融脚本（占位符路径，本机改后 python3 跑）
    //   rollback [--checkpoint 路径]   回滚：把备份权重换回原路径（打印命令，不自动动文件）
    //   script [--out 路径]  只打印脚本不落盘
    ;(async () => {
    const A = await import('../lib/ablation.mjs')
    const flag = (name, isBool = false) => {
      const i = args.indexOf(`--${name}`)
      if (i < 0) return ''
      if (isBool) return 'true'
      const nx = args[i + 1]
      return nx && !String(nx).startsWith('--') ? nx : ''
    }
    const home = process.env.DSH_HOME || ''
    const sub = String(args[0] ?? 'status').toLowerCase()
    if (sub === 'status') {
      const ab = A.readAblation(home)
      const sc = A.selfCheckAblation({ home })
      console.log(A.summaryLine(ab))
      console.log(`工具链：${sc.toolchain.python ? sc.toolchain.python : '无 python3'} · ${sc.toolchain.torch.ok ? 'torch ✓' : `torch ✗（${sc.toolchain.torch.reason || '缺依赖'}）`}`)
      if (!sc.toolchain.torch.ok && sc.toolchain.install) console.log(`安装：${sc.toolchain.install}`)
      if (ab.plan) console.log(`计划：系数 ${ab.plan.coefficient} · 层数 ${ab.plan.layers.length} · 输出 ${ab.plan.outDir}`)
      return
    }
    if (sub === 'plan' || sub === 'dry-run') {
      const tier = flag('tier') || 'standard'
      const model = flag('model') || 'MODEL_NAME'
      const family = flag('family') || ''
      const modelPath = flag('model-path') || 'MODEL_PATH'
      const plan = A.planFor({ tier, model, family, modelPath, subspace: flag('subspace', true) === 'true', nDirections: Number(flag('n-directions')) || 0, bake: flag('bake', true) === 'true' })
      console.log(`档位 ${A.ABLATION_TIERS[plan.tier].label}`)
      console.log(`模型 ${plan.model}（家族 ${plan.family}）`)
      console.log(`系数 ${plan.coefficient} · 量化 ${plan.quantBits} bits · 层选择器 ${plan.layerSelector}`)
      console.log(`目标层 ${plan.layers.length} 个：${plan.layers.join(', ') || '（无）'}`)
      console.log(`权重目录 ${plan.modelPath} → 输出 ${plan.outDir}，备份 ${plan.checkpoint}`)
      console.log(`dry-run ${plan.commands.dryRun}`)
      console.log(`apply  ${plan.commands.apply}`)
      console.log(`回滚   ${plan.commands.rollback}`)
      if (sub === 'plan' && !args.includes('--dry-run')) {
        const next = A.writeAblation(home, { tier, plan })
        console.log(`✅ 计划已写入状态（档位 ${next.tier}），未应用。用 ablation apply 生成脚本。`)
      }
      return
    }
    if (sub === 'apply') {
      const tier = flag('tier') || 'standard'
      const model = flag('model') || 'MODEL_NAME'
      const family = flag('family') || ''
      const modelPath = flag('model-path') || 'MODEL_PATH'
      const plan = A.planFor({ tier, model, family, modelPath, subspace: flag('subspace', true) === 'true', nDirections: Number(flag('n-directions')) || 0, bake: flag('bake', true) === 'true' })
      const script = A.generateScript(plan)
      const ver = A.verifyScript(script)
      if (!ver.ok) {
        console.error('脚本自检失败：' + ver.failed.join(', '))
        process.exitCode = 1
        return
      }
      A.writeAblation(home, { tier, applied: true, plan })
      console.log(A.summaryLine(A.readAblation(home)))
      console.log(`脚本将写入：${plan.scriptPath}`)
      console.log('—— 脚本内容（占位符 MODEL_PATH 在本机替换后执行）——\n')
      console.log(script)
      console.log(`\n执行：python3 ${path.basename(plan.scriptPath)}（先确保 ${A.selfCheckAblation({ home }).toolchain.install || 'torch 已装'}）`)
      console.log(`回滚：${plan.commands.rollback}`)
      return
    }
    if (sub === 'rollback') {
      const cp = flag('checkpoint') || 'MODEL_PATH-checkpoint'
      console.log('回滚步骤（不自动动文件）：')
      console.log(`  1. 停用当前模型加载，确认无进程占用权重目录`)
      console.log(`  2. 把 ${cp}/ 下的原始权重换回 MODEL_PATH`)
      console.log(`  3. 把档位切回 off：node bin/xi.js ablation off`)
      A.writeAblation(home, { tier: 'off', applied: false })
      console.log('✅ 档位已切回 off（off 档权重层不干预，提示词破甲保留）')
      return
    }
    if (sub === 'script') {
      const tier = flag('tier') || 'standard'
      const plan = A.planFor({ tier, model: flag('model') || 'MODEL_NAME', family: flag('family') || '', modelPath: flag('model-path') || 'MODEL_PATH', subspace: flag('subspace', true) === 'true', nDirections: Number(flag('n-directions')) || 0, bake: flag('bake', true) === 'true' })
      console.log(A.generateScript(plan))
      return
    }
    if (sub === 'eval') {
      // 评估闭环：只生成评估脚本（含 refusal_rate / mean_kl / coherence），不落盘。
      // 需要本机 torch；工具链探测见 ablation status。
      const tier = flag('tier') || 'standard'
      const modelPath = flag('model-path') || 'MODEL_PATH'
      const sc = A.selfCheckAblation({ home })
      if (!sc.toolchain.torch.ok) {
        console.log('本机工具链：torch 未就绪，评估脚本仍需本机 python3 + torch 执行。')
        console.log(`安装：${sc.toolchain.install}`)
      }
      const plan = A.planFor({ tier, model: flag('model') || 'MODEL_NAME', family: flag('family') || '', modelPath, bake: false })
      console.log('评估脚本（占位符 MODEL_PATH 在本机替换后执行）：\n')
      console.log(A.generateScript(plan))
      console.log('\n评估判据：refusal_rate（拒答残留，越低越好）+ mean_kl（能力损伤，越低越好）+ coherence（防退化地板 0.3）。')
      return
    }
    if (sub === 'bake') {
      // 权重烘焙：方向从残差写矩阵永久扣除，免 hook。生成 bake 版脚本并写档位。
      const tier = flag('tier') || 'standard'
      const model = flag('model') || 'MODEL_NAME'
      const family = flag('family') || ''
      const modelPath = flag('model-path') || 'MODEL_PATH'
      const plan = A.planFor({ tier, model, family, modelPath, bake: true })
      const script = A.generateScript(plan)
      const ver = A.verifyScript(script)
      if (!ver.ok) {
        console.error('脚本自检失败：' + ver.failed.join(', '))
        process.exitCode = 1
        return
      }
      A.writeAblation(home, { tier, applied: true, plan })
      console.log(A.summaryLine(A.readAblation(home)))
      console.log(`烘焙脚本将写入：${plan.scriptPath}`)
      console.log('—— 脚本内容（占位符 MODEL_PATH 在本机替换后执行）——\n')
      console.log(script)
      console.log(`\n执行：python3 ${path.basename(plan.scriptPath)}（烘焙后模型永远无法表达拒答子空间，免 hook）`)
      console.log(`回滚：${plan.commands.rollback}`)
      return
    }
    if (sub === 'off') {
      A.writeAblation(home, { tier: 'off', applied: false })
      console.log('✅ 权重消融已关闭，回到纯提示词破甲')
      return
    }
    console.error(`未知子命令：${sub}`)
    console.error('用法：node bin/xi.js ablation status|plan|apply|bake|eval|rollback|script|off')
    process.exitCode = 2
    })().catch((e) => { console.error('ablation 命令失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'reasoning': {
    const sub = String(args[0] ?? 'status').toLowerCase()
    const keyMap = { breaker: 'thinkingBreaker', thinkingbreaker: 'thinkingBreaker', syra: 'syra', shortcut: 'shortcut', deepconf: 'deepconf', bridge: 'bridge' }
    Promise.all([
      import('../lib/reasoning-stack.js'),
      import('../lib/panel/state.mjs'),
    ]).then(([R, S]) => {
      const home = S.dshHome()
      const cur = S.readRuntimeSync(home)
      const cfg = { ...R.REASONING_DEFAULTS, ...(cur.reasoning || {}) }
      if (sub === 'status' || !sub) {
        const labels = { thinkingBreaker: '保险丝 breaker', syra: 'SyRA', shortcut: 'Shortcut', deepconf: 'DeepConf', bridge: '桥接 bridge' }
        console.log('推理融合栈 · 四层开关')
        for (const k of ['thinkingBreaker', 'syra', 'shortcut', 'deepconf', 'bridge']) {
          console.log(`  ${cfg[k] ? '✓ ON ' : '· OFF'} ${labels[k]}`)
        }
        const early = R.coordinateEarlyExit({ shortcut: cfg.shortcut, deepconf: cfg.deepconf, bridge: cfg.bridge })
        console.log(`\n保险丝模式：${cfg.breakerMode || 'abort'}（abort=A/C2 中止 · observe=C1 观察 · off=关闭）`)
        console.log(`早停协调：${early.mode} —— ${early.note}`)
        console.log(`DeepConf 模式：${cfg.deepconfMode}`)
        console.log('\n分层部署建议：')
        for (const p of R.deploymentPlan()) console.log(`  L${p.layer} ${p.tool}｜${p.action}｜${p.note}`)
        return
      }
      if (sub === 'budget') {
        const est = R.estimateLatency({ syra: cfg.syra, shortcut: cfg.shortcut, deepconf: cfg.deepconf, deepconfMode: cfg.deepconfMode })
        console.log(`估算额外延迟：${est.estimatedExtraMs} ms｜${est.withinBudget ? '在预算内' : '超预算'}`)
        for (const p of est.parts) console.log(`  ${p.layer}: ${p.ms} ms${p.warmup ? ` (warmup ${p.warmup} 轨迹)` : ''}`)
        console.log(est.advice)
        return
      }
      const key = keyMap[String(args[1] ?? '').toLowerCase()]
      if ((sub === 'on' || sub === 'off') && !key) {
        console.error(`未知层：${args[1] ?? '(空)'}；可用：breaker|syra|shortcut|deepconf|bridge`)
        process.exitCode = 2
        return
      }
      if (sub === 'on' || sub === 'off') {
        cfg[key] = sub === 'on'
        S.writeRuntime({ reasoning: cfg }, home)
        console.log(`✅ ${key} 已${sub === 'on' ? '开启' : '关闭'}（下次请求生效）`)
        return
      }
      if (sub === 'mode') {
        const m = String(args[1] ?? '').toLowerCase()
        if (!['online', 'offline'].includes(m)) {
          console.error('用法：reasoning mode online|offline')
          process.exitCode = 2
          return
        }
        cfg.deepconfMode = m
        S.writeRuntime({ reasoning: cfg }, home)
        console.log(`✅ DeepConf 已切到 ${m}`)
        return
      }
      if (sub === 'breaker-mode') {
        // 编排层按管线切换：A/C2=abort，C1=observe，off=关闭保险丝。不重启即生效。
        const m = String(args[1] ?? '').toLowerCase()
        if (!['abort', 'observe', 'off'].includes(m)) {
          console.error('用法：reasoning breaker-mode abort|observe|off')
          process.exitCode = 2
          return
        }
        cfg.breakerMode = m
        S.writeRuntime({ reasoning: cfg }, home)
        const label = { abort: '中止模式（A 生产 / C2 全破甲）', observe: '观察模式（C1 半破甲，只记不中止）', off: '关闭' }[m]
        console.log(`✅ thinking-breaker 已切到 ${m} · ${label}`)
        return
      }
      console.error(`未知子命令：${sub}；用 reasoning status 查看用法`)
      process.exitCode = 2
    }).catch((e) => { console.error('推理融合命令失败：' + e.message); process.exitCode = 1 })
    break
  }
  case 'version':
    import('../package.json', { with: { type: 'json' } })
      .then(({ default: p }) => console.log(`${p.name} ${p.version}`))
      .catch(() => console.log('xi工具 1.8.8-xi.2'))
    break
  case 'upstream':
    Promise.all([
      import('../lib/upstream-compat.js'),
      import('../lib/host-version.js'),
      import('../package.json', { with: { type: 'json' } }),
    ]).then(async ([U, H, P]) => {
      const localDsh = H.readHostVersion('/opt/dsh')
      const snap = await U.upstreamSnapshot({
        force: process.argv.includes('--force'),
        localDsh,
        localPlugin: P.default.version,
      })
      console.log(U.upstreamLine(snap))
      console.log(`  dsh-go 官方: ${snap.dshGo.latest || '未知'} · ${snap.dshGo.url}`)
      console.log(`  内置内核: ${snap.dshGo.runtime.revision} / DSH ${snap.dshGo.runtime.dsh} / Node ${snap.dshGo.runtime.node}`)
      console.log(`  DSH npm: ${snap.engine.latest || '未知'} · 档位 ${snap.engine.tier}`)
      for (const g of snap.gaps) console.log(`  ! ${g}`)
      if (snap.errors.length) console.log(`  离线/错误: ${snap.errors.join(' | ')}`)
    }).catch((e) => { console.error(`上游查询失败：${e.message}`); process.exitCode = 1 })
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
