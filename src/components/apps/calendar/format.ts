/**
 * 在线日历「粘贴导入」格式：宽松解析、归一化、去重指纹、示例与 Agent 提示词。
 *
 * 设计口径与点菜助手 `dish-order/format.ts` 一致：
 *  - 「导入格式」宽松：缺省字段自动补、常见别名/中文日期/ISO 时间都接受；
 *  - 「入库格式」严格：归一化成 CalendarEventInput，交给 calendar-store.putEvent 写入；
 *  - Agent 提示词、示例与校验共用本模块的定义，避免格式改了提示词没跟上。
 *
 * 本模块不依赖浏览器 API（除 new Date），可直接单测。
 */
import { normalizeDateKey, pad2, todayKey } from '@/lib/calendar-date'
import { CALENDAR_CATEGORIES, categoryMeta } from '@/lib/calendar-model'
import type { CalendarEventInput } from '@/lib/calendar-store'

// ───────────────────────────────────────────────────────────
// 类型
// ───────────────────────────────────────────────────────────

/** 导入时允许缺省的宽松事件形态（键名大小写不敏感，见 ALIASES） */
export type RawCalendarEvent = Record<string, unknown>

export interface NormalizeOk {
  ok: true
  /** 可直接传给 putEvent 的事件（不含 id/createdAt/updatedAt） */
  event: CalendarEventInput
  /** 不阻断导入的温和提示 */
  warnings: string[]
}
export interface NormalizeErr {
  ok: false
  error: string
}
export type NormalizeResult = NormalizeOk | NormalizeErr

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 字段别名：Agent 常把 title 写成 name/summary，把 date 写成 startDate 等 */
const ALIASES = {
  date: ['date', 'day', 'startdate', '日期', '开始日期'],
  title: ['title', 'name', 'summary', 'subject', 'event', '标题', '主题', '事件'],
  body: ['body', 'description', 'content', 'note', 'notes', 'remark', '内容', '备注', '描述', '详情'],
  allDay: ['allday', 'isallday', '全天'],
  startTime: ['starttime', 'start', 'begin', 'begintime', 'from', '开始时间', '开始'],
  endTime: ['endtime', 'end', 'finish', 'finishtime', 'to', '结束时间', '结束'],
  category: ['category', 'type', 'tag', '分类', '类别'],
} as const

function lowerMap(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) out[k.trim().toLowerCase()] = v
  return out
}

function pick(map: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const k of keys) {
    const v = map[k]
    if (v !== undefined && v !== null && String(v).trim() !== '') return v
  }
  return undefined
}

function asString(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return ''
}

// ───────────────────────────────────────────────────────────
// 日期 / 时间 / 分类归一化
// ───────────────────────────────────────────────────────────

/** 接受 YYYY-MM-DD、YYYY/M/D、YYYY年M月D日、ISO datetime（取日期部分） */
export function asDateKey(v: unknown): string | null {
  const s = asString(v)
  if (!s) return null
  const patterns = [
    /^(\d{4})-(\d{1,2})-(\d{1,2})/,
    /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})/,
    /^(\d{4})年(\d{1,2})月(\d{1,2})日?/,
  ]
  for (const re of patterns) {
    const m = re.exec(s)
    if (!m) continue
    const key = `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`
    return normalizeDateKey(key)
  }
  return null
}

/** 先读 date 别名；缺失时从 startTime/endTime 的 ISO datetime 里取日期部分 */
export function dateKeyFromAny(map: Record<string, unknown>): string | null {
  const direct = asDateKey(pick(map, ALIASES.date))
  if (direct) return direct
  for (const key of [...ALIASES.startTime, ...ALIASES.endTime]) {
    const found = asDateKey(map[key])
    if (found) return found
  }
  return null
}

function validClock(hour: number, minute: number): string | null {
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return `${pad2(hour)}:${pad2(minute)}`
}

/** 接受 HH:MM、H:MM、HH:MM:SS、ISO datetime 的时间部分、上午/下午 9:30、am/pm */
export function asClock(v: unknown): string | null {
  const s = asString(v)
  if (!s) return null
  const iso = /^\d{4}-\d{2}-\d{2}[T\s](\d{1,2}):(\d{2})(?::\d{2})?/.exec(s)
  if (iso) return validClock(Number(iso[1]), Number(iso[2]))
  const m = /^(上午|早上|中午|下午|晚上)?\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(s)
  if (!m) return null
  let hour = Number(m[2])
  const marker = `${m[1] ?? ''}${m[4] ?? ''}`.toLowerCase()
  if (/下午|晚上|pm/.test(marker) && hour < 12) hour += 12
  if (/上午|早上|am/.test(marker) && hour === 12) hour = 0
  return validClock(hour, Number(m[3]))
}

/** startTime 写成「09:30-10:30」时拆成起止两个时刻 */
export function splitClockRange(v: unknown): { start: string | null; end: string | null } {
  const s = asString(v)
  const m = /^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—~～]\s*(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(s)
  if (!m) return { start: asClock(v), end: null }
  return { start: asClock(m[1]), end: asClock(m[2]) }
}

function asBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  const s = asString(v).toLowerCase()
  if (['true', '1', 'yes', '是', '全天', 'allday'].includes(s)) return true
  if (['false', '0', 'no', '否'].includes(s)) return false
  return undefined
}

const CATEGORY_ALIASES: Record<string, string> = {
  meeting: 'work', 会议: 'work', 办公: 'work', 任务: 'work',
  个人: 'life', 家庭: 'life', 生活记录: 'life',
  备忘: 'note', 日记: 'note', 笔记: 'note', 记录: 'note',
  杂项: 'other', 其它: 'other', 其他: 'other',
}

/** 分类白名单 + 常见同义词；未知分类归为 note 并给出提示，不编造新分类 */
export function asCategory(v: unknown): { id: string; warning?: string } {
  const s = asString(v).toLowerCase()
  if (!s) return { id: 'note' }
  const hit = CALENDAR_CATEGORIES.find((c) => c.id === s || c.label === s)
  if (hit) return { id: hit.id }
  const alias = CATEGORY_ALIASES[s]
  if (alias) return { id: alias }
  return { id: 'note', warning: `未知分类「${asString(v)}」，已归为「记录」` }
}

// ───────────────────────────────────────────────────────────
// 归一化（导入格式 → 入库格式）
// ───────────────────────────────────────────────────────────

/**
 * 一条宽松事件 → CalendarEventInput。
 *  - date 缺失用今天；非法日期直接报错（保证 cal:<date> 文档 id 前缀有效）；
 *  - title 必填；
 *  - 时间/全天/分类缺省都按应用既有语义补齐，不编造内容；
 *  - color 忽略导入值，统一按分类色板生成（与手填一致）。
 */
export function normalizeImportedEvent(raw: unknown): NormalizeResult {
  if (!isObject(raw)) return { ok: false, error: '事件不是 JSON 对象' }
  const map = lowerMap(raw)
  const warnings: string[] = []

  const rawDate = pick(map, ALIASES.date)
  if (rawDate !== undefined && !asDateKey(rawDate)) {
    return { ok: false, error: `日期无效：${asString(rawDate)}（应为 YYYY-MM-DD）` }
  }
  const givenDate = dateKeyFromAny(map)
  const date = givenDate ?? todayKey()
  if (!normalizeDateKey(date)) return { ok: false, error: `日期无效：${asString(rawDate)}` }
  if (!givenDate) warnings.push('缺少日期，已用今天')

  const titleRaw = asString(pick(map, ALIASES.title))
  if (!titleRaw) return { ok: false, error: '缺少标题 title' }
  const title = titleRaw.slice(0, 200)

  const allDay = asBool(pick(map, ALIASES.allDay)) ?? false
  let startTime = ''
  let endTime = ''
  if (!allDay) {
    const range = splitClockRange(pick(map, ALIASES.startTime))
    startTime = range.start ?? ''
    const endRaw = pick(map, ALIASES.endTime)
    endTime = range.end ?? asClock(endRaw) ?? ''
    if (pick(map, ALIASES.startTime) && !startTime) warnings.push('开始时间无法识别，已留空')
    if (endRaw && !endTime) warnings.push('结束时间无法识别，已留空')
    if (startTime && endTime && endTime < startTime) warnings.push('结束时间早于开始时间（可能跨天），已原样保留')
  }

  const category = asCategory(pick(map, ALIASES.category))
  if (category.warning) warnings.push(category.warning)

  const body = asString(pick(map, ALIASES.body)).slice(0, 10000)

  const event: CalendarEventInput = {
    date,
    title,
    body,
    allDay,
    startTime,
    endTime,
    category: category.id,
    color: categoryMeta(category.id).color,
  }
  return { ok: true, event, warnings }
}

/** 去重指纹：日期 + 标题 + 起时 + 正文（不含 id/分类色，编辑分类不算新事件） */
export function eventFingerprint(event: Pick<CalendarEventInput, 'date' | 'title' | 'allDay' | 'startTime' | 'body'>): string {
  return [event.date, event.title.trim(), event.allDay ? 'all-day' : event.startTime, event.body.trim()].join('\u0000')
}

// ───────────────────────────────────────────────────────────
// 粘贴文本解析
// ───────────────────────────────────────────────────────────

/** 去掉 AI 常输出的 Markdown 代码围栏；围栏外有说明文字时截取首个 {/[ 到最后一个 }/] */
function stripCodeFence(text: string): string {
  let s = text.trim()
  s = s.replace(/^\s*```(?:json|JSON)?\s*\r?\n?/, '').replace(/\r?\n?```\s*$/, '')
  if (!/^[[{]/.test(s)) {
    const start = s.search(/[[{]/)
    const end = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'))
    if (start >= 0 && end > start) s = s.slice(start, end + 1)
  }
  return s.trim()
}

/** 文本行格式：日期 | 时间（可空/全天/HH:MM-HH:MM） | 标题 | 分类（可空） | 内容（可空） */
export function parseTextLines(lines: string[]): RawCalendarEvent[] | null {
  const rows: RawCalendarEvent[] = []
  for (const line of lines) {
    if (!/[|\t]/.test(line)) return null
    const cells = line.split(/\s*[|]\s*|\t+/).map((c) => c.trim())
    const date = asDateKey(cells[0])
    if (!date) return null
    const raw: RawCalendarEvent = { date }
    const time = cells[1] ?? ''
    if (time && /全天|allday/i.test(time)) {
      raw.allDay = true
    } else if (time) {
      const range = splitClockRange(time)
      raw.startTime = range.start ?? time
      if (range.end) raw.endTime = range.end
    }
    const title = cells[2] ?? ''
    if (!title) return null
    raw.title = title
    if (cells[3]) raw.category = cells[3]
    if (cells[4]) raw.body = cells.slice(4).join(' | ')
    rows.push(raw)
  }
  return rows.length ? rows : null
}

/**
 * 把粘贴内容解析为宽松事件数组，支持：
 *  1. 单个对象 / 对象数组 / { "events": [...] } 包装（也认 items/data/事件）；
 *  2. 每行一个 JSON（NDJSON，AI 有时这样输出）；
 *  3. 每行一条的「日期 | 时间 | 标题 | 分类 | 内容」文本；
 *  4. 前后带 ```json 代码围栏或零碎说明文字。
 */
export function parseImportText(text: string): unknown[] {
  const s = stripCodeFence(text)
  if (!s) return []
  try {
    const v: unknown = JSON.parse(s)
    if (Array.isArray(v)) return v
    if (isObject(v)) {
      const wrapped = ['events', 'items', 'data', '事件', '日历事件']
        .map((k) => v[k])
        .find((candidate) => Array.isArray(candidate))
      return (wrapped as unknown[]) ?? [v]
    }
  } catch {
    // 落到逐行解析
  }
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length > 0) {
    try {
      const objs = lines.map((line) => JSON.parse(line) as unknown)
      const flat = objs.flatMap((o) => (Array.isArray(o) ? o : [o]))
      if (flat.length > 0 && flat.every(isObject)) return flat
    } catch {
      // 落到文本行解析
    }
    const rows = parseTextLines(lines)
    if (rows) return rows
  }
  throw new Error('无法解析：请粘贴 JSON（对象/数组/每行一条），或「日期 | 时间 | 标题 | 分类 | 内容」每行一条的文本')
}

// ───────────────────────────────────────────────────────────
// 示例与 Agent 提示词（与上面的校验口径一致，单一来源）
// ───────────────────────────────────────────────────────────

function dateAfterToday(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 示例始终相对今天生成，避免固定日期过期 */
export const SAMPLE_EVENTS: RawCalendarEvent[] = [
  {
    date: dateAfterToday(0),
    title: '项目周会',
    startTime: '09:30',
    endTime: '10:30',
    category: 'work',
    body: '确认时间线视图与粘贴导入的验收标准',
  },
  { date: dateAfterToday(1), title: '年度体检', allDay: true, category: 'life', body: '空腹，带医保卡' },
  { date: dateAfterToday(3), title: '读书笔记', category: 'note', body: '《设计数据密集型应用》第 6 章' },
]

export const SAMPLE_IMPORT_TEXT = JSON.stringify({ events: SAMPLE_EVENTS }, null, 2)

/**
 * 一键复制给其他 AI Agent 的提示词：把任意资料（会议通知、聊天记录、行程清单、邮件…）
 * 转成日历应用可直接粘贴导入的 JSON。
 */
export const CALENDAR_AI_PROMPT = `你是「日历事件整理助手」。我会给你一段资料（会议通知、聊天记录、邮件、行程清单、通知公告、网页内容等），请把其中的日程/事件/待记事项整理成**可直接导入 OneNav 在线日历的 JSON**。

## 硬性要求
1. 只输出 JSON 本身，不要任何解释文字、不要 Markdown 代码块标记（不要三反引号），不要前后缀说明。
2. 输出一个对象数组，或形如 { "events": [ ... ] } 的对象；一条事件一个对象，不要把多条事件合并成一段文字。
3. 绝不编造：资料里没有的信息就不要填该字段（不要输出 null、不要写"未知"）。时间不确定就不要填 startTime/endTime，日期不确定就不要输出这条事件。
4. 相对日期要换算成绝对日期。今天的日期是 ${todayKey()}（本地时区，YYYY-MM-DD）；「明天」「下周三」「12 月 5 日」等都要换算成 YYYY-MM-DD。资料里完全没有日期基准的事件，日期填 ${todayKey()}。
5. 时间一律 24 小时制 HH:MM（如 09:30、18:00），不要秒、不要时区后缀；「下午 3 点」写成 15:00。全天事件填 allDay: true，且不要填 startTime/endTime。
6. 不支持重复规则：资料里写「每周一 10:00」这类重复日程时，按具体日期逐条展开（最多 12 条），不要输出 RRULE、repeat、cron 之类字段。
7. 不要输出 id、color、createdAt、updatedAt、source 等内部字段；日期只写 YYYY-MM-DD。

## 字段说明
- date：字符串，YYYY-MM-DD（必填）。
- title：字符串，事件标题（必填），保留资料里的原始说法，不要翻译或扩写。
- startTime / endTime：字符串，HH:MM，可选；只有开始时间就只填 startTime。
- allDay：布尔，可选，默认 false；全天/整天事件填 true。
- category：只能是 work（工作）、life（生活）、note（记录）、other（其他）之一；判断不了就不填。
- body：字符串，可选；放地点、参与人、链接、备注等细节，原文照录，不要总结改写。

## 输出示例（照这个结构输出，日期请按实际资料换算）
${SAMPLE_IMPORT_TEXT}

现在请把下面这段资料整理成日历导入 JSON：
`
