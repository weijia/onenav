// UFS 视图：专门浏览数据组 /ufs 下的快照（zip-browser「+ufs」写出的 ufs-*.jsonl）。
//
// 三层结构：年份目录 → 快照卡片 → 只读目录树。
// - 列表只读每个 bundle 的首行 meta（代价最低），点「展开树」才读全文并重建树；
// - 树是只读快照，onenav 里不能打开本机文件；
// - 每行（目录/文件）都能打标签，标签存 /ufs-tags/<key>.json，与 struct 的 /file-tags 互不干扰；
// - 标签按 bundle id 命名空间：同一来源重复「+ufs」得到同一 id，标签自动沿用；
// - 标签表与树解耦：给快照根打标签不需要先读整份 bundle；
// - 「移出」只删这一份快照索引文件（走数据组 deleteFile 墓碑），不动原目录。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Database,
  File as FileIcon,
  Folder,
  FolderOpen,
  Hash,
  Package,
  Plug,
  RefreshCw,
  Search,
  Tag,
  Trash2,
} from 'lucide-react'
import { formatCount, formatMtime, formatSize } from './format'
import { UserTagChip, TagEditorModal } from './tag-ui'
import {
  buildUfsTree,
  filterUfsTree,
  sourceLabel,
  type UfsBuildStats,
  type UfsSource,
  type UfsTreeNode,
} from './ufsTree'
import {
  buildCopyIndex,
  copyBadgeOf,
  probeCopiesRoot,
  probePaths,
  quotaText,
  readAllCopies,
  readDriveTargets,
  volumeFileKey,
  type CopyIndex,
  type CopyRecord,
  type DriveTarget,
} from './copies'
import { CopyModal } from './CopyModal'
import {
  UFS_ROOT,
  deleteUfsBundle,
  flushUfsGroup,
  listUfsBundles,
  listUfsYears,
  putUfsTags,
  readUfsBundle,
  readUfsTags,
  waitUfsReady,
  RsAuthError,
  RsNotConnectedError,
  type UfsBundleCard,
  type UfsLegacyEntry,
  type UfsYearData,
  type UfsYearRow,
} from './ufs'
import { readUfsYearsCache, writeUfsYearsCache } from './cache'
import { isDirStructGroupReady, onDirStructGroupChange, DIR_STRUCT_APP_ID, getDirStructGroup } from '@/lib/dir-struct-group'
import { deleteDataGroupLocalStore, dataGroupLocalStoreName } from 'zen-fs-config'
import { repairLocalStores, listLocalStoreNames, type RepairOutcome } from './local-store-repair'

const TAG_MAP_EMPTY: Record<string, string[]> = {}

interface TreeState {
  root?: UfsTreeNode
  stats?: UfsBuildStats
  broken?: number
  loading?: boolean
  error?: string
}

interface TagEditorState {
  /** TagEditorModal 要求的 key（这里等于 bundleId） */
  key: string
  bundleId: string
  bundlePath: string
  /** 节点 rel；快照根为空串 */
  path: string
  current: string[]
}

/** 每层先渲染的条目数，剩下点「显示更多」追加（避免超大目录一次铺满 DOM） */
const PAGE = 200

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function UfsView({
  collapseSignal,
  reloadSignal,
}: {
  collapseSignal: number
  reloadSignal: number
}) {
  const [years, setYears] = useState<UfsYearRow[] | null>(null)
  const [cacheAt, setCacheAt] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState('')

  const [query, setQuery] = useState('')
  const [tagFilter, setTagFilter] = useState<string | null>(null)

  const [openYears, setOpenYears] = useState<Record<number, boolean>>({})
  const [yearData, setYearData] = useState<Record<number, UfsYearData>>({})
  const [yearLoading, setYearLoading] = useState<Record<number, boolean>>({})

  const [trees, setTrees] = useState<Record<string, TreeState>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  // 标签表按 bundlePath 存放，和树分开：未展开的快照也能看/改根标签
  const [bundleTags, setBundleTagsState] = useState<Record<string, Record<string, string[]>>>({})
  const tagsRef = useRef<Record<string, Record<string, string[]>>>({})

  const [tagEditor, setTagEditor] = useState<TagEditorState | null>(null)
  const [writeError, setWriteError] = useState('')
  const [confirmRemove, setConfirmRemove] = useState<{ path: string; name: string } | null>(null)
  const [removing, setRemoving] = useState(false)

  // 副本：与 zip-browser 同一个 /copies 事实源；只读，读不到就静默当作「没有副本」
  const [copies, setCopies] = useState<{ index: CopyIndex; drives: Map<string, DriveTarget> } | null>(null)
  const [copyInfo, setCopyInfo] = useState<{
    /** loading=读取中；unready=同步组没连上；absent=/copies 不存在；empty=存在但没记录；ok=有记录；error=读取失败 */
    phase: 'loading' | 'unready' | 'absent' | 'empty' | 'ok' | 'error'
    records: number
    targets: number
    /** /copies 下实际存在的目标目录数（bfs 与 records 无关） */
    targetsOnDisk?: number
    ms?: number
    error?: string
    stack?: string
    /** 个别目标读失败被跳过（其余目标照常显示） */
    skipped?: Array<{ targetKey: string; error: string }>
  } | null>(null)
  const [copyNonce, setCopyNonce] = useState(0)
  const [syncReady, setSyncReady] = useState(() => isDirStructGroupReady())
  const [cacheResetArmed, setCacheResetArmed] = useState(false)
  const [cacheResetting, setCacheResetting] = useState(false)
  const [probeResult, setProbeResult] = useState<Array<{ path: string; ok: boolean; count?: number; error?: string }> | null>(null)
  const probeDirs = useCallback(async () => {
    try {
      setProbeResult(await probePaths(['/', '/struct', '/ufs', '/copies']))
    } catch (e) {
      setProbeResult([{ path: '(fs)', ok: false, error: errorText(e) }])
    }
  }, [])

  const [copyPanel, setCopyPanel] = useState<{ title: string; subtitle?: string; records: CopyRecord[] } | null>(null)

  const setBundleTags = useCallback((bundlePath: string, map: Record<string, string[]>) => {
    tagsRef.current = { ...tagsRef.current, [bundlePath]: map }
    setBundleTagsState(tagsRef.current)
  }, [])

  // 读某年目录：快照 meta + 旧格式条目
  const loadYear = useCallback(async (year: number) => {
    setYearLoading((s) => ({ ...s, [year]: true }))
    try {
      const data = await listUfsBundles(year)
      // 顺带读这一年的标签小文件：这样没展开树的快照也能显示根标签、参与标签筛选
      const loaded = await Promise.all(
        data.bundles.map(async (c) => {
          try {
            return [c.bundlePath, await readUfsTags(c.id)] as const
          } catch {
            return [c.bundlePath, TAG_MAP_EMPTY] as const
          }
        }),
      )
      const tagMap = { ...tagsRef.current }
      for (const [path, map] of loaded) tagMap[path] = map
      tagsRef.current = tagMap
      setBundleTagsState(tagMap)
      setYearData((s) => ({ ...s, [year]: data }))
    } catch (e) {
      setError(errorText(e))
      setErrorCode(
        e instanceof RsAuthError ? 'AUTH' : e instanceof RsNotConnectedError ? 'NOT_CONNECTED' : 'UNKNOWN',
      )
    } finally {
      setYearLoading((s) => ({ ...s, [year]: false }))
    }
  }, [])

  // 读年份列表：先画缓存，再等组就绪、同步、拉新
  const loadYears = useCallback(async () => {
    setError('')
    setErrorCode('')
    try {
      const cached = await readUfsYearsCache()
      if (cached) {
        setYears(cached.years as UfsYearRow[])
        setCacheAt(cached.at)
      }
    } catch {
      /* 缓存不可用就当没有 */
    }
    try {
      const ready = await waitUfsReady()
      if (!ready) throw new RsNotConnectedError()
      await flushUfsGroup()
      const rows = await listUfsYears()
      setYears(rows)
      setCacheAt(null)
      void writeUfsYearsCache(rows)
    } catch (e) {
      if (e instanceof RsAuthError) setErrorCode('AUTH')
      else if (e instanceof RsNotConnectedError) setErrorCode('NOT_CONNECTED')
      else setErrorCode('UNKNOWN')
      setError(errorText(e))
    }
  }, [])

  useEffect(() => {
    void loadYears()
  }, [loadYears, reloadSignal])

  // 读副本事实（/copies + /drive-registry）。失败不打断浏览：只是没有徽标。
  // 挂载时同步组可能还没连上，所以除了 reloadSignal 还有一个手动/自动重试计数。
  useEffect(() => {
    let alive = true
    const started = Date.now()
    setCopyInfo({ phase: 'loading', records: 0, targets: 0 })
    void (async () => {
      try {
        const ready = await waitUfsReady()
        if (!alive) return
        if (!ready) {
          setCopyInfo({ phase: 'unready', records: 0, targets: 0 })
          return
        }
        const probe = await probeCopiesRoot()
        if (!alive) return
        const [{ records, skipped }, drives] = await Promise.all([readAllCopies(), readDriveTargets()])
        if (!alive) return
        const map = new Map<string, DriveTarget>()
        for (const entry of drives) {
          // 双键：dir 是序号目录名（历史记录里的 targetId 就是它），id 是稳定身份
          map.set(entry.dir, entry)
          if (entry.id) map.set(entry.id, entry)
        }
        const index = buildCopyIndex(records)
        setCopies({ index, drives: map })
        setCopyInfo({
          phase: !probe.rootExists ? 'absent' : (records.length > 0 ? 'ok' : 'empty'),
          records: records.length,
          targets: new Set(records.map((r) => r.targetId)).size,
          targetsOnDisk: probe.targets.length,
          skipped,
          ms: Date.now() - started,
        })
      } catch (e) {
        if (!alive) return
        console.warn('[ufs] 读取副本失败:', e)
        setCopies(null)
        const stack = String((e as any)?.stack || '').split('\n').slice(0, 4).join('\n')
        setCopyInfo({
          phase: 'error',
          records: 0,
          targets: 0,
          ms: Date.now() - started,
          error: errorText(e),
          stack,
        })
      }
    })()
    return () => {
      alive = false
    }
  }, [reloadSignal, copyNonce])

  // 数据组连上/切换后自动重读副本，避免「挂载时未就绪 → 永远没有徽标」。
  useEffect(
    () =>
      onDirStructGroupChange((group) => {
        setSyncReady(!!group && !!group.fs?.promises)
        if (group) setCopyNonce((n) => n + 1)
      }),
    [],
  )

  // 本地目录表损坏（zenfs StoreFS 已知问题）：先扫描看清坏在哪，再就地修好并重载。
  const [storeReport, setStoreReport] = useState<RepairOutcome[] | null>(null)
  const [storeScanning, setStoreScanning] = useState(false)
  const storeLastScope = useRef<string[]>([])
  const storeName = useCallback(() => {
    // AppDataGroup 的类型声明没暴露 id，运行时不同版本字段也不同，这里按常见字段兜底
    const raw = getDirStructGroup() as any
    const groupId = String(raw?.id || raw?.groupId || raw?.descriptor?.groupId || 'default')
    return dataGroupLocalStoreName(DIR_STRUCT_APP_ID, groupId)
  }, [])
  const scanLocalStore = useCallback(async (fix: boolean) => {
    if (storeScanning) return
    setStoreScanning(true)
    setWriteError('')
    try {
      // 只在数据组库里找不到损坏时，扩大到最后一次扫描出来的全部候选库
      const names = await listLocalStoreNames([
        storeName(),
        ...(storeLastScope.current.length ? storeLastScope.current : []),
      ])
      storeLastScope.current = names
      const outcomes = await repairLocalStores(names, { dryRun: !fix })
      if (outcomes.length === 0) {
        setWriteError('没有可扫描的本地库（可能不是 IndexedDB 后端）')
      } else {
        setStoreReport(outcomes)
        if (fix && outcomes.some((o) => o.repaired > 0)) window.location.reload()
      }
    } catch (e) {
      setWriteError(`扫描本地存储失败：${errorText(e)}`)
    } finally {
      setStoreScanning(false)
    }
  }, [storeScanning, storeName])

  // 出错时自动诊断：逐目录探测 + 全库扫描。只读，不改任何数据。
  useEffect(() => {
    if (copyInfo?.phase !== 'error') return
    let alive = true
    void (async () => {
      try {
        const errText = copyInfo.error || ''
        const hit = /读取\s+(\/[^\s：]*)\s*失败/.exec(errText)
        const paths = ['/', '/struct', '/ufs', '/copies']
        if (hit && !paths.includes(hit[1])) paths.push(hit[1])
        const probe = await probePaths(paths)
        if (!alive) return
        setProbeResult(probe)
        const names = await listLocalStoreNames([storeName()])
        const outcomes = await repairLocalStores(names, { dryRun: true })
        if (!alive) return
        setStoreReport(outcomes)
      } catch {
        // 诊断本身失败不影响原错误展示
      }
    })()
    return () => {
      alive = false
    }
  }, [copyInfo, storeName])

  // 兜底：整组删掉本机缓存（远端不动），重载后重新拉
  const resetLocalCache = useCallback(async () => {
    if (cacheResetting) return
    setCacheResetting(true)
    try {
      const raw = getDirStructGroup() as any
      const groupId = String(raw?.id || raw?.groupId || raw?.descriptor?.groupId || 'default')
      const result = await deleteDataGroupLocalStore(DIR_STRUCT_APP_ID, groupId)
      if (!result.deleted) {
        // 别静默 reload：库还在的话重载后仍是同一份坏索引，等于白点。
        setWriteError(
          `清理本地缓存失败（${result.storeName}）：${result.error || '未知原因'}`,
        )
        setCacheResetting(false)
        setCacheResetArmed(false)
        return
      }
      window.location.reload()
    } catch (e) {
      setWriteError(`清理本地缓存失败：${errorText(e)}`)
      setCacheResetting(false)
    }
  }, [cacheResetting])

  // 首次拿到年份：自动展开最新一年并读它的快照。
  // 缓存先到时同步组可能还没好：等就绪再读，避免把「还在连」报成错误。
  useEffect(() => {
    if (!years || years.length === 0) return
    if (Object.values(openYears).some(Boolean)) return
    const newest = years[0].year
    setOpenYears({ [newest]: true })
    let alive = true
    void (async () => {
      const ready = await waitUfsReady()
      if (alive && ready) void loadYear(newest)
    })()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [years])

  const toggleYear = (year: number) => {
    const next = !openYears[year]
    setOpenYears((s) => ({ ...s, [year]: next }))
    if (next && !yearData[year]) void loadYear(year)
  }

  // 展开某快照：读全文 → 重建树 → 读标签
  const loadTree = useCallback(
    async (card: UfsBundleCard) => {
      const key = card.bundlePath
      setTrees((s) => ({ ...s, [key]: { ...(s[key] || {}), loading: true, error: '' } }))
      try {
        const [bundle, tagMap] = await Promise.all([readUfsBundle(key), readUfsTags(card.id)])
        if (!bundle.meta && bundle.nodes.length === 0) throw new Error('快照首行损坏，读不出内容')
        const { root, stats } = buildUfsTree(bundle.nodes, bundle.meta || card)
        setTrees((s) => ({ ...s, [key]: { root, stats, broken: bundle.broken, loading: false } }))
        setBundleTags(key, tagMap)
      } catch (e) {
        setTrees((s) => ({ ...s, [key]: { ...(s[key] || {}), loading: false, error: errorText(e) } }))
      }
    },
    [setBundleTags],
  )

  const toggleBundle = (card: UfsBundleCard) => {
    const key = card.bundlePath
    const next = !expanded[key]
    setExpanded((s) => ({ ...s, [key]: next }))
    if (next && !trees[key]?.root && !trees[key]?.loading) void loadTree(card)
  }

  // 保存某节点标签：先改 UI，再写回 /ufs-tags
  const applyTags = useCallback(
    (bundleId: string, bundlePath: string, rel: string, tags: string[]) => {
      const prev = tagsRef.current[bundlePath] || {}
      const map = { ...prev }
      const cleaned = [...new Set(tags.map((t) => t.trim()).filter(Boolean))]
      if (cleaned.length) map[rel] = cleaned
      else delete map[rel]
      setBundleTags(bundlePath, map)
      putUfsTags(bundleId, map)
        .then(() => setWriteError(''))
        .catch((err) => setWriteError(`标签保存失败：${errorText(err)}`))
    },
    [setBundleTags],
  )

  // 打开标签弹窗：标签没读过就先读一次（只读一个小文件，不读整份快照）
  const openTagEditor = useCallback(
    async (card: UfsBundleCard, rel: string) => {
      const key = card.bundlePath
      if (!tagsRef.current[key]) {
        try {
          const tagMap = await readUfsTags(card.id)
          setBundleTags(key, tagMap)
          setTagEditor({ key: card.id, bundleId: card.id, bundlePath: key, path: rel, current: tagMap[rel] || [] })
        } catch (e) {
          setWriteError(`读取标签失败：${errorText(e)}`)
        }
        return
      }
      setTagEditor({
        key: card.id,
        bundleId: card.id,
        bundlePath: key,
        path: rel,
        current: tagsRef.current[key]?.[rel] || [],
      })
    },
    [setBundleTags],
  )

  // 快照级副本面板：树没展开就先读一遍 bundle，只为算 fileKey
  const openBundleCopies = useCallback(
    async (card: UfsBundleCard) => {
      try {
        let root = trees[card.bundlePath]?.root
        let source = card.source
        if (!root) {
          const bundle = await readUfsBundle(card.bundlePath)
          const built = buildUfsTree(bundle.nodes, bundle.meta || card)
          root = built.root
          source = bundle.meta?.source || card.source
        }
        const records = collectBundleCopies(root, source, copies?.index)
        setCopyPanel({
          title: `副本 · ${card.name}`,
          subtitle: records.length ? `${records.length} 条副本记录` : '这份快照里的文件还没有副本记录',
          records,
        })
      } catch (e) {
        setWriteError(`读取副本失败：${errorText(e)}`)
      }
    },
    [trees, copies],
  )

  // 移出 UFS：删这一份快照文件，刷新该年与年份统计
  const doRemove = async () => {
    if (!confirmRemove) return
    const { path } = confirmRemove
    // /ufs/<year>/<file> → 取年份目录名
    const year = Number(path.split('/')[2])
    setRemoving(true)
    try {
      await deleteUfsBundle(path)
      setTrees((s) => {
        const m = { ...s }
        delete m[path]
        return m
      })
      setExpanded((s) => {
        const m = { ...s }
        delete m[path]
        return m
      })
      setYearData((s) => {
        const m = { ...s }
        delete m[year]
        return m
      })
      setConfirmRemove(null)
      if (Number.isFinite(year)) {
        setOpenYears((s) => ({ ...s, [year]: true }))
        await loadYear(year)
      }
      await loadYears()
    } catch (e) {
      setWriteError(`移出失败：${errorText(e)}`)
      setConfirmRemove(null)
    } finally {
      setRemoving(false)
    }
  }

  // 全部已用过的标签 + 计数（来自已读取的快照标签表）
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const map of Object.values(bundleTags)) {
      for (const arr of Object.values(map)) {
        for (const t of arr) counts.set(t, (counts.get(t) || 0) + 1)
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
  }, [bundleTags])

  const allTags = useMemo(() => tagCounts.map(([t]) => t), [tagCounts])

  const totalSnapshots = useMemo(() => (years ?? []).reduce((n, y) => n + y.bundles, 0), [years])

  // 网盘信息：登记里的每个目标，附上本目标已有多少条副本
  const driveRows = useMemo(() => {
    if (!copies) return [] as Array<DriveTarget & { copies: number }>
    const counts = new Map<string, number>()
    for (const record of copies.index.byId.values()) {
      counts.set(record.targetId, (counts.get(record.targetId) || 0) + 1)
    }
    // drives 里有 dir 和 id 两个键指向同一条，按 dir 去重
    const seen = new Set<string>()
    return [...copies.drives.values()]
      .filter((entry) => {
        if (seen.has(entry.dir)) return false
        seen.add(entry.dir)
        return entry.visible !== false
      })
      .map((entry) => ({ ...entry, copies: counts.get(entry.dir) || 0 }))
      .sort((a, b) => a.dir.localeCompare(b.dir, 'zh-CN', { numeric: true }))
  }, [copies])

  const driveCopyTotal = useMemo(() => driveRows.reduce((n, d) => n + d.copies, 0), [driveRows])

  const q = query.trim().toLowerCase()

  return (
    <div className="space-y-3">
      {/* 统计 + 搜索 */}
      {years !== null && (
        <div className="flex items-center gap-3 flex-wrap text-xs">
          <span className="text-white/45">
            {totalSnapshots} 个快照 · {years.length} 个年份
          </span>
          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 text-white/35 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选快照名 / 已展开的树…"
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-white/85 text-sm placeholder:text-white/30 outline-none focus:border-white/25"
            />
          </div>
          {(q || tagFilter) && (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                setTagFilter(null)
              }}
              className="text-white/40 hover:text-white"
            >
              清除筛选
            </button>
          )}
        </div>
      )}

      {(() => {
        const copiesSettled = !!copyInfo && copyInfo.phase !== 'loading'
        const done = syncReady && years !== null && copiesSettled
        const copyStage = !copyInfo || copyInfo.phase === 'loading'
          ? '副本读取中'
          : copyInfo.phase === 'ok'
            ? `副本 ${copyInfo.records} 条`
            : copyInfo.phase === 'unready'
              ? '副本待同步组'
              : copyInfo.phase === 'absent'
                ? '副本未写入'
                : copyInfo.phase === 'empty'
                  ? '副本为空'
                  : '副本失败'
        return (
          <div className="flex items-center gap-2 flex-wrap text-[11px] text-white/35">
            <span className={`inline-flex items-center gap-1 ${done ? 'text-emerald-300/70' : 'text-amber-200/70'}`}>
              {done ? '●' : <RefreshCw className="w-3 h-3 animate-spin" />}
              数据状态：{done ? '加载完成' : '进行中'}
            </span>
            <span>同步组 {syncReady ? '已连接' : '连接中…'}</span>
            <span>年份 {years === null ? '读取中…' : years.length}</span>
            <span>快照 {totalSnapshots}</span>
            <span>{copyStage}</span>
          </div>
        )
      })()}

      {copyInfo && (
        <div className="flex items-center gap-2 flex-wrap text-[11px] text-white/30">
          <span>
            {copyInfo.phase === 'loading' && (
              <>
                <RefreshCw className="w-3 h-3 animate-spin inline mr-1" />
                副本：读取中{isDirStructGroupReady() ? '' : '（等待同步组连接）'}…
              </>
            )}            {copyInfo.phase === 'unready' && '副本：同步组未连接，暂未读取 /copies'}
            {copyInfo.phase === 'absent' && '/copies 目录不存在——发布流程还没有写过副本记录（旧副本仍在 selection.json）'}
            {copyInfo.phase === 'empty' && `/copies 已存在但没有记录（目标目录 ${copyInfo.targetsOnDisk ?? 0} 个）`}
            {copyInfo.phase === 'ok' && `副本：${copyInfo.records} 条记录 · ${copyInfo.targets} 个目标${typeof copyInfo.ms === 'number' ? ` · 读取 ${copyInfo.ms}ms` : ''}`}
            {copyInfo.phase === 'error' && `副本：读取失败：${copyInfo.error}`}
          </span>
          {!!copyInfo.skipped?.length && (
            <span className="text-amber-200/70">
              （已跳过 {copyInfo.skipped.length} 个读不了的目标：{copyInfo.skipped.map((s) => s.targetKey).join('、')}）
            </span>
          )}
          <button
            type="button"
            onClick={() => setCopyNonce((n) => n + 1)}
            className="text-white/40 hover:text-white underline decoration-dotted"
            title="重新读取 /copies 与 /drive-registry"
          >
            {copyInfo.phase === 'loading' ? '读取中…' : '重新读取'}
          </button>
          {copyInfo.phase === 'ok' && (
            <span className="text-white/25">（文件行显示徽标，点开看远端目录）</span>
          )}
          <button
            type="button"
            disabled={cacheResetting}
            onClick={() => {
              if (!cacheResetArmed) {
                setCacheResetArmed(true)
                return
              }
              void resetLocalCache()
            }}
            className={`ml-auto text-[11px] underline decoration-dotted disabled:opacity-50 ${
              cacheResetArmed ? 'text-amber-200/90' : 'text-white/30 hover:text-white/60'
            }`}
            title="整组删掉本机缓存后重新从远端全量拉取（只动本机，不影响远端）"
          >
            {cacheResetting ? '清理中…' : cacheResetArmed ? '再点确认清空本组缓存' : '清本组缓存'}
          </button>
        </div>
      )}

      {copies && driveRows.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
          <span className="text-white/25">
            网盘 {driveRows.length} 个 · {driveCopyTotal} 条副本
          </span>
          {driveRows.map((entry) => {
            const quota = quotaText(entry)
            const isDav = String(entry.backend || '').toLowerCase() === 'webdav'
            return (
              <span key={entry.dir} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/5">
                <span className="text-white/40">{entry.backend || '未知'}</span>
                {entry.url ? (
                  <a
                    href={entry.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-white/60 hover:text-white/90 underline decoration-dotted"
                    title={`${entry.dir}\n${entry.url}\n${
                      isDav ? 'WebDAV 接口地址：新窗口打开会弹认证框，用网盘账号登录' : '点开在新窗口打开'
                    }`}
                  >
                    {entry.label || entry.dir}
                  </a>
                ) : (
                  <span className="text-white/45" title={`${entry.dir}\n登记里没有 URL，无法派生文件链接`}>
                    {entry.label || entry.dir}
                  </span>
                )}
                <span
                  className={`font-mono tabular-nums ${entry.copies ? 'text-emerald-300/70' : 'text-white/25'}`}
                  title={`${entry.dir} 已有 ${entry.copies} 条副本记录`}
                >
                  {entry.copies}
                </span>
                {quota && <span className="text-white/25">{quota}</span>}
              </span>
            )
          })}
        </div>
      )}

      {copyInfo?.phase === 'error' && /to a bigint/i.test(copyInfo.error || '') && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-3 text-[12px] space-y-2">
          <div className="text-amber-200/90">
            readdir 解码目录表时报 “Cannot convert … to a BigInt”。两种可能：一种是那个路径
            其实是文件、被当成目录去解码（数据正常，属读法问题）；另一种是缓存里的目录表真被
            文件内容覆盖了。下面只做只读诊断，确认是后者才动数据，且只改本机缓存。
          </div>
          {(() => {
            const bad = storeReport?.filter((r) => r.repaired > 0) ?? []
            // ENOENT 只说明该目录本来就不存在，不算故障；真正要定位的是其它错误
            const real = probeResult?.find(
              (p) => !p.ok && !/ENOENT|no such file|not exist|不存在/i.test(p.error || ''),
            )
            const missing = (probeResult ?? []).filter((p) => !p.ok).map((p) => p.path)
            const hit = /读取\s+(\/[^\s：]*)\s*失败/.exec(copyInfo.error || '')
            const self = hit ? (probeResult ?? []).find((p) => p.path === hit[1]) : undefined
            let text = ''
            if (bad.length) {
              text = `结论：本地库 ${bad.map((b) => b.dbName).join('、')} 有 ${bad.reduce((n, r) => n + r.repaired, 0)} 个目录项表损坏（${bad
                .flatMap((b) => b.details.map((d) => d.path || `ino ${d.ino}`))
                .join('、')}），点「修复」才动数据。`
            } else if (real) {
              text = `结论：${real.path} 读取时报错（${real.error}），本地库扫描无损坏 → 坏数据在存储后端那一侧，需要远端修复。`
            } else if (self && hit) {
              text =
                self.ok
                  ? `结论：${hit[1]} 能正常 readdir（${self.count} 项），本地库也没坏。之前那次失败多半是缓存或同步过程中的瞬时状态，重试即可。`
                  : `结论：${hit[1]} 读不出来（${self.error}），本地库扫描无损坏 → 这个路径上的数据不是标准目录表。`
            } else {
              text = `结论：目录层没有坏项（${missing.length ? `${missing.join('、')} 本就不存在` : '探测的目录都可读'}），失败发生在读取具体文件或解析记录阶段 —— 看下面「读取 … 失败」那行给出的完整路径。`
            }
            return text ? (
              <div className="rounded bg-amber-400/10 px-2 py-1.5 text-amber-100/90">{text}</div>
            ) : null
          })()}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={storeScanning}
              onClick={() => void scanLocalStore(false)}
              className="px-3 py-1 rounded bg-white/10 hover:bg-white/15 disabled:opacity-50"
            >
              {storeScanning ? '扫描中…' : '扫描本地存储'}
            </button>
            {storeReport && storeReport.some((r) => r.repaired > 0) && (
              <button
                type="button"
                disabled={storeScanning}
                onClick={() => void scanLocalStore(true)}
                className="px-3 py-1 rounded bg-amber-400/15 hover:bg-amber-400/25 text-amber-100 disabled:opacity-50"
              >
                修复 {storeReport.reduce((n, r) => n + r.repaired, 0)} 处并重载
              </button>
            )}
            <button
              type="button"
              onClick={() => void probeDirs()}
              className="px-3 py-1 rounded bg-white/10 hover:bg-white/15"
            >
              逐目录探测
            </button>
            <button
              type="button"
              disabled={cacheResetting}
              onClick={() => {
                if (!cacheResetArmed) {
                  setCacheResetArmed(true)
                  return
                }
                void resetLocalCache()
              }}
              className="px-2 py-1 rounded text-white/35 hover:text-white/70"
              title="修不了时整组删掉本机缓存重新拉（不影响远端）"
            >
              {cacheResetting ? '清理中…' : cacheResetArmed ? '再点确认清空本组缓存' : '或整组清缓存'}
            </button>
          </div>
          {copyInfo.stack && (
            <pre className="rounded bg-black/25 p-2 text-[10px] leading-relaxed text-white/45 whitespace-pre-wrap break-all">{copyInfo.stack}</pre>
          )}
          {probeResult && (
            <div className="rounded bg-black/20 p-2 font-mono text-[11px] leading-relaxed text-white/60">
              {probeResult.map((p) => (
                <div key={p.path} className={p.ok ? '' : 'text-amber-200 break-all'}>
                  {p.path} → {p.ok ? `OK（${p.count} 项）` : `失败：${p.error}`}
                </div>
              ))}
            </div>
          )}
          {storeReport && (
            <div className="rounded bg-black/20 p-2 font-mono text-[11px] leading-relaxed text-white/60 max-h-64 overflow-auto">
              {storeReport.map((r) => (
                <div key={r.dbName} className="mt-1 first:mt-0">
                  <div className={r.repaired > 0 ? 'text-amber-200' : ''}>
                    {r.dbName} · 扫描 {r.scanned} 项 · 损坏 {r.repaired} 处
                  </div>
                  {r.details.map((d) => (
                    <div key={`${r.dbName}-${d.ino}-${d.dataSlot}`} className="pl-3 break-all">
                      ino {d.ino} → 槽 {d.dataSlot} · {d.reason} · {d.bytes}B · {d.preview}
                    </div>
                  ))}
                </div>
              ))}
              {storeReport.every((r) => r.repaired === 0) && (
                <div className="mt-1">所有本地库的目录表都正常（损坏在远端或另一种后端）</div>
              )}
            </div>
          )}
        </div>
      )}

      {tagCounts.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap text-xs">
          <span className="text-white/40">UFS 标签</span>
          {tagCounts.slice(0, 24).map(([t, n]) => (
            <UserTagChip
              key={t}
              tag={`${t} ${n}`}
              active={tagFilter === t}
              onClick={() => setTagFilter((prev) => (prev === t ? null : t))}
            />
          ))}
          {tagCounts.length > 24 && <span className="text-white/30">…共 {tagCounts.length} 个</span>}
        </div>
      )}

      {writeError && (
        <div className="rounded-lg border px-3 py-2 text-xs bg-rose-500/10 border-rose-400/30 text-rose-100/85 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span className="break-all">{writeError}</span>
          <button type="button" onClick={() => setWriteError('')} className="ml-auto text-white/50 hover:text-white">
            关闭
          </button>
        </div>
      )}

      {cacheAt !== null && (
        <div className="rounded-lg border px-3 py-2 text-xs leading-relaxed bg-amber-500/10 border-amber-400/25 text-amber-100/85 flex items-center gap-2 flex-wrap">
          <span>当前显示本机缓存（{formatMtime(cacheAt) ?? '—'}），正在读取 /ufs …</span>
          <button
            type="button"
            onClick={() => void loadYears()}
            className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-amber-50/90"
          >
            立即重试
          </button>
        </div>
      )}

      {error && (
        <div
          className={`rounded-xl border p-4 text-xs leading-relaxed ${
            errorCode === 'AUTH'
              ? 'bg-amber-500/10 border-amber-400/30 text-amber-100/85'
              : 'bg-rose-500/10 border-rose-400/30 text-rose-100/85'
          }`}
        >
          <div className="flex items-center gap-2 mb-1">
            {errorCode === 'AUTH' ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <Plug className="w-4 h-4 shrink-0" />
            )}
            <span className="font-medium">
              {errorCode === 'AUTH'
                ? '读取 UFS 权限不足'
                : errorCode === 'NOT_CONNECTED'
                  ? '未连接数据同步组'
                  : '读取 UFS 失败'}
            </span>
            <button
              type="button"
              onClick={() => void loadYears()}
              className="ml-auto px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white/80"
            >
              重试
            </button>
          </div>
          <div className="text-white/60 break-all">{error}</div>
          {errorCode === 'AUTH' && (
            <div className="text-white/45 mt-1">
              展开页面底部的「数据同步组」面板检查后端地址与 token；UFS 与目录清单共用同一个组。
            </div>
          )}
        </div>
      )}

      {years === null && !error && (
        <div className="flex flex-col items-center justify-center py-16 text-white/40 gap-3">
          <RefreshCw className="w-6 h-6 animate-spin" />
          <span className="text-sm">读取 UFS 快照…</span>
        </div>
      )}

      {years !== null && years.length === 0 && !error && (
        <div className="rounded-xl bg-white/5 border border-white/10 p-6 text-center space-y-2">
          <Database className="w-8 h-8 text-white/40 mx-auto" />
          <div className="text-white/70">数据组里还没有 UFS 快照</div>
          <div className="text-white/40 text-xs leading-relaxed">
            在 zip-browser 文件浏览器里对某个目录或文件点「+ufs」，快照会写到共用数据组的 {UFS_ROOT}/
            下；写完后回到这里点「刷新」即可看到年份分组与快照树。
          </div>
          <button
            type="button"
            onClick={() => void loadYears()}
            className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white/80 text-sm"
          >
            刷新
          </button>
        </div>
      )}

      {/* 年份分组 */}
      {years !== null && years.length > 0 && (
        <div className="space-y-2">
          {years.map((row) => {
            const open = !!openYears[row.year]
            const data = yearData[row.year]
            const loading = !!yearLoading[row.year]
            const sums = data ? summarizeYear(data) : null
            return (
              <div key={row.year} className="rounded-xl bg-white/5 border border-white/10">
                <button
                  type="button"
                  onClick={() => toggleYear(row.year)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-white/5 rounded-xl"
                >
                  {open ? (
                    <ChevronDown className="w-4 h-4 text-white/50 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-white/50 shrink-0" />
                  )}
                  <Database className="w-4 h-4 text-sky-300/70 shrink-0" />
                  <span className="text-white/85 font-medium text-sm">{row.year} 年</span>
                  <span className="text-white/40 text-xs">
                    {row.bundles} 个快照{row.legacy > 0 ? ` · ${row.legacy} 条旧格式` : ''}
                  </span>
                  {sums && (
                    <span className="text-sky-200/55 text-[11px] font-mono tabular-nums">
                      {formatCount(sums.files)} 个文件 · {formatSize(sums.size)}
                    </span>
                  )}
                  {loading && <RefreshCw className="w-3.5 h-3.5 animate-spin text-white/40 ml-auto" />}
                </button>

                {open && (
                  <div className="px-3 pb-3 space-y-2">
                    {loading && !data && <div className="text-white/35 text-xs px-1 py-2">读取快照列表…</div>}
                    {data && data.broken > 0 && (
                      <div className="text-amber-300/70 text-xs px-1">
                        {data.broken} 份快照首行损坏，已跳过
                      </div>
                    )}

                    {data?.bundles.map((card) => {
                      const cardOpen = !!expanded[card.bundlePath]
                      const tree = trees[card.bundlePath]
                      const cardTags = bundleTags[card.bundlePath] || TAG_MAP_EMPTY
                      const src = sourceLabel(card.source)
                      const added = formatMtime(card.addedAt)
                      const nameHit = q.length > 0 && card.name.toLowerCase().includes(q)
                      const treeHit = !!tree?.root && !!filterUfsTree(tree.root, query, cardTags, tagFilter)
                      // 有筛选时：名字命中、或已展开的树里有命中才显示；
                      // 只按标签筛且树还没展开时先保留（内容未知，展开后才能筛）
                      const visible =
                        !q && !tagFilter
                          ? true
                          : nameHit || treeHit || (!!tagFilter && !tree?.root)
                      if (!visible) return null
                      const rootTags = cardTags[''] || []
                      const cardCopies =
                        tree?.root && copies ? collectBundleCopies(tree.root, card.source, copies.index) : []
                      return (
                        <div
                          key={card.bundlePath}
                          className="rounded-lg bg-white/[0.03] border border-white/10 px-2.5 py-2 space-y-1.5"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={() => toggleBundle(card)}
                              className="shrink-0 text-white/45 hover:text-white"
                              title={cardOpen ? '收起快照树' : '展开快照树（读取整份 bundle）'}
                            >
                              {cardOpen ? (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" />
                              )}
                            </button>
                            {card.type === 'file' ? (
                              <FileIcon className="w-4 h-4 text-white/45 shrink-0" />
                            ) : (
                              <Folder className="w-4 h-4 text-sky-300/70 shrink-0" />
                            )}
                            <span className="text-white/85 text-sm truncate" title={card.name}>
                              {card.name}
                            </span>
                            <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] leading-none bg-white/5 text-white/45">
                              {card.type === 'file' ? '单文件快照' : '目录快照'}
                            </span>
                            {rootTags.length > 0 && (
                              <span className="flex items-center gap-1 flex-wrap">
                                {rootTags.map((t) => (
                                  <UserTagChip
                                    key={t}
                                    tag={t}
                                    active={tagFilter === t}
                                    onClick={() => setTagFilter((p) => (p === t ? null : t))}
                                  />
                                ))}
                              </span>
                            )}
                            <span className="ml-auto shrink-0 flex items-center gap-1">
                              {cardCopies.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => void openBundleCopies(card)}
                                  title={`这份快照有 ${cardCopies.length} 条副本记录，点击看远端目录`}
                                  className="flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] leading-none bg-emerald-500/15 text-emerald-200/80 hover:bg-emerald-500/25"
                                >
                                  <Package className="w-3 h-3" />
                                  副本 {cardCopies.length}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void openTagEditor(card, '')}
                                title={rootTags.length ? `编辑快照根标签（当前：${rootTags.join('、')}）` : '给快照根打标签'}
                                className="text-white/30 hover:text-amber-200 px-1 leading-none"
                              >
                                <Tag className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemove({ path: card.bundlePath, name: card.name })}
                                title="移出 UFS：只删除这份快照索引，不动原目录与本机文件"
                                className="text-white/30 hover:text-red-300 px-1 leading-none"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </span>
                          </div>

                          <div className="flex items-center gap-2 flex-wrap text-[11px] text-white/40 pl-5">
                            <span className="px-1 py-0.5 rounded bg-white/5 text-white/50">{src.kind}</span>
                            {src.detail && (
                              <span className="font-mono break-all max-w-full" title={src.detail}>
                                {src.detail}
                              </span>
                            )}
                            {added && <span>加入 {added}</span>}
                            {card.summary && (
                              <span className="text-sky-200/55 font-mono tabular-nums">
                                {formatCount(card.summary.files)} 个文件 · {formatSize(card.summary.size)}
                              </span>
                            )}
                            {card.summary?.partial && (
                              <span className="text-amber-300/70 flex items-center gap-0.5">
                                <AlertTriangle className="w-3 h-3" />
                                部分不可读
                              </span>
                            )}
                            {(card.summary?.hashFailed ?? 0) > 0 && (
                              <span className="text-amber-300/70">{card.summary?.hashFailed} 个哈希失败</span>
                            )}
                            <span className="font-mono text-white/25 break-all" title={card.bundlePath}>
                              {card.bundlePath}
                            </span>
                          </div>

                          {cardOpen && (
                            <div className="pl-1">
                              {tree?.loading && <div className="text-white/35 text-xs py-1">读取快照中…</div>}
                              {tree?.error && (
                                <div className="text-rose-300/80 text-xs py-1 flex items-center gap-2">
                                  <span className="break-all">{tree.error}</span>
                                  <button
                                    type="button"
                                    onClick={() => void loadTree(card)}
                                    className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/15 text-white/70"
                                  >
                                    重试
                                  </button>
                                </div>
                              )}
                              {tree?.root && (
                                <SnapshotTree
                                  root={filterUfsTree(tree.root, query, cardTags, tagFilter)}
                                  tags={cardTags}
                                  forceOpen={!!q || !!tagFilter}
                                  collapseSignal={collapseSignal}
                                  tagFilter={tagFilter}
                                  onTagClick={(t) => setTagFilter((p) => (p === t ? null : t))}
                                  onEditTags={(rel, current) => {
                                    setTagEditor({
                                      key: card.id,
                                      bundleId: card.id,
                                      bundlePath: card.bundlePath,
                                      path: rel,
                                      current,
                                    })
                                  }}
                                  broken={tree.broken}
                                  source={card.source}
                                  copyIndex={copies?.index}
                                  onOpenCopies={(_fileKey, name, records) =>
                                    setCopyPanel({
                                      title: `副本 · ${name}`,
                                      subtitle: `${records.length} 条副本记录`,
                                      records,
                                    })
                                  }
                                />
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}

                    {data?.legacy.map((entry, i) => (
                      <LegacyRow key={`${entry.path}-${entry.name}-${i}`} entry={entry} />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {(q || tagFilter) && years !== null && years.length > 0 && (
        <div className="text-white/30 text-xs">
          搜索 / 标签筛选只覆盖快照名与已展开的树；未展开且名字不匹配的快照已临时隐藏。
        </div>
      )}

      {copyPanel && (
        <CopyModal
          title={copyPanel.title}
          subtitle={copyPanel.subtitle}
          records={copyPanel.records}
          drives={copies?.drives || new Map()}
          onClose={() => setCopyPanel(null)}
        />
      )}

      <TagEditorModal
        editor={tagEditor}
        allTags={allTags}
        onClose={() => setTagEditor(null)}
        pathLabel={tagEditor && tagEditor.path === '' ? '（快照根）' : undefined}
        onSave={(next) => {
          if (tagEditor) {
            applyTags(tagEditor.bundleId, tagEditor.bundlePath, tagEditor.path, next)
          }
          setTagEditor(null)
        }}
      />

      {confirmRemove && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4"
          onClick={() => {
            if (!removing) setConfirmRemove(null)
          }}
        >
          <div
            className="w-[min(92vw,420px)] rounded-xl bg-[#1b1f27] border border-white/10 p-4 space-y-3 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <Trash2 className="w-4 h-4 text-red-300/80" />
              <h3 className="text-white/90 font-medium text-sm">移出 UFS</h3>
            </div>
            <div className="text-white/55 text-xs leading-relaxed">
              将删除快照「{confirmRemove.name}」的这一份索引文件：
              <div className="font-mono text-white/40 break-all mt-1">{confirmRemove.path}</div>
              原始目录与本机文件不受影响；已打的标签文件保留。
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={removing}
                onClick={() => setConfirmRemove(null)}
                className="px-3 py-1.5 rounded-lg bg-white/5 text-white/70 hover:bg-white/15 text-sm disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={removing}
                onClick={() => void doRemove()}
                className="px-3 py-1.5 rounded-lg bg-red-500/80 hover:bg-red-500 text-white text-sm disabled:opacity-50"
              >
                {removing ? '删除中…' : '移出'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** 已加载年份的快照统计（按 meta.summary 累加） */
function summarizeYear(data: UfsYearData): { files: number; size: number } {
  let files = 0
  let size = 0
  for (const b of data.bundles) {
    files += b.summary?.files ?? 0
    size += b.summary?.size ?? 0
  }
  return { files, size }
}

/** 旧格式分片条目：只能列，不能展开（没有节点快照） */
function LegacyRow({ entry }: { entry: UfsLegacyEntry }) {
  const src = sourceLabel(entry.source)
  const added = formatMtime(entry.addedAt)
  return (
    <div className="rounded-lg bg-white/[0.02] border border-dashed border-white/10 px-2.5 py-1.5 text-xs flex items-center gap-2 flex-wrap">
      {entry.type === 'file' ? (
        <FileIcon className="w-3.5 h-3.5 text-white/40 shrink-0" />
      ) : (
        <Folder className="w-3.5 h-3.5 text-white/40 shrink-0" />
      )}
      <span className="text-white/70 truncate" title={entry.name}>
        {entry.name}
      </span>
      <span className="px-1 py-0.5 rounded bg-white/5 text-white/45">{src.kind}</span>
      {src.detail && <span className="font-mono text-white/35 break-all">{src.detail}</span>}
      {added && <span className="text-white/35">加入 {added}</span>}
      <span className="text-amber-300/60">旧格式分片 · 无节点快照，不能展开</span>
    </div>
  )
}

/** 只读快照树：持有展开状态（rel → open），行内自行分页 */
function SnapshotTree({
  root,
  tags,
  forceOpen,
  collapseSignal,
  tagFilter,
  onTagClick,
  onEditTags,
  broken,
  source,
  copyIndex,
  onOpenCopies,
}: {
  root: UfsTreeNode | null
  tags: Record<string, string[]>
  forceOpen: boolean
  collapseSignal: number
  tagFilter: string | null
  onTagClick: (tag: string) => void
  onEditTags: (rel: string, current: string[]) => void
  broken?: number
  source?: UfsSource
  copyIndex?: CopyIndex
  onOpenCopies?: (fileKey: string, name: string, records: CopyRecord[]) => void
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({})

  useEffect(() => {
    setOpen({})
  }, [collapseSignal])

  if (!root) {
    return <div className="text-white/30 text-xs px-1 py-1">无匹配的节点</div>
  }

  const toggleRel = (rel: string) => {
    setOpen((s) => ({ ...s, [rel]: !isOpenRel(s, rel) }))
  }

  return (
    <div className="pt-1">
      {broken ? (
        <div className="text-amber-300/60 text-[11px] px-2 pb-1">{broken} 行节点解析失败，已跳过</div>
      ) : null}
      <Row
        node={root}
        depth={0}
        open={open}
        forceOpen={forceOpen}
        toggleRel={toggleRel}
        tags={tags}
        tagFilter={tagFilter}
        onTagClick={onTagClick}
        onEditTags={onEditTags}
        source={source}
        copyIndex={copyIndex}
        onOpenCopies={onOpenCopies}
      />
    </div>
  )
}

/** 展开判定：外层根默认展开；筛选时全部强制展开 */
function isOpenRel(open: Record<string, boolean>, rel: string): boolean {
  const value = open[rel]
  if (value === undefined) return rel === ''
  return value
}

/** 树行：目录可展开，文件只读；每行右侧标签按钮 */
function shortHash(hash: string): string {
  // bundle 里的 hash 形如 "sha256:abcdef…"，去掉算法前缀只留前 10 位十六进制
  const hex = hash.replace(/^sha256:/i, '')
  return hex.slice(0, 10)
}

/** 某份快照里所有「有副本的文件」记录（按 fileKey 归集，供快照级面板） */
function collectBundleCopies(
  root: UfsTreeNode,
  source: UfsSource | undefined,
  index: CopyIndex | undefined,
): CopyRecord[] {
  if (!index) return []
  const out: CopyRecord[] = []
  const seen = new Set<string>()
  const walk = (node: UfsTreeNode) => {
    if (node.type === 'file') {
      const fileKey = volumeFileKey(source, node.rel)
      if (fileKey) {
        for (const record of index.byFileKey.get(fileKey) || []) {
          if (seen.has(record.id)) continue
          seen.add(record.id)
          out.push(record)
        }
      }
      return
    }
    for (const child of node.children) walk(child)
  }
  walk(root)
  return out
}

function Row({
  node,
  depth,
  open,
  forceOpen,
  toggleRel,
  tags,
  tagFilter,
  onTagClick,
  onEditTags,
  source,
  copyIndex,
  onOpenCopies,
}: {
  node: UfsTreeNode
  depth: number
  open: Record<string, boolean>
  forceOpen: boolean
  toggleRel: (rel: string) => void
  tags: Record<string, string[]>
  tagFilter: string | null
  onTagClick: (tag: string) => void
  onEditTags: (rel: string, current: string[]) => void
  source?: UfsSource
  copyIndex?: CopyIndex
  onOpenCopies?: (fileKey: string, name: string, records: CopyRecord[]) => void
}) {
  const [shown, setShown] = useState(PAGE)
  const [copied, setCopied] = useState(false)
  const ownTags = tags[node.rel] || []
  const hasChildren = node.type === 'dir' && node.children.length > 0
  const opened = forceOpen || isOpenRel(open, node.rel)
  const indent = { paddingLeft: `${depth * 14 + 8}px` }
  const mtime = formatMtime(node.mtime)
  const fileKey = node.type === 'file' ? volumeFileKey(source, node.rel) : ''
  const ownCopies = fileKey && copyIndex ? copyIndex.byFileKey.get(fileKey) : undefined
  const badge = copyBadgeOf(ownCopies)

  const copyHash = async () => {
    if (!node.hash) return
    try {
      await navigator.clipboard.writeText(node.hash)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }

  return (
    <div>
      <div className="group flex items-center gap-1 py-1 pr-2 rounded hover:bg-white/5" style={indent}>
        {hasChildren ? (
          <button
            type="button"
            onClick={() => toggleRel(node.rel)}
            className={`shrink-0 ${forceOpen ? 'text-white/30' : 'text-white/45 hover:text-white'}`}
            title={opened ? '收起' : '展开'}
          >
            {opened ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
        ) : (
          <span className="w-3.5 shrink-0" />
        )}
        {node.type === 'file' ? (
          <FileIcon className="w-4 h-4 text-white/45 shrink-0" />
        ) : opened && hasChildren ? (
          <FolderOpen className="w-4 h-4 text-sky-300/70 shrink-0" />
        ) : (
          <Folder className="w-4 h-4 text-sky-300/70 shrink-0" />
        )}
        <span className="text-white/75 text-sm truncate" title={node.rel || node.name}>
          {node.name}
        </span>
        {node.synth && (
          <span
            className="shrink-0 px-1 py-0.5 rounded text-[10px] leading-none bg-white/5 text-white/35"
            title="快照里缺这个父目录，按子节点路径补出来的占位目录"
          >
            补
          </span>
        )}

        {node.type === 'dir' ? (
          <span
            className="ml-1 shrink-0 text-sky-200/55 text-[11px] font-mono tabular-nums leading-none whitespace-nowrap"
            title={`文件 ${node.fileCount ?? 0} 个 · 共 ${node.totalSize ?? 0} 字节`}
          >
            {node.partialTree ? '≥' : ''}
            {formatCount(node.fileCount ?? 0)} 项 · {formatSize(node.totalSize ?? 0)}
          </span>
        ) : (
          <span className="ml-1 shrink-0 text-white/45 text-[11px] font-mono tabular-nums leading-none whitespace-nowrap">
            {formatSize(node.size)}
            {node.hashError && (
              <span className="text-amber-300/70" title={node.hashError}>
                {' · 哈希失败'}
              </span>
            )}
          </span>
        )}

        {badge && fileKey && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenCopies?.(fileKey, node.name, ownCopies || [])
            }}
            title={`${badge.title}\n点击查看远端目录`}
            className={`shrink-0 flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] leading-none whitespace-nowrap ${
              badge.status === 'conflict' || badge.status === 'failed'
                ? 'bg-amber-500/20 text-amber-200/90 hover:bg-amber-500/30'
                : badge.status === 'active'
                  ? 'bg-emerald-500/15 text-emerald-200/80 hover:bg-emerald-500/25'
                  : 'bg-white/5 text-white/40 hover:bg-white/10'
            }`}
          >
            <Package className="w-3 h-3" />
            {badge.label}
          </button>
        )}

        {node.type === 'file' && node.hash && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              void copyHash()
            }}
            title={`SHA-256：${node.hash}（点击复制）`}
            className="shrink-0 flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] font-mono leading-none bg-white/5 text-white/35 hover:text-white/70 hover:bg-white/10"
          >
            <Hash className="w-3 h-3" />
            {copied ? '已复制' : shortHash(node.hash)}
          </button>
        )}

        {mtime && (
          <span
            className="shrink-0 text-white/30 text-[11px] font-mono tabular-nums leading-none whitespace-nowrap"
            title={`最后修改 ${mtime}`}
          >
            改 {mtime}
          </span>
        )}

        {node.partial && (
          <span className="shrink-0 px-1 py-0.5 rounded text-[10px] leading-none bg-amber-500/15 text-amber-200/80">
            部分不可读
          </span>
        )}

        {ownTags.length > 0 && (
          <span className="flex items-center gap-1 flex-wrap ml-1">
            {ownTags.map((t) => (
              <UserTagChip key={t} tag={t} active={tagFilter === t} onClick={() => onTagClick(t)} />
            ))}
          </span>
        )}

        <span className="ml-auto shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onEditTags(node.rel, ownTags)
            }}
            title={ownTags.length ? `编辑标签（当前：${ownTags.join('、')}）` : '给该条目打标签'}
            className="shrink-0 text-white/30 hover:text-amber-200 px-1 leading-none"
          >
            <Tag className="w-3.5 h-3.5" />
          </button>
        </span>
      </div>

      {opened && hasChildren && (
        <div>
          {node.children.slice(0, shown).map((child) => (
            <Row
              key={child.rel}
              node={child}
              depth={depth + 1}
              open={open}
              forceOpen={forceOpen}
              toggleRel={toggleRel}
              tags={tags}
              tagFilter={tagFilter}
              onTagClick={onTagClick}
              onEditTags={onEditTags}
              source={source}
              copyIndex={copyIndex}
              onOpenCopies={onOpenCopies}
            />
          ))}
          {node.children.length > shown && (
            <button
              type="button"
              onClick={() => setShown((n) => n + PAGE)}
              className="text-white/40 hover:text-white/80 text-xs py-1"
              style={{ paddingLeft: `${(depth + 1) * 14 + 26}px` }}
            >
              显示更多（剩余 {node.children.length - shown}）
            </button>
          )}
        </div>
      )}
    </div>
  )
}
