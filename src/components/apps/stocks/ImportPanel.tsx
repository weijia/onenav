/**
 * 关注股票的「导入」面板：粘贴 / 选文件 → 校验预览 → 选合并方式 → 落库；
 * 并提供「复制给 Agent 的提示词」。校验与合并逻辑全在 `@/lib/stocks-import`。
 *
 * 这里刻意把话说明白：导入只增不删，`remove` 只有显式写出才会删。
 */
import { useMemo, useState } from 'react'
import { stockKey, type StockEntry } from '@/lib/stocks-model'
import {
  STOCKS_AGENT_PROMPT,
  sampleStocksImport,
  parseStocksImport,
  type StocksImportResult,
  type StocksImportSuccess,
  type StocksMergeMode,
} from '@/lib/stocks-import'

interface Props {
  existing: StockEntry[]
  onApply: (
    result: StocksImportSuccess,
    mode: StocksMergeMode,
  ) => { added: number; updated: number; kept: number; removed: number }
}

export default function ImportPanel({ existing, onApply }: Props) {
  const [text, setText] = useState('')
  const [mode, setMode] = useState<StocksMergeMode>('merge')
  const [parsed, setParsed] = useState<StocksImportResult | null>(null)
  const [message, setMessage] = useState('')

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
    setText(raw)
    doParse(raw)
  }

  function apply() {
    if (!parsed || !parsed.ok) return
    const res = onApply(parsed, mode)
    setMessage(
      `已导入：新增 ${res.added}，更新 ${res.updated}，保持原样 ${res.kept}${res.removed ? `，按 remove 删除 ${res.removed}` : ''}`,
    )
    setParsed(null)
    setText('')
  }

  async function copyPrompt() {
    const payload = `${STOCKS_AGENT_PROMPT}\n\n示例（可直接改）：\n${sampleStocksImport()}`
    try {
      await navigator.clipboard.writeText(payload)
      setMessage('提示词已复制，附上你的股票清单/截图发给 Agent 即可')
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
          onClick={() => {
            const sample = sampleStocksImport()
            setText(sample)
            doParse(sample)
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
    </div>
  )
}
