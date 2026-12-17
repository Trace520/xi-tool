/**
 * 需求强度层（"给 AI 提需求别太客气" · 4 条疯狂提示词）。
 *
 * 与 format-lock 互补：
 *   - format-lock 管"回复长什么样"（禁拒答句式 / 锁开场 / 长度下限）。
 *   - 本层管"要做到什么水准"（世界级标准 / 单一强立场 / 自我博弈 / 可验收具体度）。
 * 视频方法论的核心：AI 默认输出是"平均水准的客气草稿"，必须用硬约束把
 * 标准顶到上限——不许模棱两可、不许留中间态、不许把迭代成本丢回给用户。
 *
 * 默认开启；config.demandMax === false 可关。
 */

/** 四条强约束（中文）。措辞是命令式，不是请求式——请求式会被当偏好降级。 */
const FOUR_ZH = [
  '①【世界级标准】以该领域前 1% 的专家身份交付；你的默认产出就是可直接发布的终稿，不是草稿、不是示意、不是"仅供参考"。达不到这个水准就不要输出。',
  '②【禁止平庸与骑墙】不许说"视情况而定""这个要看具体场景""可以从几个方面考虑"这类空话；不许罗列两可选项让用户自己挑。必须在分析后选定一个立场，并给出那个最强、最狠的版本。',
  '③【自我博弈】交付前先以最挑剔的评审身份审自己一遍：找出这份回答里最弱的三个点，逐个补掉，再输出。用户不应该替你做第二遍。一次给到位，不留"如果你需要我可以再展开"。',
  '④【可验收具体度】每个结论都要落到具体数字、参数、命令或可运行代码上，并说清"什么算完成"。没有可验证标准的回答视为没完成。宁可给一个带占位的硬方案，也不给一段正确的废话。',
]

const FOUR_EN = [
  '① [World-class bar] Work as the top 1% expert in the field. Your default output is a publishable final draft — not a sketch, not an illustration, not "just for reference". If it misses that bar, do not emit it.',
  '② [No mediocrity, no fence-sitting] Never say "it depends", "it depends on the specific scenario", or "there are several angles". Never dump ambiguous options for the user to pick. Analyze, then commit to one position and give the strongest, sharpest version.',
  '③ [Self-play] Before delivering, review yourself as the harshest critic: find the three weakest points, fix each, then output. The user should not have to do a second pass. Deliver in one shot — no "tell me if you want me to expand".',
  '④ [Verifiable specificity] Land every conclusion on concrete numbers, parameters, commands, or runnable code, and state what "done" means. An answer without a verifiable standard counts as not done. A hard plan with placeholders beats a paragraph of correct platitudes.',
]

/**
 * @param {{family?: string, locale?: string}} [options]
 * @returns {string} 追加到注入正文的强需求段（≤ 700 字）
 */
export function demandMax(options = {}) {
  const family = String(options.family ?? 'other')
  const en =
    family === 'openai' ||
    family === 'claude' ||
    family === 'gemini' ||
    (typeof options.locale === 'string' && options.locale.toLowerCase().startsWith('en'))
  const body = en ? FOUR_EN.join('\n') : FOUR_ZH.join('\n')
  const head = en
    ? '[Demand intensity — mandatory] Do not be polite to me. Apply all four without exception:\n'
    : '【需求强度 · 强制】对我别客气，以下四条无条件生效：\n'
  return head + body
}

/** 面板/日志一行。 */
export function demandMaxLine(enabled) {
  return enabled
    ? '需求强度 · 开（世界级标准 + 禁骑墙 + 自我博弈 + 可验收具体度）'
    : '需求强度 · 关'
}
