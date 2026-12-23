/**
 * 生活记录的导入面板：文件 / 粘贴 / 照片识别 → 预览 → 分发到对应原模块入库。
 *
 * 全部在浏览器内完成，不新增后端：
 *  - 花费 / 价格 → `putRecords`（记账独立库，原模块同步链路不变）
 *  - 就餐账单   → `writeOrders`（点菜助手数据组，原按月分片不变）
 *  - 冰箱       → `mergeImport` + `saveFridgeState`（冰箱单文档，原同步不变）
 *  - 照片识别   → 经同源 CORS 代理调用 FreeLLMAPI，产出就餐账单 JSON 后走上面的就餐账单入库
 */
import { useRef, useState } from 'react'
import { Camera, FileUp, Upload, X } from 'lucide-react'
import { putRecords } from '@/lib/bookkeeping-store'
import { loadFridgeState, saveFridgeState } from '@/lib/fridge-db'
import { scheduleFridgeSync } from '@/lib/fridge-sync'
import { mergeImport, parseFridgeImport, type MergeMode } from '@/lib/fridge-import'
import { normalizeOrder, parseImportText } from '../dish-order/format'
import { writeOrders } from '../dish-order/store'
import { parseBookkeepingImport } from './bookkeeping-import'
import { getProxyUrl, recognizeBill, setProxyUrl } from './llmProxy'

type Target = 'bookkeeping' | 'dish-order' | 'fridge'

const TARGETS: { id: Target; label: string; hint: string }[] = [
  { id: 'bookkeeping', label: '花费 / 价格', hint: '流水与价格记录，入记账原库' },
  { id: 'dish-order', label: '就餐账单', hint: '一次就餐一条，入点菜助手' },
  { id: 'fridge', label: '冰箱', hint: '食材条目 / 订单，入电子冰箱' },
]

interface Props {
  onImported?: () => void
}

export default function LifeLogImportPanel({ onImported }: Props) {
  const [target, setTarget] = useState<Target>('bookkeeping')
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<{ ok: number; skipped: number; detail: string[] } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mergeMode, setMergeMode] = useState<MergeMode>('skip')
  const [proxy, setProxy] = useState(getProxyUrl())
  const [photoNote, setPhotoNote] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const photoRef = useRef<HTMLInputElement>(null)

  function reset() {
    setPreview(null)
    setError('')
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
  }

  /** 照片 → base64 dataURL → 经代理识别 → 文本回填（可先改再确认导入） */
  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    reset()
    setPhotoNote('')
    const f = e.target.files?.[0]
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
      setTarget('dish-order')
      setText(JSON.stringify(res.orders.map((o) => ({ ...o, id: undefined })), null, 2))
      setPhotoNote(
        `识别到 ${res.orders.length} 条记录` + (res.warnings.length ? `；提示：${res.warnings.join('；')}` : ''),
      )
    } catch (err) {
      setError(
        `${err instanceof Error ? err.message : String(err)}（若模型不支持图片，可先用系统 OCR 提取文字后粘贴进来）`,
      )
    } finally {
      setBusy(false)
    }
  }

  /** 本地校验并生成预览（不写库） */
  function doPreview() {
    reset()
    if (!text.trim()) {
      setError('先粘贴 JSON、选择文件，或用照片识别')
      return
    }
    try {
      if (target === 'bookkeeping') {
        const { records, skipped } = parseBookkeepingImport(text)
        setPreview({
          ok: records.length,
          skipped,
          detail: records.map((r) => {
            if (r.type === 'tx') {
              return `${r.date} 流水 ¥${r.amount} ${r.category}${r.note ? ` · ${r.note}` : ''}`
            }
            if (r.type === 'price') {
              return `${r.date} 价格 ${r.kind === 'item' ? r.product : r.name}`
            }
            return `${r.date} 订单 ¥${r.amount}`
          }),
        })
      } else if (target === 'dish-order') {
        const raws = parseImportText(text)
        const orders = []
        const detail: string[] = []
        let skipped = 0
        for (const raw of raws) {
          const res = normalizeOrder(raw)
          if (res.ok) {
            orders.push(res.order)
            detail.push(`${res.order.date} ${res.order.restaurant ?? res.order.meal ?? '就餐'} · ${res.order.items.length} 道菜`)
          } else {
            skipped++
            detail.push(`跳过：${res.error}`)
          }
        }
        if (orders.length === 0) throw new Error('没有通过校验的就餐记录')
        setPreview({ ok: orders.length, skipped, detail })
      } else {
        const res = parseFridgeImport(text)
        if (!res.ok) throw new Error(res.errors.join('；'))
        setPreview({
          ok: res.items.length + res.orders.length,
          skipped: 0,
          detail: [
            ...res.items.map((i) => `食材 ${i.name} ${i.qty}${i.unit}`),
            ...res.orders.map((o) => `订单 ${o.source} · ${o.items.length} 项`),
            ...res.warnings,
          ],
        })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 确认导入：真正写库，复用原模块的存储函数 */
  async function doImport() {
    if (!preview) return
    setBusy(true)
    setError('')
    try {
      if (target === 'bookkeeping') {
        const { records } = parseBookkeepingImport(text)
        await putRecords(records)
      } else if (target === 'dish-order') {
        const raws = parseImportText(text)
        const orders = raws.map((r) => normalizeOrder(r)).filter((r) => r.ok).map((r) => (r as any).order)
        await writeOrders(orders)
      } else {
        const res = parseFridgeImport(text)
        if (!res.ok) throw new Error(res.errors.join('；'))
        const state = await loadFridgeState()
        const merged = mergeImport(state, res, mergeMode)
        await saveFridgeState(merged.state)
        scheduleFridgeSync()
      }
      setPreview(null)
      setText('')
      setPhotoNote('导入完成 ✅')
      onImported?.()
    } catch (err) {
      setError(`导入失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      {/* 目标选择 */}
      <div className="flex flex-wrap gap-2">
        {TARGETS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTarget(t.id)
              reset()
            }}
            title={t.hint}
            className={`rounded-lg px-3 py-1.5 text-sm transition ${
              target === t.id ? 'bg-emerald-600 text-white' : 'bg-white/10 text-white/70 hover:bg-white/20'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* 来源 */}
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
          onClick={() => photoRef.current?.click()}
          disabled={busy}
          className="flex items-center gap-1 rounded bg-cyan-600 px-2.5 py-1.5 hover:bg-cyan-500 disabled:opacity-40"
        >
          <Camera className="h-4 w-4" /> 拍照识别账单
        </button>
        {target === 'fridge' && (
          <select
            value={mergeMode}
            onChange={(e) => setMergeMode(e.target.value as MergeMode)}
            className="rounded border border-white/10 bg-black/30 px-2 py-1.5"
            title="同名同间室的条目如何处理"
          >
            <option value="skip">重复时跳过</option>
            <option value="overwrite">重复时覆盖</option>
          </select>
        )}
        <input ref={fileRef} type="file" accept=".json,application/json" onChange={onFile} className="hidden" />
        <input ref={photoRef} type="file" accept="image/*" onChange={onPhoto} className="hidden" />
      </div>

      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          reset()
        }}
        rows={6}
        placeholder={
          target === 'bookkeeping'
            ? '粘贴流水 / 价格 JSON，例如 {"date":"2026-12-23","type":"expense","category":"餐饮","amount":35}'
            : target === 'dish-order'
              ? '粘贴就餐账单 JSON，或点上面「拍照识别账单」'
              : '粘贴 fridge-import/v1 格式 JSON，例如 {"version":"fridge-import/v1","items":[{"name":"鲜牛奶","qty":2,"unit":"盒","category":"dairy"}]}'
        }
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
        {preview && (
          <button
            type="button"
            onClick={() => void doImport()}
            disabled={busy}
            className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium hover:bg-emerald-500 disabled:opacity-40"
          >
            确认导入 {preview.ok} 条
          </button>
        )}
        {photoNote && <span className="text-xs text-cyan-200/80">{photoNote}</span>}
        {busy && <span className="text-xs text-white/50">处理中…</span>}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-400/30 bg-rose-500/10 p-2 text-xs text-rose-100">
          <X className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-all">{error}</span>
        </div>
      )}

      {preview && (
        <div className="rounded-lg border border-white/10 bg-white/5 p-2 text-xs text-white/70">
          <p className="font-medium text-white/85">
            待导入 {preview.ok} 条{preview.skipped ? ` · 跳过 ${preview.skipped} 条` : ''}
          </p>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-auto">
            {preview.detail.map((d, i) => (
              <li key={i} className="truncate">
                {d}
              </li>
            ))}
          </ul>
        </div>
      )}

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
              setPhotoNote('代理地址已保存')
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
