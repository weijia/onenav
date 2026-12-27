/**
 * 关注股票的「导入」面板：剪贴板/粘贴/选文件 → 校验预览 → 选合并方式 → 落库；
 * 并提供「复制给 Agent 的提示词」。校验与合并逻辑全在 `@/lib/stocks-import`，
 * 剪贴板嗅探在 `@/lib/stocks-clipboard`（同一个校验器，只提示不落库）。
 *
 * 这里刻意把话说明白：导入只增不删，`remove` 只有显式写出才会删。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { stockKey, type StockEntry } from '@/lib/stocks-model'
import {
  STOCKS_AGENT_PROMPT,
  sampleStocksImport,
  parseStocksImport,
  type StocksImportResult,
  type StocksImportSuccess,
  type StocksMergeMode,
} from '@/lib/stocks-import'
import { sniffStocksClipboard, type ClipboardSniff } from '@/lib/stocks-clipboard'

interface Props {
  existing: StockEntry[]
  onApply: (
    result: StocksImportSuccess,
    mode: StocksMergeMode,
  ) => { added: number; updated: number; kept: number; removed: number }
}

type ClipState =
  | { kind: 'idle' }
  /** 剪贴板里有股票清单，提示用户填入 */
  | { kind: 'found'; text: string; info: ClipboardSniff }
  /** 主动读了一次，但内容不是股票清单 */
  | { kind: 'not-stocks' }
  /** 浏览器还在等用户授权（首次打开面板时不弹框，等用户点按钮） */
  | { kind: 'ask' }
  /** 读了但被拒绝 / 浏览器不支持 */
  | { kind: 'blocked' }

/**
 * 读一次剪贴板并判断是不是股票清单。
 * silent=true：只在浏览器**已经授权**时读（面板一打开就想提示，但不能一打开就弹权限框）；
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

  const info = sniffStocksClipboard(value)
  if (!info) return silent ? { kind: 'ask' } : { kind: 'not-stocks' }
  return { kind: 'found', text: value.trim(), info }
}

export default function ImportPanel({ existing, onApply }: Props) {
  const [text, setText] = useState('')
  const [mode, setMode] = useState<StocksMergeMode>('merge')
  const [parsed, setParsed] = useState<StocksImportResult | null>(null)
  const [message, setMessage] = useState('')
  const [clip, setClip] = useState<ClipState>({ kind: 'idle' })
  const [showPromptText, setShowPromptText] = useState(false)
  const mounted = useRef(true)

  const promptPayload = useMemo(() => `${STOCKS_AGENT_PROMPT}\n\n示例（可直接改）：\n${sampleStocksImport()}`, [])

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

  const preview = useMemo(() => {
    if (!parsed || !parsed.ok) return null
    const keys = new Set(existing.map((it) => stockKey(it)))
    const add = parsed.items.filter((it) => !keys.has(stockKey(it)))
    const merge = parsed.items.filter((it) => keys.has(stockKey(it)))
    return {
      add: add.length,
      existing: merge.length,
      remove: parsed.remove.length,
      addNames: add.map((it) => it.name || it.code).slice(0, 8),
      warnings: parsed.warnings,
      removeKeys: parsed.remove,
    }
  }, [parsed, existing])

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
    const result = parseStocksImport(source)
    setParsed(result)
    setMessage('')
    if (!result.ok) return
    const keys = new Set(existing.map((it) => stockKey(it)))
    const add = result.items.filter((it) => !keys.has(stockKey(it))).length
    setMessage(`校验通过：${result.items.length} 只（新增 ${add}，已存在 ${result.items.length - add}）`)
  }

  async function handleFile(file: File | undefined) {
    if (!file) return
    const raw = await file.text()
    applyText(raw)
  }

  function apply() {
    if (!parsed || !parsed.ok) return
    const res = onApply(parsed, mode)
    setMessage(
      `已导入：新增 ${res.added}，更新 ${res.updated}，保持原样 ${res.kept}${res.removed ? `，按 remove 删除 ${res.removed}` : ''}`,
    )
    setParsed(null)
    setText('')
    setClip({ kind: 'idle' })
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(promptPayload)
      setMessage('提示词已复制，附上你的股票清单/截图发给 Agent 即可')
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
          选择文件
          <input
            type="file"
            accept=".json,.txt,.md,application/json,text/plain"
            className="hidden"
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
        </label>
        <button
          type="button"
          onClick={() => applyText(sampleStocksImport())}
          className="rounded bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20"
        >
          填入示例
        </button>
      </div>

      {clip.kind === 'found' && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-2 text-xs">
          <p className="text-amber-100">
            剪贴板里有 <strong>{clip.info.count}</strong> 只股票
            {clip.info.kind === 'json' ? '（JSON）' : '（代码清单）'}：
            {clip.info.names.join(' / ')}
            {clip.info.count > clip.info.names.length ? ' …' : ''}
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

      {clip.kind === 'not-stocks' && (
        <p className="text-[11px] text-white/40">
          剪贴板里没有股票清单（不是 stocks-import/v1 的 JSON，也不像一行一只的代码），下面手动粘贴也行。
        </p>
      )}

      {clip.kind === 'blocked' && (
        <p className="text-[11px] text-white/40">
          浏览器不允许读剪贴板（没授权或被策略禁用），直接复制后粘到下面即可。
        </p>
      )}

      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          // 手改内容后旧的「校验通过 N 只」已经过期，别再挂着误导
          setParsed(null)
          setMessage('')
        }}
        placeholder={
          '两种写法都行：\n1) JSON：{"version":"stocks-import/v1","stocks":[{"code":"600519","name":"贵州茅台"}]}\n2) 一行一只：600519 贵州茅台 cost=1500 shares=100 group=核心'
        }
        rows={8}
        className="w-full rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-xs outline-none focus:border-white/30"
      />

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <button type="button" onClick={() => doParse()} className="rounded bg-white/10 px-3 py-1.5 hover:bg-white/20">
          校验并预览
        </button>
        <label className="flex items-center gap-1">
          <input type="radio" checked={mode === 'merge'} onChange={() => setMode('merge')} />
          只补空字段
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" checked={mode === 'update'} onChange={() => setMode('update')} />
          用导入值覆盖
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

      <p className="text-[11px] leading-relaxed text-white/40">
        导入是<strong className="text-white/70">增量</strong>的：清单里没出现的股票一律保持原样，不会被清掉。只有 JSON 里显式写{' '}
        <code>remove: ["600519"]</code> 才会删除；两种合并方式都不会动没提到的条目。
      </p>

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
            将新增 <strong className="text-emerald-300">{preview.add}</strong> 只、更新/补字段{' '}
            <strong className="text-sky-300">{preview.existing}</strong> 只；其余 <strong>{existing.length}</strong>{' '}
            只已有自选保持原样
          </p>
          {preview.addNames.length > 0 && (
            <p className="mt-1 text-white/50">新增：{preview.addNames.join(' / ')}</p>
          )}
          {preview.remove > 0 && (
            <p className="mt-1 text-rose-300">
              注意：这份内容还要求删除 {preview.remove} 只（{preview.removeKeys.slice(0, 6).join('、')}），只有点「导入」才会执行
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

      <details className="text-[11px] text-white/40" open={showPromptText} onToggle={(e) => setShowPromptText(e.currentTarget.open)}>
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
