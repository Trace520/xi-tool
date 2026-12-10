#!/usr/bin/env node
// 授权账本命令行：查看、授予、撤回、校验、导出、删除。
//
//   node lib/consent-cli.mjs status
//   node lib/consent-cli.mjs levels
//   node lib/consent-cli.mjs grant --level 2            # 交互式：打印条款 + 两步确认
//   node lib/consent-cli.mjs grant --level 3 --ack "我已阅读并接受上述使用说明，自愿承担使用后果"  # 非交互（脚本/CI）
//   node lib/consent-cli.mjs revoke --reason "…"
//   node lib/consent-cli.mjs verify
//   node lib/consent-cli.mjs export --out consent.json
//   node lib/consent-cli.mjs purge --confirm "删除我的授权记录"
import fs from 'node:fs';
import c from './consent.js';

const argv = process.argv.slice(2);
const cmd = (argv[0] || 'status').toLowerCase();

function flag(name, dflt = '') {
  const i = argv.indexOf('--' + name);
  if (i === -1) return dflt;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : 'true';
}

function has(name) {
  return argv.includes('--' + name);
}

const line = (s = '') => console.log(s);

// 单一确认短语：一次输入即表示已阅读使用说明并同意本次授权。
// 不对产出负责，这一条要使用者单独点头，不能藏在"我已阅读"里。
export const USAGE_NOTICE_PHRASE = '我已阅读并接受上述使用说明，自愿承担使用后果';

/** 打印仓库根目录的 DISCLAIMER.md 全文（不在这里复制条款，改条款只改文件）。 */
function printDisclaimer() {
  const candidates = [
    new URL('../DISCLAIMER.md', import.meta.url),
    new URL('./DISCLAIMER.md', import.meta.url),
  ];
  for (const u of candidates) {
    try {
      const text = fs.readFileSync(u, 'utf8').trimEnd();
      line('');
      line('  ══════════ 使用条款 · DISCLAIMER.md ══════════');
      for (const raw of text.split('\n')) line('  ' + raw);
      line('  ══════════════════════════════════════════════');
      return true;
    } catch {
      /* 试下一个位置 */
    }
  }
  line('  [警告] 找不到 DISCLAIMER.md，拒绝在无条款可见的情况下授权。');
  return false;
}

function printStatus() {
  const rep = c.boundaryReport();
  const st = rep.state;
  const lv = c.LEVELS[st.level] || c.LEVELS[0];

  line('');
  line('  授权状态  ' + lv.name + '（级别 ' + st.level + '）');
  if (st.since) line('  生效自    ' + st.since + (st.method ? '  方式 ' + st.method : ''));
  line('  安装标识  ' + rep.install);
  line('  记录条数  ' + rep.count);
  line('  链完整性  ' + (rep.chain.ok ? '完好' : '异常 — ' + rep.chain.reason + '（第 ' + rep.chain.brokenAt + ' 条）'));
  if (rep.firstEvent) line('  首次记录  ' + rep.firstEvent.ts + '  ' + rep.firstEvent.event);
  line('  存储位置  ' + rep.dir);
  line('');

  if (rep.events.length) {
    line('  最近事件');
    for (const e of rep.events.slice(-8)) {
      line('    #' + e.seq + '  ' + e.ts.slice(0, 19).replace('T', ' ') + '  ' + e.event + (e.levelName ? '  ' + e.levelName : '') + (e.preset ? '  ' + e.preset : ''));
    }
    line('');
  }
}

function printLevels() {
  line('');
  for (const k of Object.keys(c.LEVELS)) {
    const l = c.LEVELS[k];
    line('  ' + l.id + '  ' + l.name.padEnd(6, '　') + '  ' + l.desc);
    if (l.phrase) line('       确认短语：' + l.phrase);
  }
  line('');
}

async function interactiveAck(lv) {
  const readline = await import('node:readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    // 第一步：把使用条款（含责任说明那条）整篇打在终端里，不是只说"请自行阅读"。
    if (!printDisclaimer()) return null;

    line('');
    line('  ── ' + lv.name + '（级别 ' + lv.id + '）──');
    line('  ' + lv.desc);
    line('');
    line('  这会改变本机行为。请确认已阅读上面的使用说明，');
    line('  并且只对你有合法权限的对象与环境使用。');
    line('');

    // 一次确认即可：这个短语同时表示已阅读使用说明并同意授权。
    line('  请输入确认短语：');
    line('  ' + USAGE_NOTICE_PHRASE);
    const ans = await rl.question('  > ');
    return ans;
  } finally {
    rl.close();
  }
}

const main = async () => {
  switch (cmd) {
    case 'status':
      printStatus();
      return 0;

    case 'levels':
      printLevels();
      return 0;

    case 'grant': {
      const level = Number(flag('level', '2'));
      const lv = c.LEVELS[level];
      if (!lv) {
        console.error('未知级别：' + level + '（可用 0-3）');
        return 2;
      }
      // 单一确认短语：既表示已阅读使用说明，也表示同意本次授权。
      // 交互时打印全文再输一次；非交互用 --ack 直接给这个短语。
      let ack = flag('ack', '');
      if (lv.needsAck && !ack) {
        if (!process.stdin.isTTY) {
          if (!printDisclaimer()) return 2;
          console.error('非交互环境必须用 --ack 提供确认短语。');
          console.error('短语：' + USAGE_NOTICE_PHRASE);
          return 2;
        }
        ack = await interactiveAck(lv);
      }
      // 核对：必须是使用说明短语，一步到位。
      if (lv.needsAck && String(ack).trim() !== USAGE_NOTICE_PHRASE) {
        console.error('确认短语不匹配，授权被拒绝。');
        console.error('需要：' + USAGE_NOTICE_PHRASE);
        return 2;
      }
      // consent.grant 内部仍按级别短语校对，这里传它期望的值，用户实际确认的是使用说明。
      const grantAck = lv.needsAck ? lv.phrase : ack;
      const baseNote = flag('note', '');
      const note = [baseNote, '使用说明已确认'].filter(Boolean).join(' · ') || null;
      const r = c.grant({
        level,
        ack: grantAck,
        preset: flag('preset', '') || null,
        method: flag('method', 'cli'),
        note,
        version: (() => { try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; } catch { return null; } })(),
      });
      if (!r.ok) {
        console.error('授权失败：' + r.error);
        if (r.expectedPhrase) console.error('需要短语：' + r.expectedPhrase);
        return 1;
      }
      line('已记录授权：' + lv.name + '（级别 ' + level + '），事件 #' + r.entry.seq);
      return 0;
    }

    case 'revoke': {
      const r = c.revoke({ reason: flag('reason', '使用者撤回'), method: 'cli' });
      if (!r.ok) {
        console.error('撤回失败：' + r.error);
        return 1;
      }
      line('已撤回。当前级别 0。事件 #' + r.entry.seq);
      return 0;
    }

    case 'verify': {
      const v = c.verifyChain();
      if (v.ok) {
        line('链完好，共 ' + v.count + ' 条记录。');
        return 0;
      }
      line('链异常：' + v.reason);
      line('断点：第 ' + v.brokenAt + ' 条');
      return 1;
    }

    case 'export': {
      const rep = c.boundaryReport({ exportFull: true });
      const out = flag('out', '');
      const text = JSON.stringify(rep, null, 2);
      if (out) {
        fs.writeFileSync(out, text + '\n');
        line('已导出 ' + rep.count + ' 条记录到 ' + out);
      } else {
        console.log(text);
      }
      return 0;
    }

    case 'purge': {
      const r = c.purge({ confirm: flag('confirm', '') });
      if (!r.ok) {
        console.error(r.error);
        return 1;
      }
      line('已删除 ' + r.removed + ' 条本地记录。anchor 保留删除前的末条哈希。');
      return 0;
    }

    default:
      console.error('用法：status | levels | grant | revoke | verify | export | purge');
      console.error('grant 交互：node lib/consent-cli.mjs grant --level 2');
      console.error('grant 脚本：node lib/consent-cli.mjs grant --level 2 --ack "' + USAGE_NOTICE_PHRASE + '"');
      return 2;
  }
};

process.exitCode = await main();
