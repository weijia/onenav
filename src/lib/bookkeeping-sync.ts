/**
 * 记账独立同步链路（`zen-fs-pouch-sync` 版）。
 *
 *   记账 PouchDB 库  --universal-sync-v2-->  zen-fs-config 数据组 fs  --数据组 SyncPair-->  后端
 *
 * 与主库同步（remotestorage-sync.ts：主库 → RS fs → /onenav）完全独立：
 *  - 不同 PouchDB 库（onenav-bookkeeping vs onenav）
 *  - 不同 IFileSystem（记账数据组 fs vs RS fs）
 *  - 不同 basePath（/bookkeeping vs /onenav），LocalCache 的 _local/ 键因此隔离
 *
 * 这一层只剩「接线」：库、引擎、路径、id 前缀交给 `zen-fs-pouch-sync` 的
 * `createPouchSync()`，它负责 flush → initialize → sync、`update_seq` 水位过滤、
 * live changes 的 debounce、定时 pull、回前台/联网触发、多标签页命名锁。
 * 日历（calendar-sync.ts）、冰箱（fridge-sync.ts）、点菜将来走同一个包，只是换
 * `db` / `basePath` / `idPrefix` / 引擎实例。
 *
 * 数据组实例由 config-ui 的 onConnected 回调交出（live 引用），不在这里另建 repo。
 * 记账数据只经数据同步组同步，不再写入主库（配置同步链路）。
 */
import type { AppDataGroup } from 'zen-fs-config'
import { createPouchSync } from 'zen-fs-pouch-sync'
import type {
  DataGroupLike,
  EngineFactory,
  PouchSyncHandle,
  PouchSyncStatus,
} from 'zen-fs-pouch-sync'
import { BK_PREFIX, getBookkeepingPouchDB } from './bookkeeping-db'

const BASE_PATH = '/bookkeeping'

/** 记账数据组一轮同步结束后派发：页面收到后重新读取独立库 */
export const BOOKKEEPING_SYNCED_EVENT = 'bookkeeping:synced'

/**
 * 同步引擎由宿主注入：`universal-sync-v2/browser` 只在这一层出现，
 * 仍走动态 import（首屏不打进主包；裸模块名只在宿主侧解析）。
 */
const engineFactory: EngineFactory = async (db, fs, options) => {
  const { SyncEngine } = await import('universal-sync-v2/browser')
  return new SyncEngine(db as any, fs as any, options as any)
}

let handle: PouchSyncHandle | null = null
let handlePromise: Promise<PouchSyncHandle> | null = null
let activeGroup: AppDataGroup | null = null
let lastError: string | null = null
let fallbackTimer: ReturnType<typeof setTimeout> | null = null

let status: PouchSyncStatus = {
  phase: 'idle',
  groupId: null,
  syncing: false,
  lastSyncAt: null,
  lastError: null,
  lastResult: null,
}

const statusListeners = new Set<(next: PouchSyncStatus) => void>()

function publish(next: PouchSyncStatus): void {
  status = next
  if (next.lastError) lastError = next.lastError
  for (const listener of statusListeners) {
    try {
      listener(next)
    } catch {
      /* 订阅方抛错不影响同步 */
    }
  }
}

/** 当前同步状态快照（面板显示「同步中 / 已完成 / 失败」用）。 */
export function getBookkeepingSyncStatus(): PouchSyncStatus {
  return status
}

/** 订阅同步状态变化；返回取消函数。 */
export function onBookkeepingSyncStatus(listener: (next: PouchSyncStatus) => void): () => void {
  statusListeners.add(listener)
  return () => {
    statusListeners.delete(listener)
  }
}

export function isBookkeepingGroupReady(): boolean {
  return activeGroup !== null
}

/**
 * 当前挂着的账本数据组（live 引用）。
 * 照片这类二进制要走组 fs（不进 PouchDB），页面需要它来落盘/读回。
 */
export function getBookkeepingDataGroup(): AppDataGroup | null {
  return activeGroup
}

export function getBookkeepingSyncError(): string | null {
  return lastError
}

/** 懒建同步句柄：需要先打开独立库（PouchDB 实例），建好后复用。 */
async function ensureHandle(): Promise<PouchSyncHandle> {
  if (handle) return handle
  if (!handlePromise) {
    handlePromise = (async () => {
      const db = await getBookkeepingPouchDB()
      const created = createPouchSync({
        db,
        engine: engineFactory,
        basePath: BASE_PATH,
        label: 'bookkeeping',
        idPrefix: BK_PREFIX,
        onStatus: publish,
        onSynced: () => {
          lastError = null
          window.dispatchEvent(new CustomEvent(BOOKKEEPING_SYNCED_EVENT))
        },
      })
      handle = created
      return created
    })().catch((e: unknown) => {
      handlePromise = null
      throw e
    })
  }
  return handlePromise
}

/**
 * config-ui 连上数据组后调用：保存 live 引用并挂到同步句柄。
 *
 * 立即返回：flush 与首轮同步在后台跑，进度走 `onBookkeepingSyncStatus()`；
 * 首轮同步完成后派发 `BOOKKEEPING_SYNCED_EVENT`（页面据此重读独立库）。
 */
export async function attachBookkeepingDataGroup(group: AppDataGroup, autoPull = true): Promise<void> {
  activeGroup = group
  lastError = null
  try {
    const current = await ensureHandle()
    await current.attach(group as unknown as DataGroupLike, { sync: autoPull })
    lastError = current.status.lastError
  } catch (e) {
    lastError = String(e)
    console.error('[bookkeeping-sync] 挂载记账数据组失败:', e)
  }
}

/** 数据组断开/切换时清理 */
export function detachBookkeepingDataGroup(): void {
  activeGroup = null
  if (fallbackTimer) {
    clearTimeout(fallbackTimer)
    fallbackTimer = null
  }
  handle?.detach()
}

export async function syncBookkeepingNow(): Promise<boolean> {
  if (!activeGroup) {
    lastError = '数据同步组未连接'
    return false
  }
  try {
    const current = await ensureHandle()
    const ok = await current.syncNow()
    lastError = current.status.lastError
    return ok
  } catch (e) {
    lastError = String(e)
    console.error('[bookkeeping-sync] 同步到数据组失败:', e)
    return false
  }
}

/**
 * 保存数据后 debounce 触发同步。
 *
 * 正常路径已由句柄的 live changes 自动驱动（同一库、`bk:` 前缀、1500ms 静默期），
 * 这里只作兜底：changes 监听不可用、或上一轮已过去很久时才补一次同步。
 * 数据组未连接时静默跳过（仍写本地独立库）。
 */
export function scheduleBookkeepingSync(delay = 1500): void {
  if (fallbackTimer) clearTimeout(fallbackTimer)
  fallbackTimer = setTimeout(() => {
    fallbackTimer = null
    if (!activeGroup || !handle) return
    if (handle.status.syncing) return
    const at = handle.status.lastSyncAt
    if (at !== null && Date.now() - at < delay + 1000) return
    void syncBookkeepingNow()
  }, delay + 200)
}
