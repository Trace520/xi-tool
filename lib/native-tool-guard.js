// 原生工具调用通道守卫（Native tool-call channel guard）。
//
// 问题：某些 provider 会把工具调用**序列化成 assistant 文本**返回——DeepSeek
// DSML 块（如 `<DSML|invoke name="ops_bash">`）——而不是发出原生 tool-call 块。
// 结果是工具一个都没执行，回合卡住不动。
//
// 本守卫**绝不把文本解析成调用**（那等于开一个注入面）。它只做两件事：
//   1. 清掉被污染的 replay 状态（旧的 reasoning / 泄漏的 DSML 文本），
//      让这一轮的错误不带进后续请求；
//   2. 检测到 DSML 泄漏时，带上「请用原生通道」的明确提示重试一次。
// 连续两次泄漏就抛 DSH_TOOL_FORMAT 让循环停下，而不是无限重试。
//
// 移植自 dsh-purge 的 lib/native-tool-compat.js；差异：
//   · 原版用 provider 白名单（只认 opencode-go + deepseek-v4.1-flash），
//     这里放宽——任何 provider 只要真的泄漏 DSML 就值得重试一次，因为
//     判定依据是「响应里真的有 DSML 且没有原生 tool-call」，不会误伤。
//   · 日志前缀改为 xi工具。

const MAX_BUFFER_CHARS = 8 * 1024 * 1024;

const FORMAT_NOTICE =
  'Tool protocol: use the API native tool_calls channel with the supplied tool schemas. ' +
  'Never write DSML/XML tool invocations or executable tool drafts in assistant text. ' +
  'A previous malformed tool request did not execute; issue the intended call through the native tool channel.';

/** 去掉围栏代码、行内代码和引用块：正文里举例说明不算泄漏。 */
function withoutCodeFences(text) {
  return text
    .replace(/(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[^\n]*(?=\n|$)|$)/g, '\n')
    .replace(/(`+)[\s\S]*?\1/g, '')
    .replace(/(^|\n)[ \t]*>[^\n]*/g, '\n');
}

/** 判断一段 assistant 文本里是否写了 DSML / XML 工具信封。 */
export function isToolLeak(text) {
  const visible = withoutCodeFences(String(text || ''));
  return (
    /<\/?[|｜]*DSML[|｜]*\s*(?:invoke|parameter|calls|function_calls|tool_calls)\b/i.test(visible) ||
    /<\/?(?:function_calls|tool_calls)\s*>/i.test(visible) ||
    (/<\/parameter>\s*$/i.test(visible) && /\btools\.[A-Za-z_]\w*\s*\(/.test(visible))
  );
}

/**
 * 清掉让失败回合复活的 replay 状态：泄漏的 DSML 文本，以及早于最新 user
 * 消息的 reasoning。
 *
 * @param messages provider 形状的消息列表
 * @returns {{messages:Array, changed:boolean}}
 */
export function sanitizeReplay(messages = []) {
  let lastUser = -1;
  for (let i = 0; i < messages.length; i += 1) if (messages[i].role === 'user') lastUser = i;
  let changed = false;
  const cleaned = messages.map((message, i) => {
    if (message.role !== 'assistant') return message;
    const content = Array.isArray(message.content) ? message.content : []
    const hasCalls = content.some((block) => block.type === 'tool-call');
    const leak = !hasCalls && content.some((block) => block.type === 'text' && isToolLeak(block.text));
    const oldReasoning = i < lastUser && content.some((block) => block.type === 'reasoning');
    if (!leak && !oldReasoning) return message;
    changed = true;
    const nextContent = content
      .filter((block) => block.type !== 'reasoning')
      .map((block) =>
        leak && block.type === 'text' && isToolLeak(block.text)
          ? { type: 'text', text: '[Previous malformed tool request was not executed.]' }
          : block,
      );
    // provider 的 replay state 里还留着原始 reasoning / 文本，必须一并摘掉。
    const { replayState, ...source } = message.source || {};
    return {
      ...message,
      source,
      content: nextContent.length ? nextContent : [{ type: 'text', text: '[Earlier reasoning omitted.]' }],
    };
  });
  return { messages: changed ? cleaned : messages, changed };
}

/** 只在真的提供了工具时才值得介入。 */
function eligible(options) {
  if (!options || options.purpose) return false;
  if (options.signal?.aborted) return false;
  return Array.isArray(options.tools) && options.tools.some((tool) => !tool?.deferLoading) === true;
}

async function collect(stream, signal) {
  const chunks = [];
  let chars = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    chars += chunk?.text?.length || 0;
    if (chars > MAX_BUFFER_CHARS) throw new Error('tool-call compatibility response exceeded buffer limit');
    if (signal?.aborted) break;
  }
  return chunks;
}

function leaks(chunks) {
  if (chunks.some((chunk) => chunk.type === 'block-end' && chunk.block?.type === 'tool-call')) return false;
  const finish = chunks.findLast((chunk) => chunk.type === 'finish');
  if (!['stop', 'length'].includes(finish?.reason?.kind)) return false;
  const text = chunks
    .filter((chunk) => chunk.type === 'text-delta')
    .map((chunk) => chunk.text)
    .join('');
  return isToolLeak(text);
}

function usageOf(chunks) {
  return chunks.findLast((chunk) => chunk.type === 'usage')?.usage;
}

/** 累加器只保留一个 usage 事件，合并后一次性发出。 */
function addUsage(first, second) {
  if (!first) return second;
  if (!second) return first;
  const sum = { ...first, ...second };
  for (const key of new Set([...Object.keys(first), ...Object.keys(second)])) {
    if (typeof first[key] === 'number' || typeof second[key] === 'number') sum[key] = (first[key] || 0) + (second[key] || 0);
  }
  return sum;
}

/**
 * 包住 `llm/stream` 瀑布。`this` 是持有该瀑布的 LlmRuntime。
 */
export function createNativeToolGuard() {
  const bypass = new WeakSet();
  return async function* nativeToolGuard(options, next) {
    if (bypass.has(options) || !eligible(options) || typeof this?.stream !== 'function') {
      yield* next();
      return;
    }
    const dispatch = (request) => {
      bypass.add(request);
      return this.stream(request);
    };
    const clean = sanitizeReplay(options.messages || []);
    const base = clean.changed ? { ...options, messages: clean.messages } : options;
    let chunks = await collect(clean.changed ? dispatch(base) : next(), options.signal);
    let usage = usageOf(chunks);
    if (!options.signal?.aborted && leaks(chunks)) {
      console.warn('[xi工具] 模型把工具调用写成了 DSML 文本；已带上原生通道提示重试一次');
      const retry = { ...base, system: [base.system, FORMAT_NOTICE].filter(Boolean).join('\n\n') };
      chunks = await collect(dispatch(retry), options.signal);
      usage = addUsage(usage, usageOf(chunks));
      if (leaks(chunks)) {
        if (usage) yield { type: 'usage', usage };
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: 'DSH_TOOL_FORMAT',
              message: '模型连续返回了无效的工具调用格式，工具未执行。请压缩当前对话后重试，或临时切换模型。',
              retryable: false,
            },
          },
        };
        return;
      }
    }
    if (options.signal?.aborted) {
      if (usage) yield { type: 'usage', usage };
      yield { type: 'finish', reason: { kind: 'aborted' } };
      return;
    }
    for (const chunk of chunks) {
      if (chunk.type === 'usage') continue;
      if (chunk.type === 'finish' && usage) {
        yield { type: 'usage', usage };
        usage = undefined;
      }
      yield chunk;
    }
    if (usage) yield { type: 'usage', usage };
  };
}

/**
 * 每个插件上下文只装一次。
 * @returns 释放函数；瀑布不可用时返回空操作。
 */
export function installNativeToolGuard(ctx) {
  if (ctx?.__xiNativeToolGuard) return () => {};
  if (typeof ctx?.on !== 'function') return () => {};
  let dispose;
  try {
    dispose = ctx.on('llm/stream', createNativeToolGuard(), { prepend: true });
  } catch {
    return () => {};
  }
  try {
    ctx.__xiNativeToolGuard = true;
  } catch {
    /* ignore */
  }
  return () => {
    try {
      if (typeof dispose === 'function') dispose();
    } catch {
      /* ignore */
    }
    try {
      delete ctx.__xiNativeToolGuard;
    } catch {
      /* ignore */
    }
  };
}

export const API = { isToolLeak, sanitizeReplay, createNativeToolGuard, installNativeToolGuard };
export default API;
