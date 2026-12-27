/**
 * 「剪贴板里是不是一份股票导入内容」的嗅探器（纯函数）。
 *
 * 用途：导入面板打开时读一次剪贴板，若是股票清单就提示用户「要不要填入」，
 * 而不是让用户先复制、再切回来、再粘到 textarea 三次。
 *
 * 纪律（对齐 my-skills/data-import）：
 *  - **复用同一个校验器**（`parseStocksImport`），不为剪贴板另写一套解析；
 *  - **只做提示，不自动落库**：返回命中信息即可，填不填、导不导都由用户点；
 *  - **宁可漏判不要误判**：纯文本每一行都必须以能认出的代码开头，否则当普通文本忽略。
 */
import { parseStockRef } from './stocks-model'
import { parseStocksImport } from './stocks-import'

export interface ClipboardSniff {
  /** json=stocks-import/v1 的 JSON；text=一行一只的代码清单 */
  kind: 'json' | 'text'
  /** 能解析出的股票只数 */
  count: number
  /** 前几只的名字/代码，用于提示文案 */
  names: string[]
  /** 内容里显式要求删除的只数 */
  remove: number
}

/** 超过这个体积基本不是自选清单（剪贴板里可能是整篇文档） */
const MAX_CHARS = 20000
/** 纯文本清单的行数上限，防止把长日志当清单 */
const MAX_LINES = 300

export function sniffStocksClipboard(text: string): ClipboardSniff | null {
  const raw = String(text ?? '').trim()
  if (!raw || raw.length > MAX_CHARS) return null

  const looksJson = raw.startsWith('{') || raw.startsWith('[')
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.split('#')[0].trim())
    .filter(Boolean)

  if (!looksJson) {
    if (lines.length === 0 || lines.length > MAX_LINES) return null
    // 先按行粗筛：每行第一个 token 必须是个能认出的代码，避免把散文/日志当清单
    for (const line of lines) {
      const token = line.split(/[\s,，、\t]+/).filter(Boolean)[0] ?? ''
      if (!parseStockRef(token).ok) return null
    }
  }

  const result = parseStocksImport(raw)
  if (!result.ok) return null
  if (result.items.length === 0 && result.remove.length === 0) return null

  return {
    kind: looksJson ? 'json' : 'text',
    count: result.items.length,
    names: result.items.slice(0, 4).map((item) => item.name || item.code),
    remove: result.remove.length,
  }
}
