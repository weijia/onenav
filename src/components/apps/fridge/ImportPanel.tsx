/**
 * 冰箱「导入」面板：粘贴 / 选文件 → 校验预览 → 选覆盖或跳过 → 落库；并提供「复制给 Agent 的提示词」。
 *
 * 校验与合并逻辑全在 `@/lib/fridge-import`，本组件只管交互与展示。
 */
import { useMemo, useState } from 'react'
import { parseFridgeImport, sampleFridgeImport, type FridgeImportResult, type MergeMode } from '@/lib/fridge-import'
import { CATEGORY_LABELS } from '@/lib/fridge-model'

/** 给外部 Agent（能看图的那种）的提示词；docs/ai-app-prompt-fridge.md 是同一份的存档 */
export const FRIDGE_AGENT_PROMPT = `你是「电子冰箱」的录入助手。请识别我给的订单截图/小票/外卖记录，输出**一个 JSON**，不要任何解释文字，格式必须严格如下：

{
  "version": "fridge-import/v1",
  "items": [
    { "name": "鲜牛奶", "qty": 2, "unit": "盒", "category": "dairy", "zone": "cold", "expiresAt": "2026-12-25" }
  ],
  "orders": [
    {
      "source": "盒马",
      "orderedAt": "2026-12-18",
      "items": [ { "name": "鸡蛋", "qty": 30, "unit": "个", "category": "egg" } ]
    }
  ]
}

规则：
1. 只输出 JSON，不加注释、不加 Markdown 代码块标记。
2. version 必须是 "fridge-import/v1"。
3. category 只能取：vegetable(蔬菜)/fruit(水果)/dairy(乳品)/meat(肉类)/frozen(冷冻)/cooked(熟食)/egg(蛋)/drink(饮料)/sauce(调料)/other。
4. zone 可省略（默认按品类推断）：cold(冷藏)/crisper(果蔬抽屉)/freezer(冷冻室)。
5. qty 必须是大于 0 的数字；unit 用「个/盒/袋/斤/份」这类中文量词。
6. expiresAt 只在包装上写了保质期/到期日时给，格式 YYYY-MM-DD；没写就别给，页面会按品类默认天数算。
7. 一条订单整体放 orders[]（source=商家名，orderedAt=下单日期），订单里的每行商品也写进 items[]，这样导入后可以先出现在「待放入」。
8. 名称要短（≤40 字），保留规格时可写进 note。`

interface Props {
  onApply: (result: Extract<FridgeImportResult, { ok: true }>, mode: MergeMode) => { added: number; updated: number; skipped: number }
}

export default function ImportPanel({ onApply }: Props) {
  const [text, setText] = useState('')
  const [mode, setMode] = useState<MergeMode>('skip')
  const [parsed, setParsed] = useState<FridgeImportResult | null>(null)
  const [message, setMessage] = useState('')

  const preview = useMemo(() => {
    if (!parsed || !parsed.ok) return null
    return {
      items: parsed.items.length,
      orders: parsed.orders.length,
      warnings: parsed.warnings,
    }
  }, [parsed])

  function doParse(input?: string) {
    const source = input ?? text
    const result = parseFridgeImport(source)
    setParsed(result)
    setMessage('')
    if (!result.ok) return
    const pending = result.items.filter((i) => i.status === 'pending').length
    setMessage(`校验通过：${result.items.length} 条条目（其中待放入 ${pending}）、${result.orders.length} 条订单`)
  }

  async function handleFile(file: File | undefined) {
    if (!file) return
    const raw = await file.text()
    setText(raw)
    doParse(raw)
  }

  function apply() {
    if (!parsed || !parsed.ok) return
    const res = onApply(parsed, mode)
    setMessage(`已导入：新增 ${res.added}，覆盖更新 ${res.updated}，跳过 ${res.skipped}`)
  }

  async function copyPrompt() {
    const payload = `${FRIDGE_AGENT_PROMPT}\n\n示例（可直接改）：\n${sampleFridgeImport()}`
    try {
      await navigator.clipboard.writeText(payload)
      setMessage('提示词已复制，粘贴给你的 Agent 即可')
    } catch {
      setMessage('复制失败：浏览器不允许写剪贴板，请手动选中下面的提示词')
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={copyPrompt} className="rounded bg-indigo-600 px-3 py-1.5 text-sm hover:bg-indigo-500">
          复制给 Agent 的提示词
        </button>
        <label className="cursor-pointer rounded bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20">
          选择 JSON 文件
          <input
            type="file"
            accept=".json,application/json,text/plain"
            className="hidden"
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            setText(sampleFridgeImport())
            doParse(sampleFridgeImport())
          }}
          className="rounded bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20"
        >
          填入示例
        </button>
      </div>

      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setParsed(null)
        }}
        placeholder='粘贴 fridge-import/v1 的 JSON，例如 {"version":"fridge-import/v1","items":[{"name":"鲜牛奶","qty":2,"unit":"盒","category":"dairy"}]}'
        rows={7}
        className="w-full rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-xs outline-none focus:border-white/30"
      />

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <button type="button" onClick={() => doParse()} className="rounded bg-white/10 px-3 py-1.5 hover:bg-white/20">
          校验并预览
        </button>
        <label className="flex items-center gap-1">
          <input type="radio" checked={mode === 'skip'} onChange={() => setMode('skip')} />
          重复跳过
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" checked={mode === 'overwrite'} onChange={() => setMode('overwrite')} />
          重复覆盖
        </label>
        <button
          type="button"
          onClick={apply}
          disabled={!parsed || !parsed.ok}
          className="rounded bg-emerald-600 px-3 py-1.5 disabled:opacity-40"
        >
          导入
        </button>
      </div>

      {parsed && !parsed.ok && (
        <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 p-2 text-xs">
          <p className="font-medium text-rose-200">校验失败（{parsed.errors.length} 处）</p>
          <ul className="mt-1 list-disc pl-4 text-rose-100/80">
            {parsed.errors.slice(0, 8).map((err) => (
              <li key={err}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {preview && (
        <div className="rounded-lg border border-white/10 bg-white/5 p-2 text-xs">
          <p>
            将导入 <strong>{preview.items}</strong> 条条目、<strong>{preview.orders}</strong> 条订单
          </p>
          {preview.items > 0 && parsed?.ok && (
            <p className="mt-1 text-white/50">
              品类：{Array.from(new Set(parsed.items.map((i) => CATEGORY_LABELS[i.category]))).join(' / ')}
            </p>
          )}
          {preview.warnings.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-amber-200/80">
              {preview.warnings.slice(0, 5).map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {message && <p className="text-xs opacity-80">{message}</p>}
    </div>
  )
}
