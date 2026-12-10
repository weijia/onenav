import type {
  WebDAVConfig,
  BookmarkEntry,
  BookmarksStore,
  RawFavoritesBookmark,
  ArchiveResult,
  FavoritesCleanupMode,
  FavoritesCleanupResult,
} from '@/types'
import { getFileContents, putFileContents, listDirectory, stat } from '@/lib/webdav'
import { isRemoteStorageAuthError } from '@/lib/remotestorage-connection'

const FAVORITES_ROOT = 'app_data/favorites'
const BM_FILE_RE = /^bm_.*\.json$/

/** 收藏书签加载进度 */
export interface FavoritesLoadProgress {
  phase: 'listing' | 'loading' | 'done'
  totalMonths?: number
  processedMonths?: number
  currentMonth?: string
  loadedBookmarks?: number
  message?: string
}

/** 当前 UTC 年月（YYYY-MM） */
export function getCurrentYM(): string {
  const d = new Date()
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  return `${y}-${m}`
}

/** 是否为新月份第一天（UTC），用于自动触发归档 */
export function shouldAutoArchive(): boolean {
  return new Date().getUTCDate() === 1
}

function rawToBookmarkEntry(raw: RawFavoritesBookmark): BookmarkEntry | null {
  if (!raw.url) return null
  return {
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    meta: {
      url: raw.url,
      title: raw.title,
      description: raw.description,
      favicon: raw.icon,
      created: raw.createdAt,
      updated: raw.updatedAt,
    },
  }
}

/**
 * 收藏源文件系统抽象：WebDAV 与 RemoteStorage 各自实现，
 * 加载/归档核心逻辑只写一份。路径均为相对 favorites 根的路径（不含前导斜杠）。
 */
export interface FavoritesFs {
  readFile(path: string): Promise<string>
  writeFile(path: string, content: string): Promise<void>
  /** 列举目录内容；isDir 表示是否为集合/目录 */
  listDir(path: string): Promise<Array<{ name: string; isDir: boolean }>>
  /** 判断文件/目录是否存在 */
  exists(path: string): Promise<boolean>
  /** 移动文件；缺省表示该实现不支持，清理会自动降级为「跳过」并记错误 */
  moveFile?(from: string, to: string): Promise<void>
  /** 删除文件；缺省同上 */
  removeFile?(path: string): Promise<void>
  /** 确保目录存在（递归）；缺省时 move 模式跳过该月 */
  ensureDir?(path: string): Promise<void>
}

interface MonthDir {
  ym: string
  dirPath: string
  isCurrent: boolean
}

/** 列举收藏根下所有 年份 / YYYY-MM 月份目录 */
export async function listFavoritesMonthsGeneric(fs: FavoritesFs): Promise<MonthDir[]> {
  let years: { name: string; isDir: boolean }[]
  try {
    years = await fs.listDir(FAVORITES_ROOT)
  } catch (e) {
    if (isRemoteStorageAuthError(e)) throw e
    return []
  }
  const yearDirs = years.filter((c) => c.isDir && /^\d{4}$/.test(c.name))
  const currentYM = getCurrentYM()
  const out: MonthDir[] = []

  for (const y of yearDirs) {
    const yearPath = `${FAVORITES_ROOT}/${y.name}`
    let months
    try {
      months = await fs.listDir(yearPath)
    } catch (e) {
      if (isRemoteStorageAuthError(e)) throw e
      continue
    }
    const monthDirs = months.filter((c) => c.isDir && /^\d{4}-\d{2}$/.test(c.name))
    for (const mo of monthDirs) {
      out.push({
        ym: mo.name,
        dirPath: `${yearPath}/${mo.name}`,
        isCurrent: mo.name === currentYM,
      })
    }
  }
  return out
}

/**
 * 加载收藏书签，返回 utags 格式的 data 映射（key=url）。
 * - 历史月：优先读取 archive-YYYY-MM.json（存在即完整）；否则回退扫描 bm_*.json
 * - 当前月：直接扫描 bm_*.json（活跃源数据，需纳入展示）
 */
export async function loadFavoritesBookmarksGeneric(
  fs: FavoritesFs,
  onProgress?: (p: FavoritesLoadProgress) => void,
  sourceLabel = 'Fav'
): Promise<Record<string, BookmarkEntry>> {
  const tag = `[${sourceLabel}]`
  const result: Record<string, BookmarkEntry> = {}
  onProgress?.({ phase: 'listing', message: '正在列举收藏目录...' })
  console.log(`${tag} 开始读取收藏目录 ${FAVORITES_ROOT} ...`)
  const months = await listFavoritesMonthsGeneric(fs)
  const totalMonths = months.length
  let processedMonths = 0
  let loadedBookmarks = 0
  console.log(`${tag} 共发现 ${totalMonths} 个月份目录`)

  for (const m of months) {
    onProgress?.({
      phase: 'loading',
      totalMonths,
      processedMonths,
      currentMonth: m.ym,
      loadedBookmarks,
      message: `正在加载 ${m.ym} ...`,
    })
    console.log(`${tag} 加载月份 ${m.ym}（${m.isCurrent ? '当前月，扫描 bm_*.json' : '优先读取归档快照 archive-${m.ym}.json'}）${m.dirPath}`)

    let raws: RawFavoritesBookmark[] = []

    if (!m.isCurrent) {
      // 优先读取归档快照
      try {
        const raw = await fs.readFile(`${m.dirPath}/archive-${m.ym}.json`)
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) raws = parsed as RawFavoritesBookmark[]
      } catch (e) {
        if (isRemoteStorageAuthError(e)) throw e
        raws = [] // 归档缺失，回退扫描单文件
      }
    }

    if (raws.length === 0) {
      // 扫描单文件 bm_*.json
      try {
        const children = await fs.listDir(m.dirPath)
        const bmFiles = children.filter((c) => !c.isDir && BM_FILE_RE.test(c.name))
        console.log(`${tag} 月份 ${m.ym} 找到 ${bmFiles.length} 个 bm_*.json 文件`)
        for (const f of bmFiles) {
          try {
            const raw = await fs.readFile(`${m.dirPath}/${f.name}`)
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) raws.push(...(parsed as RawFavoritesBookmark[]))
            else if (parsed && typeof parsed === 'object') raws.push(parsed as RawFavoritesBookmark)
          } catch (e) {
            if (isRemoteStorageAuthError(e)) throw e
            console.warn(`${tag} 读取文件失败 ${m.dirPath}/${f.name}:`, e)
          }
        }
      } catch (e) {
        if (isRemoteStorageAuthError(e)) throw e
        console.warn(`${tag} 列举目录失败 ${m.dirPath}:`, e)
      }
    } else {
      console.log(`${tag} 月份 ${m.ym} 归档快照解析出 ${raws.length} 条`)
    }

    for (const r of raws) {
      const entry = rawToBookmarkEntry(r)
      if (entry && entry.meta.url) {
        result[entry.meta.url] = entry
        loadedBookmarks++
      }
    }

    processedMonths++
    onProgress?.({
      phase: 'loading',
      totalMonths,
      processedMonths,
      currentMonth: m.ym,
      loadedBookmarks,
      message: `已加载 ${m.ym} (${processedMonths}/${totalMonths})`,
    })
  }

  console.log(`${tag} 读取完成，共 ${loadedBookmarks} 条书签（来自 ${totalMonths} 个月份）`)
  onProgress?.({ phase: 'done', totalMonths, processedMonths, loadedBookmarks, message: `收藏书签加载完成（${loadedBookmarks} 条）` })
  return result
}

/**
 * 归档：对“上个月及更早”的月份，若不存在 archive-YYYY-MM.json，
 * 则扫描该月 bm_*.json 生成归档快照。严格跳过当前月，天然幂等。
 */
export async function archiveFavoritesGeneric(fs: FavoritesFs, sourceLabel = 'Fav'): Promise<ArchiveResult> {
  const tag = `[${sourceLabel}]`
  const result: ArchiveResult = { archived: [], skipped: [], errors: [] }
  const months = await listFavoritesMonthsGeneric(fs)
  console.log(`${tag} 开始归档检查，共 ${months.length} 个月份目录`)

  for (const m of months) {
    if (m.isCurrent) {
      result.skipped.push(`${m.ym} (当月跳过)`)
      continue
    }

    // 归档已存在则跳过（存在即完整，不补漏、不回扫）
    try {
      const existing = await fs.exists(`${m.dirPath}/archive-${m.ym}.json`)
      if (existing) {
        result.skipped.push(m.ym)
        console.log(`${tag} 月份 ${m.ym} 归档已存在，跳过`)
        continue
      }
    } catch (e) {
      if (isRemoteStorageAuthError(e)) throw e
      // 视为不存在，继续归档
    }

    try {
      const children = await fs.listDir(m.dirPath)
      const bmFiles = children.filter((c) => !c.isDir && BM_FILE_RE.test(c.name))
      const bookmarks: RawFavoritesBookmark[] = []
      for (const f of bmFiles) {
        try {
          const raw = await fs.readFile(`${m.dirPath}/${f.name}`)
          const parsed = JSON.parse(raw)
          if (Array.isArray(parsed)) bookmarks.push(...(parsed as RawFavoritesBookmark[]))
          else if (parsed && typeof parsed === 'object') bookmarks.push(parsed as RawFavoritesBookmark)
        } catch (e) {
          if (isRemoteStorageAuthError(e)) throw e
          console.warn(`${tag} 读取文件失败 ${m.dirPath}/${f.name}:`, e)
        }
      }
      await fs.writeFile(`${m.dirPath}/archive-${m.ym}.json`, JSON.stringify(bookmarks, null, 2))
      result.archived.push(m.ym)
      console.log(`${tag} 月份 ${m.ym} 归档完成（${bookmarks.length} 条）`)
    } catch (e) {
      result.errors.push({ ym: m.ym, message: e instanceof Error ? e.message : String(e) })
    }
  }

  if (result.errors.length) console.warn(`${tag} 归档出现 ${result.errors.length} 个错误:`, result.errors)
  console.log(`${tag} 归档检查结束：已归档 ${result.archived.length}，跳过 ${result.skipped.length}，错误 ${result.errors.length}`)
  return result
}

/** 年月字符串位移（UTC 语义），用于算出「截止月」 */
function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

/** 把解析出的 JSON 归一到书签数组：顶层「数组」或「单个对象」都接受 */
function pushRawBookmarks(parsed: unknown, out: RawFavoritesBookmark[]): void {
  if (Array.isArray(parsed)) out.push(...(parsed as RawFavoritesBookmark[]))
  else if (parsed && typeof parsed === 'object') out.push(parsed as RawFavoritesBookmark)
}

/** 目录项是否为待清理的 bm_*.json */
function isBmFile(c: { name: string; isDir: boolean }): boolean {
  return !c.isDir && BM_FILE_RE.test(c.name)
}

function toUrlSet(raws: RawFavoritesBookmark[]): Set<string> {
  const set = new Set<string>()
  for (const r of raws) {
    if (r && typeof r.url === 'string' && r.url) set.add(r.url)
  }
  return set
}

function sameUrlSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const v of a) if (!b.has(v)) return false
  return true
}

export interface FavoritesCleanupOptions {
  /** 档位，缺省 'move'（只移到 archive/，不删除任何数据） */
  mode?: FavoritesCleanupMode
  /** 缓冲期：最近 N 个月不动，缺省 1（上月保留观察窗） */
  keepMonths?: number
  /** 本机书签库全部 URL（含已删除文档）；不传则跳过「URL 都能找回」这项校验 */
  knownUrls?: Set<string>
  sourceLabel?: string
  /** 注入「当前时间」，仅供测试固定月份 */
  now?: Date
}

/**
 * 历史月份收藏清理：把「已归档且安全」月份的 bm_*.json 移入该月目录下的 archive/ 子目录
 *（或按档位直接删除）。
 *
 * 安全边界（任一不满足就整月跳过，不做部分清理）：
 * 1. 当月永不处理；只处理早于「当前月往回 keepMonths 个月」的月份。
 * 2. 该月 archive-YYYY-MM.json 存在、可解析，且条目数 ≥ bm_*.json 合并后的条目数。
 * 3. 快照必须覆盖 bm_*.json 里的每个 URL（否则移走就再读不回来了）。
 * 4. 传入 knownUrls 时，快照里每个 URL 都必须能在本机书签库找到（已删除文档也算）。
 * 5. 该月所有 bm_*.json 都能解析。
 *
 * 移动是「先写目标、再删源」语义（RemoteStorage 侧 rename 不是原子 MOVE），
 * 中途失败最多留一个副本，重跑时目标已存在则跳过，不会丢数据。
 */
export async function cleanupArchivedFavoritesGeneric(
  fs: FavoritesFs,
  options: FavoritesCleanupOptions = {},
): Promise<FavoritesCleanupResult> {
  const tag = `[${options.sourceLabel ?? 'Fav'}]`
  const mode = options.mode ?? 'move'
  const keepMonths = Math.max(0, options.keepMonths ?? 1)
  const result: FavoritesCleanupResult = { moved: 0, removed: 0, skipped: [], errors: [] }

  if (mode === 'off') {
    console.log(`${tag} 历史月份清理已关闭（off），不做任何处理`)
    return result
  }

  const move = mode === 'move'
  if (move && typeof fs.moveFile !== 'function') {
    const message = '收藏源实现不支持移动文件（缺少 moveFile），已跳过清理'
    console.warn(`${tag} ${message}`)
    result.errors.push({ ym: '-', message })
    return result
  }
  if (!move && typeof fs.removeFile !== 'function') {
    const message = '收藏源实现不支持删除文件（缺少 removeFile），已跳过清理'
    console.warn(`${tag} ${message}`)
    result.errors.push({ ym: '-', message })
    return result
  }
  if (move && typeof fs.ensureDir !== 'function') {
    const message = '收藏源实现不支持创建目录（缺少 ensureDir），无法移入 archive/，已跳过清理'
    console.warn(`${tag} ${message}`)
    result.errors.push({ ym: '-', message })
    return result
  }

  const now = options.now ?? new Date()
  const currentYM = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
  const cutoffYM = shiftMonth(currentYM, -keepMonths)

  let months: MonthDir[]
  try {
    months = await listFavoritesMonthsGeneric(fs)
  } catch (e) {
    if (isRemoteStorageAuthError(e)) throw e
    result.errors.push({ ym: '-', message: e instanceof Error ? e.message : String(e) })
    return result
  }

  const targets = months
    .filter((m) => !m.isCurrent && m.ym < cutoffYM)
    .sort((a, b) => a.ym.localeCompare(b.ym))

  if (targets.length === 0) {
    console.log(`${tag} 没有可清理的历史月份（当月 ${currentYM}，只处理 ${cutoffYM} 之前的月份）`)
    return result
  }

  for (const m of targets) {
    const snapshotPath = `${m.dirPath}/archive-${m.ym}.json`

    // ① 快照存在且可解析（存在即视为该月完整数据）
    let snapshot: RawFavoritesBookmark[] | null = null
    try {
      const parsed = JSON.parse(await fs.readFile(snapshotPath))
      if (Array.isArray(parsed)) snapshot = parsed as RawFavoritesBookmark[]
    } catch (e) {
      if (isRemoteStorageAuthError(e)) throw e
      snapshot = null
    }
    if (!snapshot) {
      result.skipped.push(`${m.ym} (快照缺失或不可解析)`)
      console.log(`${tag} 月份 ${m.ym} 跳过：快照缺失或不可解析`)
      continue
    }

    // ② 列举该月目录
    let children: { name: string; isDir: boolean }[]
    try {
      children = await fs.listDir(m.dirPath)
    } catch (e) {
      if (isRemoteStorageAuthError(e)) throw e
      result.skipped.push(`${m.ym} (目录列举失败)`)
      continue
    }
    const bmFiles = children.filter(isBmFile)
    if (bmFiles.length === 0) {
      result.skipped.push(`${m.ym} (没有待清理的 bm_*.json)`)
      continue
    }

    // ③ 该月 bm_*.json 全部可解析
    const raws: RawFavoritesBookmark[] = []
    let parseError: string | null = null
    for (const f of bmFiles) {
      try {
        pushRawBookmarks(JSON.parse(await fs.readFile(`${m.dirPath}/${f.name}`)), raws)
      } catch (e) {
        if (isRemoteStorageAuthError(e)) throw e
        parseError = `${f.name} 解析失败`
        break
      }
    }
    if (parseError) {
      result.skipped.push(`${m.ym} (${parseError})`)
      console.log(`${tag} 月份 ${m.ym} 跳过：${parseError}`)
      continue
    }

    // ④ 快照必须覆盖该月全部条目，且每个 URL 都能在本机书签库找回
    if (snapshot.length < raws.length) {
      result.skipped.push(`${m.ym} (快照条目不足：${snapshot.length} < ${raws.length})`)
      console.log(`${tag} 月份 ${m.ym} 跳过：快照条目不足`)
      continue
    }
    const snapshotUrls = toUrlSet(snapshot)
    const bmUrls = toUrlSet(raws)
    const notInSnapshot = [...bmUrls].filter((u) => !snapshotUrls.has(u))
    if (notInSnapshot.length > 0) {
      result.skipped.push(`${m.ym} (快照缺少 ${notInSnapshot.length} 个 bm 条目)`)
      console.log(`${tag} 月份 ${m.ym} 跳过：快照缺少 ${notInSnapshot.length} 个 bm 条目`)
      continue
    }
    if (options.knownUrls) {
      const missing = [...snapshotUrls].filter((u) => !options.knownUrls!.has(u))
      if (missing.length > 0) {
        result.skipped.push(`${m.ym} (本机书签库缺少 ${missing.length} 个 URL)`)
        console.log(`${tag} 月份 ${m.ym} 跳过：本机书签库缺少 ${missing.length} 个 URL`)
        continue
      }
    }

    // ⑤ 动手：先建 archive 目录，再逐文件处理
    const archiveDir = `${m.dirPath}/archive`
    if (move) {
      try {
        await fs.ensureDir!(archiveDir)
      } catch (e) {
        if (isRemoteStorageAuthError(e)) throw e
        result.errors.push({
          ym: m.ym,
          message: `创建 archive 目录失败：${e instanceof Error ? e.message : String(e)}`,
        })
        break
      }
    }

    let monthFailed = false
    for (const f of bmFiles) {
      const from = `${m.dirPath}/${f.name}`
      try {
        if (move) {
          const to = `${archiveDir}/${f.name}`
          // 幂等：目标已存在说明上次已经搬过，直接跳过
          const already = await fs.exists(to).catch(() => false)
          if (already) {
            result.skipped.push(`${m.ym}/${f.name} (目标已存在)`)
            continue
          }
          await fs.moveFile!(from, to)
          result.moved++
        } else {
          await fs.removeFile!(from)
          result.removed++
        }
      } catch (e) {
        if (isRemoteStorageAuthError(e)) throw e
        result.errors.push({
          ym: m.ym,
          message: `${f.name} 处理失败：${e instanceof Error ? e.message : String(e)}`,
        })
        monthFailed = true
        break
      }
    }
    if (monthFailed) break

    // ⑥ 复核：该月不能再有 bm_*.json，且快照仍覆盖原来的 URL 集合
    try {
      const left = (await fs.listDir(m.dirPath)).filter(isBmFile)
      if (left.length > 0) {
        result.errors.push({ ym: m.ym, message: `清理后仍有 ${left.length} 个 bm_*.json 未处理` })
        break
      }
      const after = JSON.parse(await fs.readFile(snapshotPath))
      if (!Array.isArray(after) || !sameUrlSet(toUrlSet(after as RawFavoritesBookmark[]), bmUrls)) {
        result.errors.push({ ym: m.ym, message: '清理后快照与 bm_*.json 内容不一致，已停止后续月份' })
        break
      }
    } catch (e) {
      if (isRemoteStorageAuthError(e)) throw e
      result.errors.push({
        ym: m.ym,
        message: `清理后复核失败：${e instanceof Error ? e.message : String(e)}`,
      })
      break
    }

    console.log(
      `${tag} 月份 ${m.ym} 清理完成：${move ? `移动 ${bmFiles.length}` : `删除 ${bmFiles.length}`} 个文件`,
    )
  }

  if (result.errors.length) console.warn(`${tag} 历史月份清理出现 ${result.errors.length} 个错误:`, result.errors)
  console.log(
    `${tag} 历史月份清理结束：移动 ${result.moved}，删除 ${result.removed}，跳过 ${result.skipped.length}，错误 ${result.errors.length}`,
  )
  return result
}

/** WebDAV 适配器 */
function webdavFavoritesFs(config: WebDAVConfig): FavoritesFs {
  return {
    readFile: (p) => getFileContents(config, p),
    writeFile: (p, c) => putFileContents(config, p, c),
    listDir: async (p) => (await listDirectory(config, p)).map((d) => ({ name: d.name, isDir: d.isCollection })),
    exists: async (p) => (await stat(config, p)) !== null,
  }
}

// WebDAV 入口（保持旧签名，供 MainPage / SettingsDialog 调用）
export function loadFavoritesBookmarks(
  config: WebDAVConfig,
  onProgress?: (p: FavoritesLoadProgress) => void
): Promise<Record<string, BookmarkEntry>> {
  return loadFavoritesBookmarksGeneric(webdavFavoritesFs(config), onProgress, 'FavWebDAV')
}

export function archiveFavorites(config: WebDAVConfig): Promise<ArchiveResult> {
  return archiveFavoritesGeneric(webdavFavoritesFs(config), 'FavWebDAV')
}

/**
 * 将收藏 data 合并进主书签 store：
 * - 按 URL 去重
 * - 冲突时主书签优先（保留其标题/图标等元数据），并集双方 tags
 */
export function mergeFavoritesIntoStore(
  store: BookmarksStore,
  favorites: Record<string, BookmarkEntry>,
  deletedUrls?: Set<string>,
): BookmarksStore {
  if (!favorites || Object.keys(favorites).length === 0) return store
  const data = { ...store.data }
  for (const [url, entry] of Object.entries(favorites)) {
    if (deletedUrls?.has(url)) {
      continue
    }
    const existing = data[url]
    if (existing) {
      const tagSet = new Set(existing.tags)
      entry.tags.forEach((t) => tagSet.add(t))
      data[url] = { ...existing, tags: Array.from(tagSet) }
    } else {
      data[url] = entry
    }
  }
  return { ...store, data }
}

/**
 * 合并两个收藏数据集（按 URL，已有数据优先并集 tags）。
 * 用于把多个收藏源（WebDAV / RemoteStorage）汇总到同一个 ref。
 */
export function mergeFavoritesData(
  existing: Record<string, BookmarkEntry> | null,
  incoming: Record<string, BookmarkEntry>,
): Record<string, BookmarkEntry> {
  if (!incoming || Object.keys(incoming).length === 0) return existing || {}
  const result: Record<string, BookmarkEntry> = { ...(existing || {}) }
  for (const [url, entry] of Object.entries(incoming)) {
    const ex = result[url]
    if (ex) {
      const tagSet = new Set(ex.tags)
      entry.tags.forEach((t) => tagSet.add(t))
      result[url] = { ...ex, tags: Array.from(tagSet) }
    } else {
      result[url] = entry
    }
  }
  return result
}
