/**
 * 日历「粘贴导入」面板：粘贴 / 读取剪贴板 / 上传 JSON → 宽松解析 → 归一化 → 预览 → 批量写入。
 *
 * 写入逐条走 calendar-store.putEvent，保证 PouchDB changes feed 能感知并触发同步；
 * 去重按 eventFingerprint（日期+标题+起时+正文）比对已有事件与本批前面事件。
 */
import { useRef, useState } from 'react'
import { AlertTriangle, ClipboardPaste, Upload } from 'lucide-react'
import { categoryMeta, clockLabel, type CalendarEvent } from '@/lib/calendar-model'
import { putEvent } from '@/lib/calendar-store'
import {
  eventFingerprint,
  normalizeImportedEvent,
  parseImportText,
  SAMPLE_IMPORT_TEXT,
  type NormalizeResult,
} from './format'

interface PreviewRow {
  index: number
  result: NormalizeResult
  /** 与已有事件或本批前面事件相同 */
  duplicate: boolean
}

type DuplicatePolicy = 'skip' | 'force'

interface Props {
  /** 当前库里的事件，用于重复检测 */
  existing: CalendarEvent[]
  /** 写入完成后让页面重新 loadAllEvents */
  onImported: () => void
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function ImportPanel({ existing, onImported }: Props) {
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<PreviewRow[] | null>(null)
  const [parseError, setParseError] = useState('')
  const [policy, setPolicy] = useState<DuplicatePolicy>('skip')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const reset = () => {
    setText('')
    setPreview(null)
    setParseError('')
    setResult('')
  }

  const readClipboard = async () => {
    try {
      const value = await navigator.clipboard.readText()
      if (!value.trim()) {
        setParseError('剪贴板为空')
        return
      }
      setText(value)
      setPreview(null)
      setParseError('')
      setResult('')
    } catch {
      setParseError('读取剪贴板失败，请直接点进文本框按 Ctrl+V / ⌘+V 粘贴')
    }
  }

  const onFile = async (file: File | undefined) => {
    if (!file) return
    try {
      setText(await file.text())
      setPreview(null)
      setParseError('')
      setResult('')
    } catch (e) {
      setParseError(`读取文件失败：${errText(e)}`)
    }
  }

  const doPreview = () => {
    setParseError('')
    setResult('')
    try {
      const raws = parseImportText(text)
      if (raws.length === 0) {
        setPreview(null)
        setParseError('没有解析到事件')
        return
      }
      // 已有事件 + 本批前面已出现的事件共用一个指纹集合
      const seen = new Set(existing.map(eventFingerprint))
      const rows = raws.map((raw, i) => {
        const result = normalizeImportedEvent(raw)
        let duplicate = false
        if (result.ok) {
          const fp = eventFingerprint(result.event)
          duplicate = seen.has(fp)
          seen.add(fp)
        }
        return { index: i + 1, result, duplicate }
      })
      setPreview(rows)
    } catch (e) {
      setPreview(null)
      setParseError(errText(e))
    }
  }

  const importable = preview?.filter((row) => row.result.ok && (policy === 'force' || !row.duplicate)) ?? []
  const okCount = importable.length
  const errCount = preview?.filter((row) => !row.result.ok).length ?? 0
  const skipped = (preview?.length ?? 0) - okCount - errCount

  const doImport = async () => {
    if (!preview || okCount === 0) return
    setBusy(true)
    setResult('')
    let written = 0
    const failures: string[] = []
    for (const row of importable) {
      if (!row.result.ok) continue
      try {
        await putEvent(row.result.event)
        written++
      } catch (e) {
        failures.push(`第 ${row.index} 条：${errText(e)}`)
      }
    }
    const parts = [`已导入 ${written} 条`]
    if (skipped > 0) parts.push(`跳过重复/有误 ${skipped} 条`)
    if (failures.length > 0) parts.push(`失败 ${failures.length} 条（${failures.slice(0, 2).join('；')}）`)
    setResult(parts.join('，'))
    if (written > 0) {
      setText('')
      setPreview(null)
      onImported()
    }
    setBusy(false)
  }

  return (
    <section className="rounded-xl bg-white/5 border border-white/10 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <ClipboardPaste className="w-4 h-4 text-sky-300" /> 粘贴导入事件
        </h3>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void readClipboard()}
            className="flex items-center gap-1 rounded bg-white/10 px-2.5 py-1.5 text-xs text-white/80 hover:bg-white/20"
          >
            <ClipboardPaste className="w-3.5 h-3.5" /> 读取剪贴板
          </button>
          <button
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-1 rounded bg-white/10 px-2.5 py-1.5 text-xs text-white/80 hover:bg-white/20"
          >
            <Upload className="w-3.5 h-3.5" /> 上传 .json
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,.txt,application/json,text/plain"
            className="hidden"
            onChange={(e) => {
              void onFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <button
            onClick={() => {
              setText(SAMPLE_IMPORT_TEXT)
              setPreview(null)
              setParseError('')
              setResult('')
            }}
            className="rounded px-2 py-1 text-xs text-white/50 hover:text-white/80"
          >
            填入示例
          </button>
          <button onClick={reset} className="rounded px-2 py-1 text-xs text-white/50 hover:text-white/80">
            清空
          </button>
        </div>
      </div>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={6}
        placeholder={'粘贴其他 Agent 生成的 JSON（对象数组或 { "events": [...] }），也支持每行一条：\n2026-12-05 | 09:30-10:30 | 项目周会 | 工作 | 讨论时间线视图'}
        aria-label="粘贴要导入的日历事件"
        className="w-full rounded-lg bg-black/20 border border-white/10 px-3 py-2 text-xs font-mono text-white/90 placeholder:text-white/30 outline-none focus:border-sky-400/60"
      />

      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={doPreview}
          disabled={!text.trim()}
          className="rounded bg-sky-600 px-3 py-1.5 text-sm text-white hover:bg-sky-500 disabled:opacity-40"
        >
          解析并预览
        </button>
        <label className="flex items-center gap-1 text-xs text-white/60">
          重复事件：
          <select
            value={policy}
            onChange={(e) => setPolicy(e.target.value as DuplicatePolicy)}
            className="rounded bg-white/10 px-2 py-1 text-white/90 [color-scheme:dark] outline-none"
          >
            <option value="skip">跳过（默认）</option>
            <option value="force">仍然导入</option>
          </select>
        </label>
        {preview && (
          <span className="text-xs text-white/60">
            预览 {preview.length} 条 · <span className="text-emerald-400">{okCount} 条待导入</span>
            {errCount > 0 && <span className="text-red-400"> · {errCount} 条有误</span>}
            {skipped > 0 && <span className="text-white/40"> · {skipped} 条重复</span>}
          </span>
        )}
      </div>

      {parseError && (
        <p className="flex items-start gap-1.5 text-xs text-red-400">
          <AlertTriangle className="mt-0.5 w-3.5 h-3.5 shrink-0" /> {parseError}
        </p>
      )}

      {preview && (
        <div className="max-h-72 overflow-auto rounded border border-white/10">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-white/10 text-white/60">
              <tr>
                <th className="px-2 py-1.5">#</th>
                <th className="px-2 py-1.5">日期</th>
                <th className="px-2 py-1.5">时间</th>
                <th className="px-2 py-1.5">标题</th>
                <th className="px-2 py-1.5">分类</th>
                <th className="px-2 py-1.5">状态</th>
              </tr>
            </thead>
            <tbody>
              {preview.map((row) => {
                if (!row.result.ok) {
                  return (
                    <tr key={row.index} className="border-t border-white/5 bg-red-500/5">
                      <td className="px-2 py-1.5 text-white/40">{row.index}</td>
                      <td colSpan={4} className="px-2 py-1.5 text-red-300">{row.result.error}</td>
                      <td className="px-2 py-1.5 text-red-400">错误</td>
                    </tr>
                  )
                }
                const event = row.result.event
                const warnings = row.result.warnings
                return (
                  <tr key={row.index} className="border-t border-white/5">
                    <td className="px-2 py-1.5 text-white/40">{row.index}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{event.date}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap text-white/60">{clockLabel(event)}</td>
                    <td className="px-2 py-1.5">
                      <span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: event.color }} />
                      {event.title}
                    </td>
                    <td className="px-2 py-1.5 text-white/60">{categoryMeta(event.category).label}</td>
                    <td className="px-2 py-1.5">
                      {row.duplicate && policy === 'skip' ? (
                        <span className="text-white/40">重复，将跳过</span>
                      ) : warnings.length > 0 ? (
                        <span className="text-amber-300" title={warnings.join('；')}>⚠ {warnings.length} 项提示</span>
                      ) : (
                        <span className="text-emerald-400">就绪</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {preview && okCount > 0 && (
        <button
          onClick={() => void doImport()}
          disabled={busy}
          className="rounded bg-emerald-600 px-4 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-40"
        >
          {busy ? '写入中…' : `确认导入 ${okCount} 条`}
        </button>
      )}
      {result && <p className="text-xs text-sky-300">{result}</p>}
    </section>
  )
}
