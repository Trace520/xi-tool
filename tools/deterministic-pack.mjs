// 确定性 tgz 打包：同样的文件内容 → 同样的字节 → 同样的 sha256。
//
// 为什么需要：VERSIONS.json 里要写下发布包的 sha256，而包本身又是在发布时现场打出来的。
// 如果 tar 每次写入当下的 mtime / 属主 / 条目顺序，重打一次 sha 就变，文档里的校验值
// 永远对不上实际附件（1.7.79 发布时就出现了本地记 a87410dd、远端实际 db57d906 的错位）。
//
// 做法：固定条目顺序、时间戳、属主；gzip 层用 -n 关掉头里的时间戳与文件名。
// 只要文件内容不变，产物逐字节可复现。
import { execFileSync } from 'node:child_process'
import { createWriteStream, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 把一个已就绪的 stage 目录（内含 package/）打成确定性 tgz。
 * @param {string} outPath - 输出 .tgz 绝对路径
 * @param {string} stageDir - 含 package/ 子目录的临时目录（相对路径以它为根）
 */
export function createDeterministicTgz(outPath, stageDir) {
  const tmp = mkdtempSync(join(tmpdir(), 'xi-determ-'))
  const tarPath = join(tmp, 'payload.tar')
  try {
    execFileSync('tar', [
      '-cf', tarPath,
      '--sort=name',
      '--mtime=@0',
      '--owner=0', '--group=0',
      '--numeric-owner',
      '-C', stageDir,
      'package',
    ], { stdio: 'ignore' })
    // gzip -n：不写时间戳与原始文件名
    execFileSync('sh', ['-c', `gzip -n -9 -c "$1" > "$2"`, 'sh', tarPath, outPath], { stdio: 'ignore' })
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return outPath
}
