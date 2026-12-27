/**
 * 冰箱「导入」面板：剪贴板/粘贴/选文件 → 校验预览 → 选覆盖或跳过 → 落库；
 * 并提供「复制给 Agent 的提示词」。校验与合并逻辑全在 `@/lib/fridge-import`，
 * 剪贴板嗅探在 `@/lib/fridge-clipboard`（同一个校验器，只提示不落库）。
 *
 * 行为与「关注股票」的导入面板保持一致（my-skills/data-import）：
 * 面板展开才挂载、先查权限再静默读、命中只提示、复制失败给可全选的文本框。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parseFridgeImport, sampleFridgeImport, type FridgeImportResult, type MergeMode } from '@/lib/fridge-import'
import { sniffFridgeClipboard, type FridgeClipboardSniff } from '@/lib/fridge-clipboard'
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

type ClipState =
  | { kind: 'idle' }
  /** 剪贴板里有冰箱导入内容，提示用户填入 */
  | { kind: 'found'; text: string; info: FridgeClipboardSniff }
  /** 主动读了一次，但内容不是冰箱导入内容 */
  | { kind: 'not-fridge' }
  /** 浏览器还没授权（不主动弹框，等用户点按钮） */
  | { kind: 'ask' }
  /** 读了但被拒绝 / 浏览器不支持 */
  | { kind: 'blocked' }

/**
 * 读一次剪贴板并判断是不是冰箱导入内容。
 * silent=true：只在浏览器**已经授权**时读（面板一打开就提示，但不能一打开就弹权限框）；
 * silent=false：用户点了按钮，允许浏览器弹一次授权。
 */
async function readClipState(silent: boolean): Promise<ClipState> {
  const api = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  if (!api?.readText) return silent ? { kind: 'idle' } : { kind: 'blocked' }

  if (silent) {
    try {
      const perm = await navigator.permissions?.query({ name: 'clipboard-read' as PermissionName })
      if (!perm || perm.state !== 'granted') return { kind: 'ask' }
    } catch {
      // 不支持 permissions.query 的浏览器：不主动读，避免一打开就弹框
      return { kind: 'ask' }
    }
  }

  let value = ''
  try {
    value = await api.readText()
  } catch {
    return { kind: 'blocked' }
  }

  const info = sniffFridgeClipboard(value)
  if (!info) return silent ? { kind: 'ask' } : { kind: 'not-fridge' }
  return { kind: 'found', text: value.trim(), info }
}

export default function ImportPanel({ onApply }: Props) {
  const [text, setText] = useState('')
  const [mode, setMode] = useState<MergeMode>('skip')
  const [parsed, setParsed] = useState<FridgeImportResult | null>(null)
  const [message, setMessage] = useState('')
  const [clip, setClip] = useState<ClipState>({ kind: 'idle' })
  const [showPromptText, setShowPromptText] = useState(false)
  const mounted = useRef(true)

  const promptPayload = useMemo(() => `${FRIDGE_AGENT_PROMPT}\n\n示例（可直接改）：\n${sampleFridgeImport()}`, [])

  const preview = useMemo(() => {
    if (!parsed || !parsed.ok) return null
    return {
      items: parsed.items.length,
      orders: parsed.orders.length,
      warnings: parsed.warnings,
    }
  }, [parsed])

  const refreshClip = useCallback(async (silent: boolean) => {
    const next = await readClipState(silent)
    if (mounted.current) setClip(next)
  }, [])

  // 面板一打开就静默看一眼剪贴板：只有浏览器**已经授权**过才读，否则不弹权限框，留给按钮；
  // 页面刚获得焦点时再补看一眼（有些浏览器在页面未聚焦时读到空串）
  useEffect(() => {
    mounted.current = true
    void refreshClip(true)
    const onFocus = () => void refreshClip(true)
    window.addEventListener('focus', onFocus, { once: true })
    return () => {
      mounted.current = false
      window.removeEventListener('focus', onFocus)
    }
  }, [refreshClip])

  function applyText(value: string) {
    setText(value)
    doParse(value)
  }

  /** 「填入并预览」：内容已经进入 textarea，剪贴板提示没必要继续挂着 */
  function fillFromClipboard(value: string) {
    applyText(value)
    setClip({ kind: 'idle' })
  }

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
    applyText(raw)
  }

  function apply() {
    if (!parsed || !parsed.ok) return
    const res = onApply(parsed, mode)
    setMessage(`已导入：新增 ${res.added}，覆盖更新 ${res.updated}，跳过 ${res.skipped}`)
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(promptPayload)
      setMessage('提示词已复制，粘贴给你的 Agent 即可')
    } catch {
      setShowPromptText(true)
      setMessage('复制失败：浏览器不允许写剪贴板，已展开下方提示词，手动全选复制即可')
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={copyPrompt} className="rounded bg-indigo-600 px-3 py-1.5 text-sm hover:bg-indigo-500">
          复制给 Agent 的提示词
        </button>
        <button
          type="button"
          onClick={() => void refreshClip(false)}
          className="rounded bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20"
        >
          从剪贴板填入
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
          onClick={() => applyText(sampleFridgeImport())}
          className="rounded bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20"
        >
          填入示例
        </button>
      </div>

      {clip.kind === 'found' && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-2 text-xs">
          <p className="text-amber-100">
            剪贴板里有 <strong>{clip.info.items}</strong> 条食物
            {clip.info.orders > 0 ? `、${clip.info.orders} 条订单` : ''}：
            {clip.info.names.join(' / ')}
            {clip.info.items > clip.info.names.length ? ' …' : ''}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => fillFromClipboard(clip.text)}
              className="rounded bg-amber-500/80 px-2 py-1 text-[11px] font-medium text-black hover:bg-amber-400"
            >
              填入并预览
            </button>
            <button
              type="button"
              onClick={() => setClip({ kind: 'idle' })}
              className="rounded bg-white/10 px-2 py-1 text-[11px] hover:bg-white/20"
            >
              忽略
            </button>
            <span className="text-[11px] text-amber-200/60">不会自动导入，填进来还要再点「导入」</span>
          </div>
        </div>
      )}

      {clip.kind === 'ask' && (
        <p className="text-[11px] text-white/40">
          想直接从剪贴板粘？点上面「从剪贴板填入」，浏览器会问你一次是否允许读取；也可以直接在下面 Ctrl+V。
        </p>
      )}

      {clip.kind === 'not-fridge' && (
        <p className="text-[11px] text-white/40">
          剪贴板里没有冰箱导入内容（不是 fridge-import/v1 的 JSON），下面手动粘贴也行。
        </p>
      )}

      {clip.kind === 'blocked' && (
        <p className="text-[11px] text-white/40">浏览器不允许读剪贴板（没授权或被策略禁用），直接复制后粘到下面即可。</p>
      )}

      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          // 手改内容后旧的「校验通过 N 条」已经过期，别再挂着误导
          setParsed(null)
          setMessage('')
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

      <details
        className="text-[11px] text-white/40"
        open={showPromptText}
        onToggle={(e) => setShowPromptText(e.currentTarget.open)}
      >
        <summary className="cursor-pointer">提示词全文（复制失败时手动全选）</summary>
        <textarea
          readOnly
          value={promptPayload}
          rows={10}
          onFocus={(e) => e.currentTarget.select()}
          className="mt-2 w-full rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-[11px] outline-none"
        />
      </details>
    </div>
  )
}
