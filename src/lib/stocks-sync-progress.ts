/**
 * 股票数据组的「后端级同步进度」视图模型（纯函数，好测）。
 *
 * 事实来源只有两个，都是 zen-fs-config 的运行时读口：
 *  - `group.getBackendSyncStates()` → Map<backendId, BackendSyncState>（`syncProgress` 是逐条目进度）
 *  - `group.getSyncStatuses()`      → Map<pairId, SyncPairStatus>（`state` 是空闲/同步中/暂停）
 *
 * 三条硬规矩（对应之前被指出的坑）：
 *  1. 没有 total 就只报「已处理 N」，绝不给百分比 —— 上游可能没发进度（zen-fs-sync < 0.4.25）；
 *  2. 多个后端同时同步时，汇总取**最靠后**的那个的 processed/total，不做平均数（平均数会抖；
 *     而且「一共几个文件」是每个后端各自的量，加总没有意义）；
 *  3. 收尾（hook）阶段的数字保留，不退回 0。
 */
import type { BackendSyncState } from 'zen-fs-config'
import type { SyncPairStatus } from 'zen-fs-sync'

/** 一个后端在界面上的状态。`unpaired` = 描述符在、同步对没建起来。 */
export type SyncRowState = 'syncing' | 'idle' | 'paused' | 'error' | 'unpaired' | 'readonly'

export interface SyncBackendLike {
  id: string
  type: string
  description?: string
  paused?: boolean
  accessMode?: 'rw' | 'ro'
}

export interface SyncRow {
  backendId: string
  /** 给用户看的名字：描述 > 类型 · id 前缀（id 完整值仍保留在 backendId） */
  name: string
  type: string
  state: SyncRowState
  /** `'12/40 文件'` / `'已处理 12'` / `''`（无进度） */
  progressText: string
  /** 0~1；没有 total 时为 null（不伪造） */
  ratio: number | null
  currentPath?: string
  /** 一句人话补充：已暂停（本机）/ 只读镜像 / 未建立同步对 / 出错 */
  note?: string
}

export interface SyncOverview {
  rows: SyncRow[]
  /** 正在同步的后端个数 */
  syncingCount: number
  /** 汇总一行，给按钮旁边/标题行用 */
  headline: string
}

function nameOf(b: SyncBackendLike): string {
  const desc = (b.description ?? '').trim()
  if (desc) return desc
  const id = b.id.length > 8 ? `${b.id.slice(0, 8)}…` : b.id
  return `${b.type} · ${id}`
}

function stateOf(desc: SyncBackendLike | undefined, pair: SyncPairStatus | undefined, st: BackendSyncState | undefined): SyncRowState {
  if (st?.error) return 'error'
  if (desc?.paused || pair?.paused) return 'paused'
  // zen-fs-config ≥ 0.14：首轮同步（元数据落地）在 addBackend 返回之后还在跑，
  // 这段窗口里 pair 可能还没切到 syncing，状态位却已经是 pending。
  if (st?.firstSync?.state === 'pending') return 'syncing'
  if (!pair) return 'unpaired'
  if (pair.state === 'syncing') return 'syncing'
  if (pair.state === 'paused') return 'paused'
  return desc?.accessMode === 'ro' ? 'readonly' : 'idle'
}

/** 单行文案：优先用本轮逐条目进度，其次是「同步中」但不带数字 */
function progressOf(state: SyncRowState, p: BackendSyncState['syncProgress'] | undefined): {
  progressText: string
  ratio: number | null
  currentPath?: string
} {
  if (!p) return { progressText: '', ratio: null }
  const total = typeof p.total === 'number' && p.total > 0 ? p.total : undefined
  if (total) {
    return {
      progressText: `${p.processed}/${total} 文件`,
      ratio: Math.min(1, Math.max(0, p.processed / total)),
      currentPath: p.currentPath,
    }
  }
  // 无 total：只报已处理数。phase=hook 收尾时数字就是上一阶段的终点。
  if (p.processed > 0 || state === 'syncing') {
    return { progressText: `已处理 ${p.processed}`, ratio: null, currentPath: p.currentPath }
  }
  return { progressText: '', ratio: null }
}

export function buildSyncOverview(input: {
  backends: SyncBackendLike[]
  states?: Map<string, BackendSyncState>
  statuses?: Map<string, SyncPairStatus>
}): SyncOverview {
  const { backends, states, statuses } = input
  const rows: SyncRow[] = backends.map((b) => {
    const st = states?.get(b.id)
    const pair = st?.pairId ? statuses?.get(st.pairId) : undefined
    const state = stateOf(b, pair, st)
    // 后端级进度优先（config 层落库的），其次退回 pair 自己的本轮进度
    const { progressText, ratio, currentPath } = progressOf(state, st?.syncProgress ?? pair?.progress)
    const note =
      state === 'paused'
        ? '已暂停（本机）'
        : state === 'readonly'
          ? '只读镜像（只拉不推）'
          : state === 'unpaired'
            ? '未建立同步对'
            : state === 'error'
              ? st?.error?.message ?? pair?.lastError?.message ?? '同步出错'
              : st?.firstSync?.state === 'error'
                ? `首轮同步失败：${st.firstSync.message ?? '未知原因'}`
                : undefined
    return {
      backendId: b.id,
      name: nameOf(b),
      type: b.type,
      state,
      progressText,
      ratio,
      currentPath,
      note,
    }
  })

  const syncing = rows.filter((r) => r.state === 'syncing')
  const syncingCount = syncing.length

  // 汇总取最靠后的那个后端（ratio 最大；都一样时取 progressText 更长的，信息更多）
  let lead: SyncRow | undefined
  for (const r of syncing) {
    if (!lead) { lead = r; continue }
    const a = r.ratio ?? -1
    const b = lead.ratio ?? -1
    if (a > b) lead = r
  }

  let headline: string
  if (syncingCount === 0) {
    headline = rows.length === 0 ? '没有可同步的后端' : '空闲（没有后端在同步）'
  } else if (lead?.progressText) {
    headline = syncingCount > 1
      ? `${syncingCount} 个后端同步中 · 最靠后 ${lead.progressText}`
      : `同步中 ${lead.progressText}`
  } else {
    headline = syncingCount > 1 ? `${syncingCount} 个后端同步中` : '同步中（上游未给进度）'
  }

  return { rows, syncingCount, headline }
}
