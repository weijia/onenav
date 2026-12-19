/**
 * 电子冰箱的数据模型（纯函数，无 IO / 无 React）。
 *
 * 约定：
 *  - 一条食物条目 = 一个 `FridgeItem`，`status` 区分「待放入」与「已放入」；
 *  - 保质期优先用条目自带的 `expiresAt`（Agent 或用户给的），缺失时按
 *    `CATEGORY_DEFAULT_DAYS` 的品类默认天数 + 所在间室兜底计算；
 *  - 去重键 = 名称（去空白、统一小写）+ 间室，用于导入合并与页面上避免重复摆放；
 *  - 模块里不碰存储，存储/同步由页面层决定（见 docs/apps-design.md §7）。
 */

/** 食物品类（内置默认保质期按这个维度查表） */
export type FridgeCategory =
  | 'vegetable'
  | 'fruit'
  | 'dairy'
  | 'meat'
  | 'frozen'
  | 'cooked'
  | 'egg'
  | 'drink'
  | 'sauce'
  | 'other'

/** 间室：冷藏 / 冷冻 / 果蔬抽屉 */
export type FridgeZone = 'cold' | 'freezer' | 'crisper'

/** 条目状态：待放入（订单刚导入）/ 已放入冰箱 */
export type FridgeStatus = 'pending' | 'in'

export interface FridgeItem {
  id: string
  /** 显示名称，例如「鲜牛奶」 */
  name: string
  category: FridgeCategory
  zone: FridgeZone
  status: FridgeStatus
  /** 数量，> 0 */
  qty: number
  /** 单位，例如「盒」「斤」「份」 */
  unit: string
  /** 放入时间（ISO，本地语义） */
  addedAt: string
  /** 到期日（YYYY-MM-DD）；null 表示按品类默认天数实时算 */
  expiresAt: string | null
  /** 来源说明，例如「手动」「订单截图」 */
  source?: string
  /** 关联订单 id（orders[] 里的 id） */
  orderRef?: string
  note?: string
}

export interface FridgeOrderItem {
  name: string
  qty: number
  unit: string
  category: FridgeCategory
}

export interface FridgeOrder {
  id: string
  /** 来源，例如「盒马」「叮咚」 */
  source: string
  /** 下单时间（ISO 或 YYYY-MM-DD） */
  orderedAt: string
  ref?: string
  items: FridgeOrderItem[]
}

export interface FridgeState {
  version: 1
  items: FridgeItem[]
  orders: FridgeOrder[]
  updatedAt: string
}

export const FRIDGE_ZONES: { id: FridgeZone; label: string; hint: string }[] = [
  { id: 'cold', label: '冷藏室', hint: '日常取用：乳品、熟食、饮料' },
  { id: 'crisper', label: '果蔬抽屉', hint: '蔬菜水果，湿度高' },
  { id: 'freezer', label: '冷冻室', hint: '长期存放：肉类、速冻食品' },
]

export const CATEGORY_LABELS: Record<FridgeCategory, string> = {
  vegetable: '蔬菜',
  fruit: '水果',
  dairy: '乳品',
  meat: '肉类',
  frozen: '冷冻食品',
  cooked: '熟食',
  egg: '蛋类',
  drink: '饮料',
  sauce: '调料',
  other: '其他',
}

/** 各品类的默认保质期（冷藏口径，单位天） */
export const CATEGORY_DEFAULT_DAYS: Record<FridgeCategory, number> = {
  vegetable: 7,
  fruit: 7,
  dairy: 10,
  meat: 3,
  frozen: 90,
  cooked: 3,
  egg: 30,
  drink: 30,
  sauce: 180,
  other: 7,
}

/** 中文/英文/常见别名 → 品类，认不出就归 other */
const CATEGORY_ALIASES: Record<string, FridgeCategory> = {
  蔬菜: 'vegetable',
  青菜: 'vegetable',
  水果: 'fruit',
  乳品: 'dairy',
  牛奶: 'dairy',
  酸奶: 'dairy',
  肉类: 'meat',
  猪肉: 'meat',
  牛肉: 'meat',
  鸡肉: 'meat',
  冷冻: 'frozen',
  速冻: 'frozen',
  熟食: 'cooked',
  剩菜: 'cooked',
  蛋: 'egg',
  鸡蛋: 'egg',
  饮料: 'drink',
  果汁: 'drink',
  调料: 'sauce',
}

export function normalizeCategory(raw: unknown): FridgeCategory {
  if (typeof raw !== 'string') return 'other'
  const key = raw.trim().toLowerCase()
  if (!key) return 'other'
  if ((CATEGORY_LABELS as Record<string, string>)[key]) return key as FridgeCategory
  return CATEGORY_ALIASES[key] ?? CATEGORY_ALIASES[raw.trim()] ?? 'other'
}

export function normalizeZone(raw: unknown, category: FridgeCategory = 'other'): FridgeZone {
  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase()
    if (key === 'cold' || key === '冷藏' || key === '冷藏室') return 'cold'
    if (key === 'freezer' || key === '冷冻' || key === '冷冻室') return 'freezer'
    if (key === 'crisper' || key === '果蔬' || key === '果蔬抽屉') return 'crisper'
  }
  // 未指定时按品类给个合理缺省：冷冻食品进冷冻室，果蔬进抽屉，其余冷藏
  if (category === 'frozen') return 'freezer'
  if (category === 'vegetable' || category === 'fruit') return 'crisper'
  return 'cold'
}

/** 去重键：名称规范化 + 间室 */
export function dedupeKey(name: string, zone: FridgeZone): string {
  return `${name.trim().replace(/\s+/g, '').toLowerCase()}|${zone}`
}

/** 生成条目 id（优先 crypto.randomUUID，老浏览器退回时间戳 + 随机） */
export function createId(prefix = 'f'): string {
  const cryptoObj = typeof crypto !== 'undefined' ? crypto : undefined
  if (cryptoObj?.randomUUID) return `${prefix}_${cryptoObj.randomUUID()}`
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/** 今天的本地日期 YYYY-MM-DD */
export function todayISO(now: Date = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 把 YYYY-MM-DD 加 n 天，返回 YYYY-MM-DD（按本地日期算，避免时区漂移） */
export function addDays(dateISO: string, days: number): string {
  const [y, m, d] = dateISO.split('-').map((x) => Number.parseInt(x, 10))
  if (!y || !m || !d) return dateISO
  const dt = new Date(y, m - 1, d)
  dt.setDate(dt.getDate() + days)
  const yy = dt.getFullYear()
  const mm = String(dt.getMonth() + 1).padStart(2, '0')
  const dd = String(dt.getDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

/** 品类 + 间室 → 默认保质期天数 */
export function defaultShelfDays(category: FridgeCategory, zone: FridgeZone): number {
  const base = CATEGORY_DEFAULT_DAYS[category] ?? CATEGORY_DEFAULT_DAYS.other
  if (zone === 'freezer' && category !== 'frozen') return Math.max(base, 60)
  return base
}

/** 条目的到期日：自带 expiresAt 优先，否则「放入日 + 默认天数」 */
export function expiryOf(item: Pick<FridgeItem, 'addedAt' | 'expiresAt' | 'category' | 'zone'>, now: Date = new Date()): string {
  if (item.expiresAt) return item.expiresAt
  const addedDate = (item.addedAt || todayISO(now)).slice(0, 10)
  return addDays(addedDate, defaultShelfDays(item.category, item.zone))
}

/** 剩余天数：正数=还剩几天，0=今天到期，负数=过期了几天 */
export function daysLeft(expiresAt: string, now: Date = new Date()): number {
  const [y, m, d] = expiresAt.split('-').map((x) => Number.parseInt(x, 10))
  if (!y || !m || !d) return 0
  const exp = new Date(y, m - 1, d)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((exp.getTime() - today.getTime()) / 86400000)
}

export type ExpiryLevel = 'ok' | 'soon' | 'today' | 'over'

/** 到期徽标等级：soon = 3 天内 */
export function expiryLevel(expiresAt: string, now: Date = new Date()): ExpiryLevel {
  const left = daysLeft(expiresAt, now)
  if (left < 0) return 'over'
  if (left === 0) return 'today'
  if (left <= 3) return 'soon'
  return 'ok'
}

/** 空状态 */
export function emptyFridgeState(now: Date = new Date()): FridgeState {
  return { version: 1, items: [], orders: [], updatedAt: now.toISOString() }
}
