/**
 * 「剪贴板里是不是一份冰箱导入内容」的嗅探器（纯函数）。
 *
 * 用途：导入面板打开时读一次剪贴板，若是 fridge-import/v1 的 JSON 就提示用户
 * 「要不要填入」，省掉「复制 → 切回页面 → 粘贴」三步。
 *
 * 纪律（对齐 my-skills/data-import 与关注股票的 `stocks-clipboard.ts`）：
 *  - **复用同一个校验器**（`parseFridgeImport`），不为剪贴板另写一套解析；
 *  - **只做提示，不自动落库**：填不填、导不导都由用户点；
 *  - **宁可漏判不要误判**：只认 `{` 开头且能完整通过校验的 JSON，
 *    剪贴板里常见的散文、聊天记录、别的应用的 JSON 一律当普通文本忽略。
 */
import { parseFridgeImport } from './fridge-import'

export interface FridgeClipboardSniff {
  kind: 'json'
  /** 条目总数（含订单派生出来的） */
  items: number
  /** 订单数 */
  orders: number
  /** 前几条名字，用于提示文案 */
  names: string[]
}

/** 超过这个体积基本不是一张小票/一份清单（剪贴板里可能是整篇文档） */
const MAX_CHARS = 200_000

export function sniffFridgeClipboard(text: string, now: Date = new Date()): FridgeClipboardSniff | null {
  const raw = String(text ?? '').trim()
  if (!raw || raw.length > MAX_CHARS) return null
  // 冰箱只有 JSON 一种格式，不认「一行一条」的纯文本清单，避免把购物聊天记录当导入内容
  if (!raw.startsWith('{')) return null

  const result = parseFridgeImport(raw, now)
  if (!result.ok) return null
  if (result.items.length === 0 && result.orders.length === 0) return null

  return {
    kind: 'json',
    items: result.items.length,
    orders: result.orders.length,
    names: result.items.slice(0, 4).map((item) => item.name),
  }
}
