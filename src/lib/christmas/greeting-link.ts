/**
 * 圣诞树祝福链接的纯函数层：解析 URL 参数、清洗名字、拼链接、拼问候语。
 *
 * 为什么用 URL 参数而不是存库：祝福链接要发给**别人**，对方可能没有本机的
 * PouchDB / 同步组数据，只有一条 URL 是确定能带过去的。所以名字只进 `?to=`，
 * 页面打开即可读，不依赖任何后端。
 */

/** 链接里承载名字的参数名（`apps/christmas-tree/index.html?to=张三`） */
export const GREETING_PARAM = 'to'

/** 名字最大长度：飘带画布放得下、也挡不住恶作剧式的超长串 */
export const MAX_NAME_LENGTH = 20

/**
 * 清洗用户输入的名字：控制字符与尖括号换成空格（画布与 DOM 都不接 HTML），
 * 折叠连续空白，去掉首尾空白，再按最大长度截断。
 */
export function normalizeName(raw: string): string {
  const cleaned = Array.from(raw ?? '')
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0
      // 控制字符（含换行/制表）与尖括号一律换成空格
      return code < 0x20 || code === 0x7f || ch === '<' || ch === '>' ? ' ' : ch
    })
    .join('')
  return cleaned.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH).trim()
}

/** 从 `location.search` 读名字；没有该参数、或清洗后为空，一律返回 null */
export function parseGreetingName(search: string): string | null {
  const query = search.startsWith('?') ? search.slice(1) : search
  if (!query) return null
  let raw: string | null = null
  try {
    raw = new URLSearchParams(query).get(GREETING_PARAM)
  } catch {
    return null
  }
  const name = normalizeName(raw ?? '')
  return name || null
}

/**
 * 生成祝福链接：保留当前页面地址（可能部署在子目录），只替换 `to` 参数。
 * 清掉 hash，避免上一个查看的锚点被一起带出去；名字为空时删掉该参数。
 */
export function buildGreetingUrl(pageUrl: string, name: string): string {
  const url = new URL(pageUrl)
  const clean = normalizeName(name)
  if (clean) url.searchParams.set(GREETING_PARAM, clean)
  else url.searchParams.delete(GREETING_PARAM)
  url.hash = ''
  return url.toString()
}

/** 树上飘带与页面标题共用的问候语；没名字时只写「圣诞快乐」 */
export function greetingText(name: string): string {
  const clean = normalizeName(name)
  return clean ? `${clean} 圣诞快乐` : '圣诞快乐'
}
