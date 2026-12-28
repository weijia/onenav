/**
 * 生活记录的导入面板：文件 / 粘贴 / 照片 → 预览（按 kind 分组、逐条可勾选）→ 路由入库。
 *
 * 与旧版的区别（设计见 docs/unified-ledger-design.md §4.2–4.4）：
 *  - **不再让用户选目标**：粘/传什么，客户端按 `kind` 自动路由到账本或日历；
 *  - 一个信封可以混多种 kind、多个目标（一张超市小票 = 采购单 + 食材入库 + 报价）；
 *  - 预览按 kind 分组报数，每条标出"→ 记账 / → 冰箱 / → 日历"，口径与最终落库同源；
 *  - 照片压缩后写数据组的 fs（`/photos/…`），文档里只留引用。
 *
 * 目标分派与幂等在 `import-targets.ts`，信封解析在 `import-envelope.ts`，都是纯逻辑。
 */
import { useMemo, useRef, useState } from 'react'
import { Camera, Clipboard, FileUp, ImagePlus, Loader2, Upload, X } from 'lucide-react'
import { getBookkeepingDataGroup } from '@/lib/bookkeeping-sync'
import {
  KIND_DESTINATION,
  KIND_LABELS,
  MAX_IMPORT_RECORDS,
  ONENAV_IMPORT_VERSION,
  parseOnenavImport,
  type ImportAttachment,
  type ImportRecord,
} from './import-envelope'
import {
  commitImport,
  groupPreview,
  previewImport,
  type CommitResult,
  type ImportPreviewItem,
} from './import-targets'
import { compressImage, savePhoto } from './photos'
import { AGENT_PROMPT, sampleOnenavImport } from './import-prompt'
import { getProxyUrl, recognizeBill, setProxyUrl } from './llmProxy'

interface Props {
  /** 导入完成后回调（页面据此重读各库） */
  onImported?: () => void
}

interface PhotoDraft {
  /** 归属的记录 eventId；空表示还没归属，不落盘 */
  ref: string
  name: string
  bytes: number
  dataUrl: string
}

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function ResultLine({ label, r }: { label: string; r: CommitResult }) {
  return (
    <li>
      <span className="text-white/80">{label}</span>：新增 {r.added}，跳过 {r.skipped}，失败 {r.failed}
      {r.errors.length > 0 && <span className="text-rose-200/80">（{r.errors[0]}）</span>}
    </li>
  )
}

export default function LifeLogImportPanel({ onImported }: Props) {
  const [text, setText] = useState('')
  const [parsed, setParsed] = useState<{ records: ImportRecord[]; attachments: ImportAttachment[]; warnings: string[] } | null>(
    null,
  )
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [photos, setPhotos] = useState<PhotoDraft[]>([])
  const [photoRef, setPhotoRef] = useState('')
  const [note, setNote] = useState('')
  const [result, setResult] = useState<Record<'ledger' | 'calendar', CommitResult> | null>(null)
  const [proxy, setProxy] = useState(getProxyUrl())
  const fileRef = useRef<HTMLInputElement>(null)
  const photoRefInput = useRef<HTMLInputElement>(null)
  const billRef = useRef<HTMLInputElement>(null)

  function reset() {
    setParsed(null)
    setUnchecked(new Set())
    setError('')
    setResult(null)
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    reset()
    const f = e.target.files?.[0]
    if (!f) return
    try {
      setText(await f.text())
    } catch (err) {
      setError(`读取文件失败：${String(err)}`)
    }
    e.target.value = ''
  }

  /** 附加照片：压缩后先留在内存，确认导入时再落盘 */
  async function onAttachPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (!files.length) return
    setError('')
    setBusy(true)
    try {
      for (const f of files) {
        const compressed = await compressImage(f)
        setPhotos((prev) => [
          ...prev,
          { ref: photoRef.trim() || prev[0]?.ref || '', name: f.name, bytes: compressed.bytes, dataUrl: compressed.dataUrl },
        ])
      }
      setNote((n) => n || `已附加 ${files.length} 张照片（压缩后 < 400KB）`)
    } catch (err) {
      setError(`照片处理失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  /** 拍照识别账单：经代理让模型产出 onenav-import 信封文本，回填到输入框（可先改再确认） */
  async function onRecognizeBill(e: React.ChangeEvent<HTMLInputElement>) {
    reset()
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setBusy(true)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('图片读取失败'))
        reader.readAsDataURL(f)
      })
      const res = await recognizeBill({ imageDataUrl: dataUrl })
      const records = res.orders.map((o) => ({
        kind: 'meal',
        date: o.date,
        ...(o.restaurant ? { restaurant: o.restaurant } : {}),
        ...(o.meal ? { meal: o.meal } : {}),
        items: o.items,
        total: o.total ?? null,
        source: 'photo-agent',
      }))
      setText(JSON.stringify({ version: ONENAV_IMPORT_VERSION, source: 'photo-agent', records }, null, 2))
      setNote(`识别到 ${res.orders.length} 条就餐记录` + (res.warnings.length ? `；提示：${res.warnings.join('；')}` : ''))
    } catch (err) {
      setError(
        `${err instanceof Error ? err.message : String(err)}（若模型不支持图片，可先用系统 OCR 提取文字后粘贴进来）`,
      )
    } finally {
      setBusy(false)
    }
  }

  /** 校验并生成预览（不写库） */
  function doPreview() {
    reset()
    if (!text.trim()) {
      setError('先粘贴 JSON、选择文件，或用照片识别')
      return
    }
    const res = parseOnenavImport(text)
    if (res.errors.length) {
      setError(res.errors.join('；'))
      return
    }
    setParsed({ records: res.records, attachments: res.attachments, warnings: res.warnings })
    setUnchecked(new Set())
  }

  const items: ImportPreviewItem[] = useMemo(() => (parsed ? previewImport(parsed.records) : []), [parsed])
  const checkedRecords = useMemo(() => {
    if (!parsed) return []
    return parsed.records.filter((_, i) => !unchecked.has(`${i}`))
  }, [parsed, unchecked])
  const groups = useMemo(() => (parsed ? groupPreview(items) : []), [items, parsed])

  async function doImport() {
    if (!parsed || checkedRecords.length === 0) return
    setBusy(true)
    setError('')
    try {
      // 照片先落盘（组未连接就跳过并说明）
      const photosByRef: Record<string, { path: string; mime: string; w?: number; h?: number; bytes?: number; caption?: string; source?: string }[]> =
        {}
      const group = getBookkeepingDataGroup()
      const attachByRef = new Map<string, ImportAttachment[]>()
      for (const att of parsed.attachments) {
        if (!att.ref) continue
        const list = attachByRef.get(att.ref) ?? []
        list.push(att)
        attachByRef.set(att.ref, list)
      }

      const pending: PhotoDraft[] = photos.filter((p) => p.ref.trim())
      const unassigned = photos.length - pending.length
      if (photos.length) {
        if (!group) {
          setNote('数据同步组未连接：照片这次不落盘，记录仍会导入（照片可稍后补）')
        } else {
          for (const [ref, atts] of attachByRef) {
            for (const att of atts) {
              const compressed = await compressImage(
                await (await fetch(att.dataUrl)).blob(),
              )
              const saved = await savePhoto(group, compressed, {
                date: checkedRecords.find((r) => r.eventId === ref || r.clientId === ref)?.date ?? todayStr(),
                caption: att.caption,
                source: 'import',
              })
              photosByRef[ref] = [...(photosByRef[ref] ?? []), saved]
            }
          }
          for (const p of pending) {
            const compressed = await compressImage(await (await fetch(p.dataUrl)).blob())
            const saved = await savePhoto(group, compressed, {
              date: checkedRecords.find((r) => r.eventId === p.ref)?.date ?? todayStr(),
              caption: p.name,
              source: 'import',
            })
            photosByRef[p.ref] = [...(photosByRef[p.ref] ?? []), saved]
          }
        }
      }
      if (unassigned > 0) setNote(`有 ${unassigned} 张照片没有填归属 eventId，已忽略`)

      const res = await commitImport(checkedRecords, { photos: photosByRef })
      setResult(res)
      setParsed(null)
      setPhotos([])
      setText('')
      setNote(
        `导入完成：账本新增 ${res.ledger.added}，日历新增 ${res.calendar.added}` +
          (res.ledger.skipped || res.calendar.skipped ? `，重复跳过 ${res.ledger.skipped + res.calendar.skipped}` : ''),
      )
      onImported?.()
    } catch (err) {
      setError(`导入失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(AGENT_PROMPT)
      setNote('提示词已复制，粘给任意 Agent 即可')
    } catch {
      setError('复制失败：浏览器不允许访问剪贴板，可手动选中下面文本复制')
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-white/50">
        一个入口，不用先选"这是导到哪个应用"：贴 JSON、选文件或拍照，客户端按每条记录的 <code className="text-white/70">kind</code>{' '}
        自动进账本（记账 / 冰箱 / 点菜）或日历。一次最多 {MAX_IMPORT_RECORDS} 条。
      </p>

      {/* 三个通道 */}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex items-center gap-1 rounded bg-white/10 px-2.5 py-1.5 hover:bg-white/20"
        >
          <FileUp className="h-4 w-4" /> 选择 JSON 文件
        </button>
        <button
          type="button"
          onClick={() => billRef.current?.click()}
          disabled={busy}
          className="flex items-center gap-1 rounded bg-cyan-600 px-2.5 py-1.5 hover:bg-cyan-500 disabled:opacity-40"
        >
          <Camera className="h-4 w-4" /> 拍照识别账单
        </button>
        <button
          type="button"
          onClick={() => photoRefInput.current?.click()}
          disabled={busy}
          className="flex items-center gap-1 rounded bg-white/10 px-2.5 py-1.5 hover:bg-white/20 disabled:opacity-40"
          title="照片会压缩到最长边 1600px、约 400KB 后存进数据组"
        >
          <ImagePlus className="h-4 w-4" /> 附加照片
        </button>
        <button
          type="button"
          onClick={copyPrompt}
          className="flex items-center gap-1 rounded bg-white/10 px-2.5 py-1.5 hover:bg-white/20"
        >
          <Clipboard className="h-4 w-4" /> 复制给 Agent 的提示词
        </button>
        <input ref={fileRef} type="file" accept=".json,application/json" onChange={onFile} className="hidden" />
        <input ref={billRef} type="file" accept="image/*" onChange={onRecognizeBill} className="hidden" />
        <input ref={photoRefInput} type="file" accept="image/*" multiple onChange={onAttachPhoto} className="hidden" />
      </div>

      {photos.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-white/5 p-2 text-xs">
          <span className="text-white/60">附加照片 {photos.length} 张</span>
          <input
            value={photoRef}
            onChange={(e) => {
              setPhotoRef(e.target.value)
              const v = e.target.value.trim()
              setPhotos((prev) => prev.map((p) => ({ ...p, ref: v })))
            }}
            placeholder="归属 eventId（与记录里的 eventId 一致）"
            className="w-56 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none"
          />
          {photos.map((p, i) => (
            <span key={i} className="flex items-center gap-1 rounded bg-white/10 px-1.5 py-0.5">
              {p.name} · {Math.round(p.bytes / 1024)}KB
              <button
                type="button"
                onClick={() => setPhotos((prev) => prev.filter((_, j) => j !== i))}
                className="text-white/50 hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          reset()
        }}
        rows={7}
        placeholder={`粘贴 ${ONENAV_IMPORT_VERSION} 信封 JSON，例如：\n{"version":"${ONENAV_IMPORT_VERSION}","records":[{"kind":"expense","date":"2026-12-27","amount":35,"category":"餐饮"}]}`}
        className="w-full rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-xs outline-none focus:border-white/30"
      />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={doPreview}
          disabled={busy}
          className="flex items-center gap-1 rounded bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20 disabled:opacity-40"
        >
          <Upload className="h-4 w-4" /> 校验预览
        </button>
        <button
          type="button"
          onClick={() => {
            setText(sampleOnenavImport(todayStr()))
            reset()
          }}
          className="rounded px-2 py-1.5 text-xs text-white/50 hover:bg-white/10"
        >
          插入示例
        </button>
        {parsed && (
          <button
            type="button"
            onClick={() => void doImport()}
            disabled={busy || checkedRecords.length === 0}
            className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium hover:bg-emerald-500 disabled:opacity-40"
          >
            确认导入 {checkedRecords.length} 条
          </button>
        )}
        {busy && (
          <span className="flex items-center gap-1 text-xs text-white/50">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> 处理中…
          </span>
        )}
        {note && <span className="text-xs text-cyan-200/80">{note}</span>}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-400/30 bg-rose-500/10 p-2 text-xs text-rose-100">
          <X className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-all">{error}</span>
        </div>
      )}

      {result && (
        <ul className="rounded-lg border border-white/10 bg-white/5 p-2 text-xs text-white/70">
          <ResultLine label="生活账本（记账 / 冰箱 / 点菜）" r={result.ledger} />
          <ResultLine label="日历" r={result.calendar} />
        </ul>
      )}

      {parsed && (
        <div className="space-y-2 rounded-lg border border-white/10 bg-white/5 p-2 text-xs text-white/70">
          <p className="font-medium text-white/85">
            待导入 {checkedRecords.length} 条
            {groups.map((g) => (
              <span key={`${g.kind}-${g.target}`} className="ml-2 rounded bg-white/10 px-1.5 py-0.5 text-[11px] text-white/70">
                {KIND_LABELS[g.kind]} {g.count} → {KIND_DESTINATION[g.kind]}
              </span>
            ))}
          </p>
          <ul className="max-h-52 space-y-0.5 overflow-auto">
            {items.map((item, i) => {
              const on = !unchecked.has(`${i}`)
              return (
                <li key={`${item.key}-${i}`} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) => {
                      setUnchecked((prev) => {
                        const next = new Set(prev)
                        if (e.target.checked) next.delete(`${i}`)
                        else next.add(`${i}`)
                        return next
                      })
                    }}
                    className="mt-0.5"
                  />
                  <span className={on ? '' : 'text-white/30 line-through'}>
                    {item.label}
                    {item.eventId ? <span className="ml-1 text-white/35">[{item.eventId}]</span> : null}
                  </span>
                </li>
              )
            })}
          </ul>
          {parsed.warnings.length > 0 && (
            <details className="text-white/45">
              <summary className="cursor-pointer">有 {parsed.warnings.length} 条提示</summary>
              <ul className="mt-1 space-y-0.5">
                {parsed.warnings.map((w, i) => (
                  <li key={i}>· {w}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {/* 提示词全文（复制失败时可手动选） */}
      <details className="rounded-lg border border-white/10 bg-white/5 p-2 text-xs">
        <summary className="cursor-pointer text-white/60">给 Agent 的提示词（含两条硬规则）</summary>
        <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-white/60">
          {AGENT_PROMPT}
        </pre>
      </details>

      {/* 代理地址（密钥只在服务器端，前端不存） */}
      <details className="rounded-lg border border-white/10 bg-white/5 p-2 text-xs">
        <summary className="cursor-pointer text-white/60">识别代理地址（默认 tencent-225 的 /proxy/llm）</summary>
        <div className="mt-2 flex gap-2">
          <input
            value={proxy}
            onChange={(e) => setProxy(e.target.value)}
            className="flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 font-mono"
          />
          <button
            type="button"
            onClick={() => {
              setProxyUrl(proxy)
              setNote('代理地址已保存')
            }}
            className="rounded bg-white/10 px-2 py-1 hover:bg-white/20"
          >
            保存
          </button>
        </div>
      </details>
    </div>
  )
}
