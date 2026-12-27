/**
 * 关注股票的「数据同步组」面板（照 fridge / bookkeeping / golf 的同一套）。
 *
 * 用 zen-fs-config-ui 的 SyncGroupConfigurator 配置 appId=`stocks` 的数据同步后端；
 * 连上后把 live 数据组交给 stocks-sync，驱动独立库（onenav-stocks）的双向同步。
 * 同步组里只有自选清单与成本/分组/备注，行情快照不入组（避免盘中刷新刷爆仓库）。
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

const APP_ID = 'stocks'
const DATA_PATH = '/stocks'

interface Props {
  /** 数据组连上并完成首轮同步后回调（页面据此重读独立库） */
  onReady?: () => void
}

export default function StocksSyncPanel({ onReady }: Props) {
  const [ready, setReady] = useState(false)
  const [message, setMessage] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [choices, setChoices] = useState<DataGroupCandidate[]>([])
  const [busy, setBusy] = useState(false)
  const [uiNonce, setUiNonce] = useState(0)
  const coreRef = useRef<{ getConnection?: () => any } | null>(null)

  useEffect(() => {
    registerFsConfigBackends()
    return () => detachStocksDataGroup()
  }, [])

  const attach = useCallback(
    async (group: any) => {
      if (!group) {
        setReady(false)
        setMessage('没有可用的 stocks 数据组')
        return
      }
      setBusy(true)
      const id = String(group.groupId ?? '')
      try {
        await attachStocksDataGroup(group)
        setActiveId(id)
        setReady(true)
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
          '已创建本机默认数据组 default（仅本地 IndexedDB，不参与远端同步）· 自选已保存到该组；' +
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
  const manualSync = useCallback(async () => {
    const ok = await syncStocksNow()
    setMessage(ok ? '同步完成' : `同步失败：${getStocksSyncError() ?? '数据组未连接'}`)
    if (ok) onReady?.()
  }, [onReady])

  return (
    <details className="rounded-lg border border-white/10 bg-white/5 p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        数据同步组（appId: stocks）{ready ? `· 已连接 ${activeId ? activeId.slice(0, 8) : ''}` : '· 未连接'}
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
        <div className="flex items-center gap-2">
          <button onClick={manualSync} disabled={!ready || busy} className="rounded bg-emerald-600 px-3 py-1 disabled:opacity-40">
            立即同步
          </button>
          {activeId && <span className="font-mono text-xs text-white/40">组 {activeId}</span>}
        </div>
        {message && <p className="text-xs opacity-80">{message}</p>}
      </div>
    </details>
  )
}
