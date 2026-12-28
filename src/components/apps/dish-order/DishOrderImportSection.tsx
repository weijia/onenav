/**
 * 旧点菜数据导入区块（不是同步配置，纯粹一次性迁移入口）。
 *
 * 点菜记录现在和记账、冰箱同在统一账本库（`onenav-bookkeeping`），跨设备同步走账本
 * 数据组。这里只负责把**旧** dish-order 数据组里按月分片的 `/orders/YYYY/MM/*.json`
 * 一次性导进账本库 —— 旧组只读，不再写入。
 *
 * 放在 `LedgerSyncPanel` 的「旧数据导入」折叠里，和同步组配置合成一个面板；
 * 由于发现旧组需要一个到 dish-order 的连接，这里自带一个精简的组选择器。
 * 用 `resolveDataGroup`（只解析、不创建）：没有旧组时不给用户造一个空的。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { SyncGroupConfigurator } from 'zen-fs-config-ui/react'
import { registerFsConfigBackends, resolveDataGroup } from '@/lib/fs-config-backends'
import {
  migrateDishOrdersFromGroup,
  readDishMigrationMeta,
  type DishMigrationResult,
} from './migrate'

export const DISH_ORDER_APP_ID = 'dish-order'
const ORDERS_PATH = '/orders'

interface Props {
  /** 导入完成后回调（页面据此重读账本库） */
  onReady?: () => void
}

export default function DishOrderImportSection({ onReady }: Props) {
  const [group, setGroup] = useState<any>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<DishMigrationResult | null>(null)
  const [lastMigration, setLastMigration] = useState<DishMigrationResult | null>(null)
  const [uiNonce, setUiNonce] = useState(0)
  const coreRef = useRef<{ getConnection?: () => any } | null>(null)

  useEffect(() => {
    registerFsConfigBackends()
    void readDishMigrationMeta().then(setLastMigration)
  }, [])

  const resolveFrom = useCallback(async (detail: any) => {
    const conn = detail ?? coreRef.current?.getConnection?.()
    try {
      const found = await resolveDataGroup(conn, DISH_ORDER_APP_ID, { preferPath: ORDERS_PATH })
      setGroup(found)
      setMessage(
        found
          ? `已找到旧数据组 ${String(found.groupId ?? '').slice(0, 8)}…（源目录 ${ORDERS_PATH}）`
          : '没有找到旧的 dish-order 数据组（已导入过的设备不需要它）',
      )
    } catch (e) {
      setGroup(null)
      setMessage(`读取旧数据组失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }, [])

  const onConnected = useCallback(
    (data: any) => {
      void resolveFrom(data)
    },
    [resolveFrom],
  )
  const onBackendAdded = useCallback(() => void resolveFrom(undefined), [resolveFrom])
  const onDataGroupCreated = useCallback(() => {
    // 旧组是只读来源，不在这里新建；面板只是重挂一次让候选刷新
    setUiNonce((n) => n + 1)
    void resolveFrom(undefined)
  }, [resolveFrom])
  const onError = useCallback((data: any) => setMessage(`配置错误：${data?.message ?? ''}`), [])

  const doImport = useCallback(async () => {
    if (!group) return
    setBusy(true)
    setResult(null)
    try {
      const res = await migrateDishOrdersFromGroup(group)
      setResult(res)
      setLastMigration(res)
      setMessage(
        `导入完成：写入 ${res.imported} 条` +
          (res.skipped ? `，已存在跳过 ${res.skipped} 条` : '') +
          (res.failed ? `，失败 ${res.failed} 条` : ''),
      )
      onReady?.()
    } catch (e) {
      setMessage(`导入失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }, [group, onReady])

  const summary = result ?? lastMigration

  return (
    <div className="space-y-2">
      <p className="text-xs text-white/50">
        只用来把旧 dish-order 数据组里按月分片的点菜记录导进账本库（源目录 {ORDERS_PATH}）；
        旧组不会再被写入，重复导入会按 id 跳过。
      </p>
      <div className="max-h-72 overflow-auto rounded bg-white/5 p-2">
        <SyncGroupConfigurator
          key={uiNonce}
          appId={DISH_ORDER_APP_ID}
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
        <button
          onClick={() => void doImport()}
          disabled={!group || busy}
          className="rounded bg-emerald-600 px-3 py-1 text-sm text-white hover:bg-emerald-500 disabled:opacity-40"
        >
          {busy ? '导入中…' : '导入到账本'}
        </button>
        {group && (
          <span className="font-mono text-xs text-white/40">组 {String(group.groupId ?? '').slice(0, 8)}</span>
        )}
      </div>
      {message && <p className="text-xs opacity-80">{message}</p>}
      {summary && (
        <p className="text-xs text-white/50">
          扫描 {summary.months} 个月 / {summary.files} 个文件：写入 {summary.imported}，跳过{' '}
          {summary.skipped}，失败 {summary.failed}
          {summary.errors.length > 0 ? `（${summary.errors[0]}）` : ''}
        </p>
      )}
    </div>
  )
}
