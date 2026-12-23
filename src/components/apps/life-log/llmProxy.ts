/**
 * LifeLog 账单识别代理：经自有 CORS 转发网关调用 FreeLLMAPI（OpenAI 兼容），
 * 把菜单 / 账单照片或文字解析为可导入的点菜记录（DishOrder 契约）。
 *
 * 边界与容错（对齐 FreeLLMAPI 接入约定）：
 *  - 浏览器不能直连上游（无 CORS），必须经自建 CORS 转发；代理地址可在页面设置里改，
 *    默认指向 tencent-225 上的 `/proxy/llm`。密钥只留在服务器端，前端不持有、不打印。
 *  - 模型链：纯文字首选 `qwen3.8-flash-next`；有图片时改走视觉链（网关里真正支持
 *    image_url 的模型，实测 `qwen2.5-vl-72b`、`gemini-3.5-flash-lite` 可用）。
 *    429（额度）立刻换下一个，不在同一模型原地重试；
 *    502/503/上游抖动/超时按 2s → 5s → 10s 退避重试，最多 3 次。
 *  - 不假设 function calling / JSON schema；结构化靠提示词约束 + 本地宽松解析 + 归一化校验。
 *  - `reasoning_content` 是思考过程，不得当正文；正文为空但有思考内容时判定为「只吐思考」，换模型。
 *  - 解析复用 dish-order 的 `parseImportText` / `normalizeOrder`，校验口径与点菜助手一致。
 */
import {
  AI_PROMPT,
  normalizeOrder,
  parseImportText,
  type DishOrder,
} from '@/components/apps/dish-order/format'

const PROXY_KEY = 'onenav:life-log:proxy'
/** CORS 转发端点（Caddy 路由 → freellmapi:3001），密钥在服务端注入 */
const DEFAULT_PROXY = 'https://tencent-225.weijia.net.eu.org/proxy/llm'

/** 纯文字模型链（实测口径，额度/上游状态会变，遇 429/503 按顺序换） */
const MODEL_CHAIN = ['qwen3.8-flash-next', 'llama-3.2-3b-instruct', 'mistral-small-3.1-24b']

/**
 * 视觉模型链：图片必须走这里。网关对 text-only 模型配图片会直接 422，
 * 所以要显式点名支持 vision 的模型；实测 `gemini-3.5-flash-lite` 对中文小票识别最准，
 * `qwen2.5-vl-72b` 次之（额度易被打满），glm-4.6v / llama-3.2-vision 只作弱兜底（常 429）。
 */
const VISION_MODEL_CHAIN = ['gemini-3.5-flash-lite', 'qwen2.5-vl-72b', 'glm-4.6v-flash', 'llama-3.2-11b-vision']

/** 单次请求超时（免费池偶尔单次要 40s 以上） */
const REQUEST_TIMEOUT_MS = 90_000
/** 502/503/抖动/超时退避间隔（秒） */
const RETRY_BACKOFF = [2, 5, 10]
/** 同一模型在抖动类错误上的最大重试次数 */
const MAX_JITTER_RETRY = 3

export function getProxyUrl(): string {
  try {
    const v = localStorage.getItem(PROXY_KEY)
    return v && v.trim() ? v.trim() : DEFAULT_PROXY
  } catch {
    return DEFAULT_PROXY
  }
}

export function setProxyUrl(url: string): void {
  try {
    if (url && url.trim()) localStorage.setItem(PROXY_KEY, url.trim())
    else localStorage.removeItem(PROXY_KEY)
  } catch {
    // localStorage 不可用时忽略
  }
}

interface ChatMessage {
  role: 'system' | 'user'
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>
  error?: { message?: string; code?: string }
}

function isRateLimited(status: number, body: any): boolean {
  if (status === 429) return true
  const code = String(body?.error?.code ?? '').toLowerCase()
  return code === 'rate_limit_exceeded' || code === 'key_quota'
}

function isJitter(status: number, body: any): boolean {
  if (status === 502 || status === 503) return true
  const msg = String(body?.error?.message ?? '').toLowerCase()
  return /upstream|connect error|disconnect|reset|provider error/i.test(msg)
}

function buildUserContent(text: string, imageDataUrl?: string): ChatMessage['content'] {
  if (!imageDataUrl) return text
  const parts: ChatMessage['content'] = [
    { type: 'text', text: text || '请识别这张账单 / 菜单照片。' },
    { type: 'image_url', image_url: { url: imageDataUrl } },
  ]
  return parts
}

async function callOneModel(model: string, messages: ChatMessage[]): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(getProxyUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, max_tokens: 1024, temperature: 0.2, stream: false }),
      signal: controller.signal,
    })
    let body: ChatCompletionResponse = {}
    try {
      body = await res.json()
    } catch {
      body = {}
    }
    if (!res.ok) {
      const err = new Error(`上游返回 ${res.status}`) as Error & { status?: number; rateLimited?: boolean; jitter?: boolean }
      err.status = res.status
      err.rateLimited = isRateLimited(res.status, body)
      err.jitter = isJitter(res.status, body)
      throw err
    }
    const message = body.choices?.[0]?.message
    const content = (message?.content ?? '').trim()
    // 只吐思考：有 reasoning_content 但正文为空 → 换模型
    if (!content && message?.reasoning_content) {
      throw new Error('模型只返回思考过程，未给出 JSON')
    }
    if (!content) throw new Error('上游返回空正文')
    return content
  } finally {
    clearTimeout(timer)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 调用模型链识别账单。返回归一化后的点菜记录与温和警告；全部模型失败时抛错。
 */
export async function recognizeBill(input: { text?: string; imageDataUrl?: string }): Promise<{
  orders: DishOrder[]
  warnings: string[]
}> {
  const text = (input.text ?? '').trim()
  if (!text && !input.imageDataUrl) throw new Error('请先上传账单照片，或粘贴账单文字')

  const messages: ChatMessage[] = [
    { role: 'system', content: AI_PROMPT },
    { role: 'user', content: buildUserContent(text, input.imageDataUrl) },
  ]

  let lastError: unknown = null
  // 有图 → 视觉链；纯文字 → 文字链（网关不支持给 text-only 模型配图片）
  const chain = input.imageDataUrl ? VISION_MODEL_CHAIN : MODEL_CHAIN

  for (const model of chain) {
    let jitterAttempt = 0
    // 抖动类错误在同一模型上退避重试；429 直接跳出模型链换模型
    while (jitterAttempt <= MAX_JITTER_RETRY) {
      try {
        const content = await callOneModel(model, messages)
        return parseRecognizedContent(content)
      } catch (e: any) {
        lastError = e
        if (e?.rateLimited) break // 换模型
        if (e?.jitter && jitterAttempt < MAX_JITTER_RETRY) {
          await sleep(RETRY_BACKOFF[Math.min(jitterAttempt, RETRY_BACKOFF.length - 1)] * 1000)
          jitterAttempt++
          continue
        }
        break // 其余错误（含解析失败）换下一个模型
      }
    }
  }

  const reason = lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(`网关当前不可用：${reason}`)
}

/** 宽松解析 + 归一化校验；全部记录不合格时抛错。 */
function parseRecognizedContent(content: string): { orders: DishOrder[]; warnings: string[] } {
  const raws = parseImportText(content)
  if (raws.length === 0) throw new Error('未从返回内容中解析出 JSON')

  const orders: DishOrder[] = []
  const warnings: string[] = []
  let skipped = 0

  for (const raw of raws) {
    const res = normalizeOrder(raw)
    if (res.ok) {
      orders.push(res.order)
      warnings.push(...res.warnings)
    } else {
      skipped++
      warnings.push(res.error)
    }
  }

  if (orders.length === 0) {
    throw new Error('识别结果未通过校验：' + warnings.join('；'))
  }
  if (skipped > 0) warnings.push(`已跳过 ${skipped} 条不合格记录`)
  return { orders, warnings }
}
