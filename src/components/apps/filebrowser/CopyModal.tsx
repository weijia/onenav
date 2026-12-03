// 副本面板：把一组 CopyRecord 以「远端目录树」的形式展示。
//
// 远端目录结构不单独落盘（发布器只建文件所需目录，没有空目录），
// 所以这里读时按 remotePath 现聚合，与 zip-browser 的观点一致。
// URL 也不入库，按网盘登记的 url + remotePath 现拼。

import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, ExternalLink, File as FileIcon, Folder, X } from 'lucide-react'
import { formatMtime, formatSize } from './format'
import {
  buildRemoteTree,
  copyLinkOf,
  quotaText,
  statusText,
  type CopyRecord,
  type DriveTarget,
  type RemoteNode,
} from './copies'

function statusClass(status?: string): string {
  switch (status) {
    case 'active':
      return 'bg-emerald-500/15 text-emerald-200/85'
    case 'skipped':
      return 'bg-sky-500/15 text-sky-200/80'
    case 'conflict':
      return 'bg-amber-500/20 text-amber-200/90'
    case 'failed':
      return 'bg-rose-500/20 text-rose-200/90'
    case 'deleted':
    case 'missing':
      return 'bg-white/10 text-white/45'
    default:
      return 'bg-white/10 text-white/50'
  }
}

function countFiles(node: RemoteNode): number {
  return node.files.length + node.dirs.reduce((n, d) => n + countFiles(d), 0)
}

function DirBranch({
  node,
  depth,
  drives,
  defaultOpen,
}: {
  node: RemoteNode
  depth: number
  drives: Map<string, DriveTarget>
  defaultOpen: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const total = countFiles(node)
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-1 py-0.5 text-left hover:bg-white/5 rounded"
        style={{ paddingLeft: `${depth * 14}px` }}
      >
        {open ? (
          <ChevronDown className="w-3 h-3 text-white/35 shrink-0" />
        ) : (
          <ChevronRight className="w-3 h-3 text-white/35 shrink-0" />
        )}
        <Folder className="w-3.5 h-3.5 text-sky-300/60 shrink-0" />
        <span className="text-white/70 text-xs truncate" title={node.path}>
          {node.name}
        </span>
        <span className="text-white/30 text-[11px] font-mono tabular-nums ml-1">{total} 项</span>
      </button>
      {open && (
        <div>
          {node.dirs.map((child) => (
            <DirBranch key={child.path} node={child} depth={depth + 1} drives={drives} defaultOpen={defaultOpen} />
          ))}
          {node.files.map((record) => (
            <FileRow key={record.id} record={record} depth={depth + 1} drives={drives} />
          ))}
        </div>
      )}
    </div>
  )
}

/** 目标徽标配色：按后端区分，同一文件在两盘的记录一眼能分开 */
function backendChipClass(backend?: string): string {
  const value = String(backend || '').toLowerCase()
  if (value === 'lanzou') return 'bg-sky-400/15 text-sky-200/80'
  if (value === 'webdav') return 'bg-violet-400/20 text-violet-200/85'
  return 'bg-white/10 text-white/50'
}

function FileRow({
  record,
  depth,
  drives,
}: {
  record: CopyRecord
  depth: number
  drives: Map<string, DriveTarget>
}) {
  const entry = drives.get(record.targetId)
  const link = copyLinkOf(record, entry)
  const published = formatMtime(record.publishedAt)
  const targetName = entry?.label || entry?.dir || record.targetId
  return (
    <div
      className="flex items-center gap-1.5 py-0.5 pr-1 rounded hover:bg-white/5 flex-wrap"
      style={{ paddingLeft: `${depth * 14 + 18}px` }}
    >
      <FileIcon className="w-3.5 h-3.5 text-white/40 shrink-0" />
      <span className="text-white/75 text-xs truncate" title={record.remotePath}>
        {record.remoteName || record.remotePath.split('/').pop()}
      </span>
      <span className={`shrink-0 px-1 py-0.5 rounded text-[10px] leading-none ${statusClass(record.status)}`}>
        {statusText(record.status)}
      </span>
      <span
        className={`shrink-0 px-1 py-0.5 rounded text-[10px] leading-none ${backendChipClass(entry?.backend || record.targetKind)}`}
        title={[record.targetId, entry?.backend, entry?.label, entry?.url].filter(Boolean).join(' · ')}
      >
        {targetName}
      </span>
      <span className="text-white/35 text-[11px] font-mono tabular-nums shrink-0">{formatSize(record.size ?? 0)}</span>
      <span className="text-white/30 text-[11px] truncate max-w-[40%]" title={record.remotePath}>
        {record.remotePath}
      </span>
      {published && <span className="text-white/25 text-[11px] shrink-0">发布 {published}</span>}
      {link.url && (
        <a
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 flex items-center gap-0.5 text-sky-300/70 hover:text-sky-200 text-[11px]"
          title={link.needAuth ? `${link.url}\nWebDAV 接口地址：浏览器会弹认证框，用网盘账号登录` : link.url}
        >
          <ExternalLink className="w-3 h-3" />
          打开{link.code ? ` · 提取码 ${link.code}` : ''}
          {link.needAuth ? '（需认证）' : ''}
        </a>
      )}
    </div>
  )
}

export function CopyModal({
  title,
  subtitle,
  records,
  drives,
  onClose,
}: {
  title: string
  subtitle?: string
  records: CopyRecord[]
  drives: Map<string, DriveTarget>
  onClose: () => void
}) {
  const tree = useMemo(() => buildRemoteTree(records), [records])
  const targets = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of records) counts.set(r.targetId, (counts.get(r.targetId) || 0) + 1)
    return [...counts.entries()]
  }, [records])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4" onClick={onClose}>
      <div
        className="w-[min(94vw,760px)] max-h-[80vh] flex flex-col rounded-xl bg-[#1b1f27] border border-white/10 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-white/10">
          <Folder className="w-4 h-4 text-sky-300/70 shrink-0" />
          <div className="min-w-0">
            <div className="text-white/90 text-sm font-medium truncate" title={title}>
              {title}
            </div>
            <div className="text-white/40 text-[11px] truncate">
              {subtitle || `${records.length} 条副本记录`}
              {targets.length > 0 && ` · ${targets.length} 个目标`}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto shrink-0 text-white/40 hover:text-white p-1"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-3 py-2 flex items-center gap-1.5 flex-wrap text-[11px] text-white/40">
          {targets.map(([targetId, n]) => {
            const entry = drives.get(targetId)
            const name = entry?.label || entry?.dir || targetId.split(/[\\/]/).pop() || targetId
            const quota = quotaText(entry)
            const text = `${name} · ${n}${quota ? ` · ${quota}` : ''}`
            const title = [targetId, entry?.backend, entry?.label, entry?.url, quota].filter(Boolean).join(' · ')
            return entry?.url ? (
              <a
                key={targetId}
                href={entry.url}
                target="_blank"
                rel="noopener noreferrer"
                className="px-1.5 py-0.5 rounded bg-white/5 text-white/55 hover:bg-white/10 hover:text-white/85 underline decoration-transparent hover:decoration-current decoration-dotted"
                title={`${title}\n点开在新窗口打开网盘地址`}
                onClick={(e) => e.stopPropagation()}
              >
                {text}
              </a>
            ) : (
              <span key={targetId} className="px-1.5 py-0.5 rounded bg-white/5 text-white/45" title={title}>
                {text}
              </span>
            )
          })}
          <span className="text-white/25">远端路径只写一次；内容变了就是另一条记录</span>
        </div>

        <div className="px-2 pb-3 overflow-auto">
          {records.length === 0 ? (
            <div className="text-white/35 text-xs px-2 py-6 text-center">没有副本记录</div>
          ) : (
            <>
              {tree.dirs.map((dir) => (
                <DirBranch key={dir.path} node={dir} depth={0} drives={drives} defaultOpen />
              ))}
              {tree.files.map((record) => (
                <FileRow key={record.id} record={record} depth={0} drives={drives} />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
