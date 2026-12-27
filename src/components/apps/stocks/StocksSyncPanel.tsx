/**
 * 关注股票的「数据同步组」面板（照 fridge / bookkeeping / golf 的同一套）。
 *
 * 用 zen-fs-config-ui 的 SyncGroupConfigurator 配置 appId=`stocks` 的数据同步后端；
 * 连上后把 live 数据组交给 stocks-sync，驱动独立库（onenav-stocks）的双向同步。
 * 同步组里只有自选清单与成本/分组/备注，行情快照不入组（避免盘中刷新刷爆仓库）。
 *
 * 「后端级同步进度」：组件的组卡片只给组级汇总（同步对几个、空闲/同步中），
 * 这里补上每个后端自己的本轮进度（第几个/共几个文件、正在处理哪个文件）——
 * 数据来自 `group.getBackendSyncStates()`（`syncProgress`）与 `getSyncStatuses()`，
 * 拿不到就只说「同步中」，不伪造百分比。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { DataGroupChoiceList, SyncGroupConfigurator } from 'zen-fs-config-ui/react'
import {
  collectDataGroupCandidates,
  ensureDataGroup,
  registerFsConfigBackends,
  setPreferredDataGroupId,
  type DataGroupCandidate,
} from '@/lib/fs-config-backends'
import {
  attachStocksDataGroup,
  detachStocksDataGroup,
  getStocksSyncError,
  syncStocksNow,
} from '@/lib/stocks-sync'
import { buildSyncOverview, type SyncOverview, type SyncRow } from '@/lib/stocks-sync-progress'

const APP_ID = 'stocks'
const DATA_PATH = '/stocks'
/** 轮询间隔：进度事件是推的，但 watcher 触发的同步不一定有事件，兜底看一眼 */
const POLL_MS = 1000
/** 事件合并窗口：zen-fs-sync 自带 120ms 节流，这里再合一次避免重渲染抖 */
const EVENT_COALESCE_MS = 160

interface Props {
  /** 数据组连上并完成首轮同步后回调（页面据此重读独立库） */
  onReady?: () => void
}

const STATE_TEXT: Record<SyncRow['state'], string> = {
  syncing: '同步中',
  idle: '空闲',
  paused: '已暂停',
  error: '出错',
  unpaired: '未连接',
  readonly: '只读',
}

const STATE_CLASS: Record<SyncRow['state'], string> = {
  syncing: 'bg-sky-500/20 text-sky-300',
  idle: 'bg-white/10 text-white/60',
  paused: 'bg-amber-500/20 text-amber-300',
  error: 'bg-red-500/20 text-red-300',
  unpaired: 'bg-white/10 text-white/40',
  readonly: 'bg-violet-500/20 text-violet-300',
}

function SyncProgressList({ overview }: { overview: SyncOverview | null }) {
  if (!overview) return null
  if (overview.rows.length === 0) {
    return <p className="text-xs text-white/40">这个组还没有后端，下面加一个 RemoteStorage / Gitee 后端即可开始同步。</p>
  }
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-white/70">
        <span className="font-mono">{overview.headline}</span>
      </p>
      {overview.rows.map((r) => (
        <div key={r.backendId} className="rounded bg-white/5 px-2 py-1.5">
          <div className="flex items-center gap-2 text-xs">
            <span className={`rounded px-1.5 py-0.5 ${STATE_CLASS[r.state]}`}>{STATE_TEXT[r.state]}</span>
            <span className="truncate" title={r.backendId}>
              {r.name}
            </span>
            {r.progressText && <span className="ml-auto shrink-0 font-mono tabular-nums text-white/70">{r.progressText}</span>}
          </div>
          {r.ratio !== null && (
            <div className="mt-1 h-1 overflow-hidden rounded bg-white/10">
              <div className="h-full bg-sky-400 transition-[width] duration-200" style={{ width: `${Math.round(r.ratio * 100)}%` }} />
            </div>
          )}
          {r.currentPath && (
            <p className="mt-1 truncate font-mono text-[11px] text-white/35" title={r.currentPath}>
              {r.currentPath}
            </p>
          )}
          {r.note && <p className="mt-1 text-[11px] text-white/45">{r.note}</p>}
        </div>
      ))}
    </div>
  )
}

export default function StocksSyncPanel({ onReady }: Props) {
  const [ready, setReady] = useState(false)
  const [message, setMessage] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [choices, setChoices] = useState<DataGroupCandidate[]>([])
  const [busy, setBusy] = useState(false)
  const [uiNonce, setUiNonce] = useState(0)
  const [groupNonce, setGroupNonce] = useState(0)
  const [overview, setOverview] = useState<SyncOverview | null>(null)
  const coreRef = useRef<{ getConnection?: () => any } | null>(null)
  const groupRef = useRef<any>(null)

  useEffect(() => {
    registerFsConfigBackends()
    return () => {
      groupRef.current = null
      detachStocksDataGroup()
    }
  }, [])

  /** 读一次后端级进度（组已销毁时静默跳过） */
  const readOverview = useCallback(() => {
    const g = groupRef.current
    if (!g) {
      setOverview(null)
      return
    }
    try {
      const backends = typeof g.listBackends === 'function' ? g.listBackends() : []
      const states = typeof g.getBackendSyncStates === 'function' ? g.getBackendSyncStates() : undefined
      const statuses = typeof g.getSyncStatuses === 'function' ? g.getSyncStatuses() : undefined
      setOverview(buildSyncOverview({ backends, states, statuses }))
    } catch {
      // 组在切换中被销毁：保留上一帧，等下一次 attach 重置
    }
  }, [])

  // 轮询 + 同步事件即时刷新
  useEffect(() => {
    if (!ready) {
      setOverview(null)
      return
    }
    const g = groupRef.current
    readOverview()
    const timer = setInterval(readOverview, POLL_MS)
    let coalesce: ReturnType<typeof setTimeout> | null = null
    let off: (() => void) | undefined
    if (g && typeof g.onSyncEvent === 'function') {
      off = g.onSyncEvent(() => {
        if (coalesce) return
        coalesce = setTimeout(() => {
          coalesce = null
          readOverview()
        }, EVENT_COALESCE_MS)
      })
    }
    return () => {
      clearInterval(timer)
      if (coalesce) clearTimeout(coalesce)
      off?.()
    }
  }, [ready, groupNonce, readOverview])

  const attach = useCallback(
    async (group: any) => {
      if (!group) {
        groupRef.current = null
        setReady(false)
        setMessage('没有可用的 stocks 数据组')
        return
      }
      setBusy(true)
      const id = String(group.groupId ?? '')
      try {
        groupRef.current = group
        await attachStocksDataGroup(group)
        setActiveId(id)
        setReady(true)
        setGroupNonce((n) => n + 1)
        const err = getStocksSyncError()
        setMessage(err ? `已挂载 ${id.slice(0, 8)}…，同步失败：${err}` : `已挂载 ${id.slice(0, 8)}… · 已同步`)
        onReady?.()
      } catch (e) {
        setReady(false)
        setMessage(`挂载失败：${String(e)}`)
      } finally {
        setBusy(false)
      }
    },
    [onReady],
  )

  const refresh = useCallback(
    async (detail?: any) => {
      const conn = detail ?? coreRef.current?.getConnection?.()
      const { group: picked, candidates: cands, created, descriptorsUnavailable } = await ensureDataGroup(conn, APP_ID, {
        preferPath: DATA_PATH,
      })
      setChoices(cands)
      if (!picked) {
        groupRef.current = null
        detachStocksDataGroup()
        setReady(false)
        setActiveId(null)
        setMessage(
          descriptorsUnavailable
            ? '有 stocks 数据组描述符但本机加载失败（后端不可用？），暂不创建默认组以免覆盖远端组'
            : `有 ${cands.length} 个候选组但无法判定，请在上面点选正确的组`,
        )
        return
      }
      await attach(picked)
      if (created) {
        setUiNonce((n) => n + 1)
        setMessage(
          '已创建本机默认数据组 default（仅本地 IndexedDB，还没接远端后端，暂不跨设备同步）· 自选已保存到该组；' +
            '在下方给它添加 RemoteStorage/Gitee 后端即可跨设备同步',
        )
      }
    },
    [attach],
  )

  const onConnected = useCallback(
    (data: any) => {
      refresh(data).catch((e) => {
        setReady(false)
        setMessage(`连接失败：${String(e)}`)
      })
    },
    [refresh],
  )

  const onBackendAdded = useCallback(() => void refresh(undefined), [refresh])
  const onDataGroupCreated = useCallback(
    async (data: any) => {
      if (data?.groupId) setPreferredDataGroupId(APP_ID, String(data.groupId))
      if (data?.dataGroup?.fs?.promises) {
        await attach(data.dataGroup)
        const conn = coreRef.current?.getConnection?.()
        setChoices(await collectDataGroupCandidates(conn, APP_ID, DATA_PATH))
        return
      }
      await refresh(undefined)
    },
    [attach, refresh],
  )
  const onError = useCallback((data: any) => setMessage(`配置错误：${data?.message ?? ''}`), [])
  const onPick = useCallback(
    (id: string) => {
      const cand = choices.find((c) => c.id === id)
      if (!cand) return
      setPreferredDataGroupId(APP_ID, id)
      void attach(cand.group)
    },
    [choices, attach],
  )

  /**
   * 立即同步：
   * 1. `syncStocksNow()` 只把 PouchDB 写成数据组的整库快照（本地那一跳）；
   * 2. 数据组再把这批文件推给各后端，所以还要 `group.flush()` —— 不加这步，
   *    「同步完成」并不代表远端已经拿到。
   */
  const manualSync = useCallback(async () => {
    if (busy) return
    setBusy(true)
    try {
      const ok = await syncStocksNow()
      if (!ok) {
        setMessage(`同步失败：${getStocksSyncError() ?? '数据组未连接'}`)
        return
      }
      const g = groupRef.current
      if (g && typeof g.flush === 'function') {
        try {
          await g.flush()
          readOverview()
          setMessage('同步完成（本地快照已写入，并已推送到各后端）')
        } catch (e) {
          readOverview()
          setMessage(`本地快照已写入，但后端推送失败：${String(e)}`)
        }
      } else {
        setMessage('同步完成（本地快照已写入；后端由监听自动推送）')
      }
      onReady?.()
    } finally {
      setBusy(false)
    }
  }, [busy, onReady, readOverview])

  return (
    <details className="rounded-lg border border-white/10 bg-white/5 p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        数据同步组（appId: stocks）{ready ? `· 已连接 ${activeId ? activeId.slice(0, 8) : ''}` : '· 未连接'}
        {ready && overview ? ` · ${overview.headline}` : ''}
      </summary>
      <div className="mt-3 space-y-2">
        <p className="text-xs text-white/50">
          自选清单存独立库（onenav-stocks），经此数据同步组备份到远端；行情快照只留在本机，不写入同步组。
        </p>
        <DataGroupChoiceList
          appId={APP_ID}
          candidates={choices}
          activeId={activeId}
          onPick={onPick}
          busy={busy}
          dataPath={DATA_PATH}
        />
        <div className="max-h-96 overflow-auto rounded bg-white/5 p-2">
          <SyncGroupConfigurator
            key={uiNonce}
            appId={APP_ID}
            onCoreReady={(core) => {
              coreRef.current = core
            }}
            onConnected={onConnected}
            onBackendAdded={onBackendAdded}
            onDataGroupCreated={onDataGroupCreated}
            onError={onError}
          />
        </div>
        {ready && (
          <div className="rounded border border-white/10 bg-black/20 p-2">
            <p className="mb-1.5 text-xs font-medium text-white/70">后端同步进度</p>
            <SyncProgressList overview={overview} />
          </div>
        )}
        <div className="flex items-center gap-2">
          <button onClick={manualSync} disabled={!ready || busy} className="rounded bg-emerald-600 px-3 py-1 disabled:opacity-40">
            {busy ? '同步中…' : '立即同步'}
          </button>
          {activeId && <span className="font-mono text-xs text-white/40">组 {activeId}</span>}
        </div>
        {message && <p className="text-xs opacity-80">{message}</p>}
      </div>
    </details>
  )
}
