/**
 * 独立应用页（apps/<id>/index.html）的 RemoteStorage 引导。
 *
 * 前提：应用页是各自独立的 Vite 入口 / 独立 JS 模块实例，页面本身从不建立 RemoteStorage 连接。
 * 需要连/同步的页面由 `AppMeta.sync`（见 components/apps/manifest.ts）声明，AppHost 据此决定：
 *  - `off`：不调用本函数，页面完全不碰 RemoteStorage（大多数纯本地应用）；
 *  - `connect`：`{ syncMainDb: false, reportStatus: false }`——只建立连接，让页面自己能读 RS 文件
 *    （设备监控、文件浏览器读 ufs-nodes/ 遥测），**不跑主库同步**、不显示胶囊；
 *  - `full`：默认选项——连接 + 主库（书签 + 配置）一次初始双向同步 + 进度胶囊，
 *    只给真正读写主库的页面用。应用自身数据（记账/冰箱/日历…）走各自的 zen-fs-config 数据组，
 *    与本流程无关。
 *
 * 本函数在应用页挂载时由 AppHost 调用一次。它**不阻塞页面渲染**：
 * 应用主体先用本地缓存数据打开，连接与初始同步在后台跑，进度写入全局同步状态 store
 * （见 lib/sync-status.ts，由 AppHost 在 `full` 模式下渲染的 SyncStatusChip 展示）。流程：
 *  0. getRemoteStorage()：先建立 remotestoragejs 实例，让 wireclient 从自己的 localStorage
 *     （remotestorage:wireclient）恢复连接——凭据可能只存在那里，而 onenav:rs-credentials 缺失；
 *  1. 完全没有凭据 → 返回 true（本地/WebDAV 模式，不发起同步）；
 *  2. 有凭据 →
 *     a. ensureStorageReady()：等连接就绪，使 getStorageCredentials() 有值
 *        （connect 模式到这一步就结束）；
 *     b. syncMainDb 时再 syncToRemoteStorage()：做一次初始双向同步——
 *        · 把 `isConfigured` 置 true；
 *        · pull 远端数据进 PouchDB（主页首次打开即可见跨设备数据）；
 *        · push 本地数据到远端。
 *  3. 无论成功、失败还是无凭据，最终都派发 RS_SYNCED_EVENT，让页面重读本地数据
 *     （connect 模式下设备监控靠它把「加载中」落成「已连接 / 未连接」）。
 *
 * @returns true：RS 已就绪（含无凭据场景）；false：主库同步失败（应用仍以本地模式运行，不阻塞）。
 */
import { getRemoteStorage } from '@/lib/remotestorage-connection'
import { syncToRemoteStorage, ensureStorageReady } from '@/lib/remotestorage-sync'
import { getPouchDB } from '@/lib/pouchdb'
import { updateSyncStatus } from '@/lib/sync-status'

/**
 * 应用页面监听的事件名：一次「连接 + 初始同步」尝试结束后触发（成功/失败/无凭据都会触发），
 * 用于让应用重新读取本地库，把同步后更新的内容显示出来。
 */
export const RS_SYNCED_EVENT = 'onenav:rs-synced'

/** @deprecated 旧事件名；值已统一为 RS_SYNCED_EVENT，保留导出仅为兼容旧引用。 */
export const DATA_CHANGED_EVENT = RS_SYNCED_EVENT

/** localStorage 里是否存在「可尝试恢复的 RS 凭据」痕迹（仅用于决定要不要显示"连接中"提示）。 */
function hasCredentialHint(): boolean {
  try {
    return !!(localStorage.getItem('onenav:rs-credentials') || localStorage.getItem('remotestorage:wireclient'))
  } catch {
    // localStorage 不可用（隐私模式等）
    return false
  }
}

/** 同步引擎并发保护抛出的「同步正在进行中」不算失败（另一个入口正在同步）。 */
function isAlreadySyncingError(e: unknown): boolean {
  return String((e as any)?.message ?? e).includes('正在进行')
}

export interface AppHostSyncOptions {
  /**
   * 是否顺带做一次主库（书签 + 配置）双向同步，默认 true。
   * 应用页（AppHost 的 `sync: 'connect'`）传 false：只建立连接，让页面能读 RS 上的文件
   * （如 ufs-nodes/ 遥测），不拉/推书签库——应用页并不读主库，那趟同步纯属白跑。
   */
  syncMainDb?: boolean
  /** 是否写全局同步状态（SyncStatusChip 消费）。默认 true；不渲染胶囊的页面传 false。 */
  reportStatus?: boolean
}

export async function bootstrapAppRemoteStorage(opts: AppHostSyncOptions = {}): Promise<boolean> {
  const { syncMainDb = true, reportStatus = true } = opts
  const report: typeof updateSyncStatus = (state) => {
    if (reportStatus) updateSyncStatus(state)
  }

  // 先建立 remotestoragejs 实例：wireclient 会从自己的 localStorage（remotestorage:wireclient）
  // 异步恢复 href+token 并触发 connected，从而让 getStorageCredentials() 有值。
  // 这一步必须在判断凭据之前完成——否则当 onenav:rs-credentials 缺失（老用户/新部署）
  // 但 remotestorage:wireclient 仍有数据时，会直接判为「本地模式」、永不连接、永不同步。
  getRemoteStorage()

  // 连接阶段先给页面一个「正在连接后端」的状态（有凭据痕迹才显示，避免本地模式无谓转圈）。
  const hinted = hasCredentialHint()
  if (hinted) {
    report({
      status: 'syncing',
      phase: undefined,
      message: '正在连接同步后端…',
      ratio: undefined,
      filesRead: undefined,
      filesTotal: undefined,
    })
  }

  // 等待连接就绪（从 remotestorage:wireclient 恢复，或 onenav:rs-credentials 直连）
  const creds = await ensureStorageReady()
  console.log('[app-host-sync] 启动引导；可用的 RemoteStorage 凭据:', creds ? '有' : '无')
  if (!creds) {
    console.log('[app-host-sync] 无可用 RemoteStorage 凭据 → 本地模式，不发起同步（如需同步请先在设置页连接 RemoteStorage）')
    // 诊断用：区分「从未连接过」与「凭据只存在库内 key」两种情况
    try {
      console.log('[app-host-sync] 凭据诊断:', {
        'onenav:rs-credentials': localStorage.getItem('onenav:rs-credentials') ? '存在' : '缺失',
        'remotestorage:wireclient': localStorage.getItem('remotestorage:wireclient') ? '存在' : '缺失',
      })
    } catch {
      // localStorage 不可用（隐私模式等）时忽略
    }
    if (hinted) {
      // 有凭据痕迹却连不上：给出可见提示（页面仍可用本地数据）
      report({ status: 'error', message: '未连接到同步后端，当前使用本地数据', ratio: 1 })
    }
    notifyDataChanged()
    return true // 无凭据：应用按本地/WebDAV 模式工作
  }

  // 仅连接模式（sync: 'connect'）：凭据已就绪，页面自己去读 RS 文件（如 ufs-nodes/）；
  // 主库（书签 + 配置）跟这类页面无关，跳过 pull/push——省一次无意义的整库同步。
  if (!syncMainDb) {
    console.log('[app-host-sync] 仅连接模式（syncMainDb=false）：跳过主库同步')
    notifyDataChanged()
    return true
  }

  try {
    // 初始双向同步：pull 远端数据进 PouchDB + push 本地数据到远端
    const db = await getPouchDB()
    console.log('[app-host-sync] 开始初始双向同步（pull + push）…')
    report({ status: 'syncing', phase: 'pull', message: '已连接，开始同步…', ratio: 0 })
    // 显式传 onProgress：本处 showToast=false，若不传 onProgress 则 pull 阶段
    // （远端发现多少文件、读入多少、待写入多少）完全没有日志，无法判断是否真的拉到了数据。
    await syncToRemoteStorage(db, creds, {
      showToast: false,
      onProgress: (p: any) => {
        if (p?.phase === 'pull') {
          if (p.message) console.log(`[app-host-sync][pull] ${p.message}`)
        } else if (p?.phase === 'push') {
          if (p.message) console.log(`[app-host-sync][push] ${p.message}`)
        } else if (p?.phase === 'done' || p?.phase === 'skip' || p?.phase === 'error') {
          console.log(`[app-host-sync][${p.phase}] ${p.message ?? ''}`)
        }
      },
    })
    console.log('[app-host-sync] 初始同步完成')
    return true
  } catch (e) {
    console.error('[app-host-sync] RemoteStorage 初始同步失败（已忽略，继续本地模式）:', e)
    if (!isAlreadySyncingError(e)) {
      report({ status: 'error', message: '同步失败，当前使用本地数据', ratio: 1 })
    }
    return false
  } finally {
    // 初始同步可能晚于应用挂载完成，此时应用已按「本地旧数据」渲染，需要主动触发一次重新加载。
    notifyDataChanged()
  }
}

/**
 * 广播「一次连接/同步尝试已结束」，应用页面监听后重新读取即可看到更新后的数据。
 *
 * 为什么需要它：应用改为「本地缓存先渲染、同步后台跑」后，远端数据往往是页面渲染之后才
 * pull 进 PouchDB；多数应用（如记账）只在挂载时读一次 PouchDB、不订阅 changes，
 * 若不在此通知，界面会一直停留在旧数据上。
 */
function notifyDataChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent(RS_SYNCED_EVENT))
  } catch {
    // 非浏览器环境（单测等）忽略
  }
}
