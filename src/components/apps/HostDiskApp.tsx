// 设备监控应用 UI 层。
// 状态机：loading / error（含「去连接」引导）/ empty / data。
// 手动刷新（Q6：无自动刷新）；在线徽标；磁盘子卡片 + 分区映射；敏感字段密码遮罩 + 点击揭示（Q8）。

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Server,
  RefreshCw,
  Wifi,
  WifiOff,
  Eye,
  EyeOff,
  AlertTriangle,
  Plug,
  HardDrive,
  Cpu,
  ShieldAlert,
} from 'lucide-react'
import { fetchUfsNodesRaw, RsNotConnectedError, RsAuthError } from './hostmonitor/fetch'
import { getSavedStorageCredentials, getStorageCredentials, reauthorizeForUfsNodes } from '@/lib/remotestorage-connection'
import { normalizeUfsNodes, filterHostsByDiskInfo, formatLastAccess } from './hostmonitor/normalize'
import { readHostSnapshot, writeHostSnapshot } from './hostmonitor/cache'
import { RS_SYNCED_EVENT } from '@/lib/app-host-sync'
import type { DiskInfoFilter } from './hostmonitor/normalize'
import type { ControlNodeView, DiskView, HostView, LogicalDiskView, SensitiveField } from './hostmonitor/types'

type LoadState = 'loading' | 'error' | 'empty' | 'data'

export default function HostDiskApp() {
  const [state, setState] = useState<LoadState>('loading')
  const [hosts, setHosts] = useState<HostView[]>([])
  const [controlNodes, setControlNodes] = useState<ControlNodeView[]>([])
  const [errorMsg, setErrorMsg] = useState('')
  const [errorCode, setErrorCode] = useState('')
  const [diskFilter, setDiskFilter] = useState<DiskInfoFilter>('all')
  // 本机快照时间戳：非 null 表示当前画的是缓存（后端还没读到），读到后端后自动换成实时数据。
  const [cacheAt, setCacheAt] = useState<number | null>(null)
  // 后台引导（建连接）是否已经结束：结束后仍读不到就不再等，直接落成「未连接」面板。
  // 用它而不是只看事件：引导可能比本页首次读取更快（connect 模式只建连接，不跑主库同步），
  // 此时事件先到、随后的读取失败若还置 loading，就会永远停在「加载中…」。
  const bootFinished = useRef(false)

  const load = useCallback(async () => {
    setErrorMsg('')
    setErrorCode('')

    // 1) 先画本机快照，别空等 RemoteStorage 连接/同步（应用页要求「本地缓存先打开」）。
    let showedCache = false
    try {
      const snap = await readHostSnapshot()
      if (snap) {
        setHosts(snap.hosts)
        setControlNodes(snap.controlNodes)
        setCacheAt(snap.at)
        setState(snap.hosts.length > 0 || snap.controlNodes.length > 0 ? 'data' : 'loading')
        showedCache = snap.hosts.length > 0 || snap.controlNodes.length > 0
      }
    } catch {
      /* 缓存不可用就当没有 */
    }
    if (!showedCache) setState('loading')

    // 2) 再从后端拉最新数据
    try {
      const raws = await fetchUfsNodesRaw()
      const { hosts: hs, controlNodes: cns } = normalizeUfsNodes(raws)
      setHosts(hs)
      setControlNodes(cns)
      setCacheAt(null)
      setState(hs.length > 0 || cns.length > 0 ? 'data' : 'empty')
      // 读到新数据才刷新快照；写失败不影响浏览
      void writeHostSnapshot(hs, cns)
    } catch (e) {
      if (e instanceof RsAuthError) {
        // 一次性自动重授权：仅对「已连接但缺 ufs-nodes 作用域」的 401 触发，防止死循环。
        // 若服务商未真正升级 scope 而再次 401，flag 已置位 → 退回手动「目录权限不足」面板。
        const REAUTH_FLAG = 'onenav:rs-ufs-reauth-attempted'
        if (!sessionStorage.getItem(REAUTH_FLAG)) {
          sessionStorage.setItem(REAUTH_FLAG, '1')
          if (reauthorizeForUfsNodes()) {
            // 已发起完整 OAuth 跳转，页面即将离开，不再设置错误态。
            return
          }
        }
        setErrorCode('AUTH')
        setErrorMsg(e.message)
      } else if (e instanceof RsNotConnectedError) {
        setErrorCode(e.code)
        setErrorMsg(e.message)
      } else {
        setErrorCode('UNKNOWN')
        setErrorMsg(e instanceof Error ? e.message : String(e))
      }
      // 有缓存时继续显示缓存内容，只在顶部提示「未连上/读取失败」，不整页报错。
      if (!showedCache) {
        // 未连接不是最终结论：应用页挂载时后台 bootstrap 可能仍在连接中（页面不再等它）。
        // 先保持加载态，等 RS_SYNCED_EVENT 明确「有凭据 → 重新拉」/「无凭据 → 才落成未连接面板」；
        // 若引导已结束（事件先到），则本次读取失败就是结论，直接落成未连接面板。
        setState(e instanceof RsNotConnectedError && !bootFinished.current ? 'loading' : 'error')
      }
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // 后台「连接 + 初始同步」结束后重新拉一次：此时凭据/连接才真正就绪，
  // 页面据此把缓存内容换成同步后的最新数据。
  useEffect(() => {
    const onSynced = () => {
      bootFinished.current = true
      const creds = getStorageCredentials() || getSavedStorageCredentials()
      if (creds) {
        void load()
        return
      }
      // 连接尝试结束仍无凭据：把等待态落成明确的「未连接」面板（已有缓存/数据则保持）
      setState((prev) => (prev === 'data' ? prev : 'error'))
    }
    window.addEventListener(RS_SYNCED_EVENT, onSynced)
    return () => window.removeEventListener(RS_SYNCED_EVENT, onSynced)
  }, [load])

  const withDiskCount = hosts.filter((h) => h.disks.length > 0).length
  const noDiskCount = hosts.length - withDiskCount
  const visibleHosts = filterHostsByDiskInfo(hosts, diskFilter)

  return (
    <div className="max-w-3xl mx-auto px-4 py-5 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h1 className="text-white/90 font-medium flex items-center gap-2">
            <Cpu className="w-4 h-4 text-white/50" />
            设备监控
          </h1>
          {cacheAt != null && (
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/45">
              缓存 · {formatCacheAt(cacheAt)}
            </span>
          )}
        </div>
        <button
          onClick={load}
          className="px-3 py-1.5 rounded-lg text-xs bg-white/5 text-white/70 hover:bg-white/15 hover:text-white flex items-center gap-1.5 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          刷新
        </button>
      </div>

      {/* 已显示缓存、但后端读取失败/未连接：只做顶部提示，不挡内容 */}
      {state === 'data' && errorCode && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-100">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span className="flex-1 leading-relaxed">
            当前显示的是本机缓存，未能读取后端最新数据：{errorMsg || errorCode}
          </span>
          <button
            onClick={load}
            className="shrink-0 rounded border border-amber-200/30 px-2 py-0.5 hover:bg-white/10"
          >
            重试
          </button>
        </div>
      )}

      {state === 'loading' && <LoadingState />}
      {state === 'error' && <ErrorState code={errorCode} message={errorMsg} onRetry={load} />}
      {state === 'empty' && <EmptyState onRetry={load} />}
      {state === 'data' && (
        <div className="space-y-5">
          {/* 在线设备置顶：控制节点（当前为在线设备）渲染在最上方 */}
          {controlNodes.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-white/40 text-xs px-1">
                <ShieldAlert className="w-3.5 h-3.5" />
                控制节点（敏感凭证已遮罩，点击揭示）
              </div>
              {controlNodes.map((n) => (
                <ControlNodeCard key={n.uuid} node={n} />
              ))}
            </div>
          )}
          {/* 磁盘信息过滤：区分有 / 无磁盘信息的主机 */}
          <div className="flex items-center gap-2 text-xs">
            <span className="text-white/40 shrink-0">筛选</span>
            <div className="flex items-center gap-1 bg-white/5 rounded-lg p-1">
              <FilterChip active={diskFilter === 'all'} label={`全部 ${hosts.length}`} onClick={() => setDiskFilter('all')} />
              <FilterChip active={diskFilter === 'with-disk'} label={`有磁盘 ${withDiskCount}`} onClick={() => setDiskFilter('with-disk')} />
              <FilterChip active={diskFilter === 'no-disk'} label={`无磁盘 ${noDiskCount}`} onClick={() => setDiskFilter('no-disk')} />
            </div>
          </div>

          <div className="space-y-3">
            {visibleHosts.length === 0 ? (
              <div className="text-white/30 text-sm text-center py-8">当前筛选无匹配的主机</div>
            ) : (
              visibleHosts.map((h) => (
                <HostCard key={h.uuid} host={h} />
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ── 状态小组件 ──

/** 缓存时间文案：当天只显示 HH:MM，跨天显示 MM-DD HH:MM */
function formatCacheAt(at: number): string {
  const d = new Date(at)
  const sameDay = d.toDateString() === new Date().toDateString()
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? hhmm : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hhmm}`
}

function FilterChip({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap ${
        active ? 'bg-sky-500/80 text-white' : 'text-white/55 hover:text-white hover:bg-white/10'
      }`}
    >
      {label}
    </button>
  )
}

function LoadingState() {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-white/40 gap-3">
      <RefreshCw className="w-6 h-6 animate-spin" />
      <span className="text-sm">加载中…</span>
    </div>
  )
}

function EmptyState({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="rounded-xl bg-white/5 border border-white/10 p-6 text-center space-y-3">
      <Server className="w-8 h-8 text-white/40 mx-auto" />
      <div className="text-white/70">ufs-nodes 下暂无主机 / 磁盘数据</div>
      <div className="text-white/40 text-xs">确认 home_cloud 已向 RemoteStorage 写入主机心跳或磁盘 SMART 后重试。</div>
      <button
        onClick={onRetry}
        className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white/80 text-sm"
      >
        重试
      </button>
    </div>
  )
}

function ErrorState({ code, message, onRetry }: { code: string; message: string; onRetry: () => void }) {
  // 已连接、但当前令牌缺 ufs-nodes 作用域（服务端 401）——需断开重连换取新令牌。
  if (code === 'AUTH') {
    return (
      <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 p-6 text-center space-y-3">
        <ShieldAlert className="w-8 h-8 text-amber-300/80 mx-auto" />
        <div className="text-amber-100">目录权限不足</div>
        <div className="text-white/55 text-sm leading-relaxed">
          已连接 RemoteStorage，但当前令牌缺少 <span className="font-mono text-amber-200">ufs-nodes</span> 目录的读权限，
          因此无法读取主机 / 磁盘数据（服务端返回 401）。
        </div>
        <div className="text-white/45 text-xs leading-relaxed text-left mx-auto max-w-sm">
          解决：在 OneNav 主页「断开 RemoteStorage」，再用同一账号（user@host）重新连接一次——
          OAuth 会请求新的权限范围，新令牌即可读取 ufs-nodes。重新连接后点「刷新」。
        </div>
        <div className="flex justify-center gap-2">
          <button
            onClick={() => {
              window.location.href = '../../index.html'
            }}
            className="px-4 py-2 rounded-lg bg-sky-500/80 hover:bg-sky-500 text-white text-sm"
          >
            去主页重新连接
          </button>
          <button
            onClick={onRetry}
            className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white/80 text-sm"
          >
            刷新
          </button>
        </div>
      </div>
    )
  }
  if (code === 'NOT_CONNECTED') {
    return (
      <div className="rounded-xl bg-white/5 border border-white/10 p-6 text-center space-y-3">
        <Plug className="w-8 h-8 text-white/40 mx-auto" />
        <div className="text-white/80">未连接远程存储</div>
        <div className="text-white/45 text-sm">无法读取主机 / 磁盘数据。请在主页完成 RemoteStorage 连接后重试。</div>
        <div className="flex justify-center gap-2">
          <button
            onClick={() => {
              window.location.href = '../../index.html'
            }}
            className="px-4 py-2 rounded-lg bg-sky-500/80 hover:bg-sky-500 text-white text-sm"
          >
            去连接
          </button>
          <button
            onClick={onRetry}
            className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white/80 text-sm"
          >
            重试
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="rounded-xl bg-rose-500/10 border border-rose-400/30 p-6 text-center space-y-3">
      <AlertTriangle className="w-8 h-8 text-rose-400/70 mx-auto" />
      <div className="text-rose-200">加载失败</div>
      <div className="text-white/45 text-sm break-all">{message}</div>
      <button
        onClick={onRetry}
        className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white/80 text-sm"
      >
        重试
      </button>
    </div>
  )
}

function OnlineBadge({ online }: { online: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] ${
        online ? 'bg-emerald-500/20 text-emerald-200' : 'bg-white/10 text-white/40'
      }`}
    >
      {online ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
      {online ? '在线' : '离线'}
    </span>
  )
}

function Info({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex gap-1 min-w-0">
      <span className="text-white/30 shrink-0">{label}</span>
      <span className="text-white/60 truncate">{value ?? '—'}</span>
    </div>
  )
}

function SensitiveRow({ field }: { field: SensitiveField }) {
  const [revealed, setRevealed] = useState(false)
  const masked = '•'.repeat(Math.min(Math.max(field.value.length, 4), 16))
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-amber-200/80 w-20 shrink-0">{field.label}</span>
      <span className="text-amber-100 font-mono flex-1 truncate">{revealed ? field.value : masked}</span>
      <button
        onClick={() => setRevealed((v) => !v)}
        className="text-amber-200/70 hover:text-amber-100 shrink-0"
        title={revealed ? '隐藏' : '揭示'}
      >
        {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
      </button>
    </div>
  )
}

function HealthBadge({ health, hasSmart }: { health: string | null; hasSmart: boolean }) {
  if (!hasSmart) {
    return <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-white/40">无 SMART</span>
  }
  const ok = (health ?? '').toUpperCase() === 'PASSED'
  return (
    <span
      className={`text-[10px] px-1.5 py-0.5 rounded ${
        ok ? 'bg-emerald-500/20 text-emerald-200' : 'bg-rose-500/20 text-rose-200'
      }`}
    >
      {health ?? '未知'}
    </span>
  )
}

function LogicalRow({ l }: { l: LogicalDiskView }) {
  const pct = l.usagePercent
  const barColor =
    pct == null
      ? 'bg-white/20'
      : pct >= 90
        ? 'bg-rose-500/70'
        : pct >= 70
          ? 'bg-amber-500/70'
          : 'bg-emerald-500/70'
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-white/70 font-mono w-10 shrink-0">{l.deviceId}</span>
      <span className="text-white/45 truncate flex-1">
        {l.volumeName}
        {l.fileSystem ? ` · ${l.fileSystem}` : ''}
      </span>
      <div className="w-16 h-1.5 rounded bg-white/10 overflow-hidden shrink-0">
        <div className={barColor} style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%`, height: '100%' }} />
      </div>
      <span className="text-white/55 w-10 text-right shrink-0">{pct != null ? `${pct}%` : ''}</span>
    </div>
  )
}

function DiskCard({ disk }: { disk: DiskView }) {
  return (
    <div className="rounded-lg bg-white/[0.03] border border-white/10 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <HardDrive className="w-3.5 h-3.5 text-white/40 shrink-0" />
          <span className="text-white/85 text-sm truncate">{disk.model ?? disk.serial}</span>
        </div>
        <HealthBadge health={disk.health} hasSmart={disk.hasSmart} />
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-white/45">
        <Info label="序列号" value={disk.serial} />
        <Info label="容量" value={disk.capacity} />
        <Info label="接口" value={disk.interfaceType} />
        <Info label="介质" value={disk.mediaType} />
        <Info label="温度" value={disk.temperature != null ? `${disk.temperature}℃` : null} />
        <Info label="分区数" value={disk.partitions != null ? String(disk.partitions) : null} />
      </div>

      {disk.logicalDisks.length > 0 && (
        <div className="space-y-1">
          <div className="text-white/40 text-[11px]">分区映射</div>
          {disk.logicalDisks.map((l) => (
            <LogicalRow key={l.deviceId} l={l} />
          ))}
        </div>
      )}
    </div>
  )
}

function HostCard({ host }: { host: HostView }) {
  const lastAccessText = formatLastAccess(host)
  return (
    <div className="rounded-xl bg-white/5 border border-white/10 p-4 space-y-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <Server className="w-4 h-4 text-white/50 shrink-0" />
          <span className="text-white/90 font-medium truncate">{host.name ?? host.uuid}</span>
          <OnlineBadge online={host.online} />
        </div>
        <div className="text-white/40 text-xs mt-1 space-y-0.5">
          <div className="font-mono break-all">UUID: {host.uuid}</div>
          {host.localIp && <div>局域网 IP: {host.localIp}</div>}
          {(host.platform || host.hostname) && (
            <div>
              {host.platform}
              {host.platformVersion ? ` ${host.platformVersion}` : ''}
              {host.hostname ? ` · ${host.hostname}` : ''}
              {host.machine ? ` · ${host.machine}` : ''}
            </div>
          )}
          {lastAccessText && <div>采集时间: {lastAccessText}</div>}
        </div>
      </div>

      {host.sensitive.length > 0 && (
        <div className="rounded-lg bg-amber-500/10 border border-amber-400/20 p-2 space-y-1">
          <div className="text-amber-200 text-xs flex items-center gap-1">
            <AlertTriangle className="w-3 h-3" /> 敏感信息（点击揭示）
          </div>
          {host.sensitive.map((s) => (
            <SensitiveRow key={s.label} field={s} />
          ))}
        </div>
      )}

      {host.disks.length === 0 ? (
        <div className="text-white/30 text-xs">暂无磁盘数据</div>
      ) : (
        <div className="space-y-2">
          {host.disks.map((d) => (
            <DiskCard key={d.serial} disk={d} />
          ))}
        </div>
      )}
    </div>
  )
}

function ControlNodeCard({ node }: { node: ControlNodeView }) {
  const lastAccessText = formatLastAccess(node)
  return (
    <div className="rounded-xl bg-amber-500/[0.07] border border-amber-400/20 p-4 space-y-2">
      <div className="flex items-center gap-2 min-w-0">
        <ShieldAlert className="w-4 h-4 text-amber-300/80 shrink-0" />
        <span className="text-amber-100/90 font-medium truncate">{node.name ?? node.uuid}</span>
        <OnlineBadge online={node.online} />
      </div>
      <div className="text-white/40 text-xs font-mono break-all">UUID: {node.uuid}</div>
      {lastAccessText && <div>采集时间: {lastAccessText}</div>}
      {node.sensitive.length > 0 ? (
        <div className="rounded-lg bg-amber-500/10 border border-amber-400/20 p-2 space-y-1">
          {node.sensitive.map((s) => (
            <SensitiveRow key={s.label} field={s} />
          ))}
        </div>
      ) : (
        <div className="text-white/30 text-xs">无敏感凭证</div>
      )}
      {node.disks.length > 0 ? (
        <div className="space-y-2">
          {node.disks.map((d) => (
            <DiskCard key={d.serial} disk={d} />
          ))}
        </div>
      ) : (
        <div className="text-white/30 text-xs">暂无磁盘数据</div>
      )}
    </div>
  )
}