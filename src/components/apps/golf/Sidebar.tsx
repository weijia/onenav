/**
 * 高尔夫球场地图 —— 侧边栏
 *
 * 概念上只有四块，顺序就是概念由粗到细的顺序：
 *   ① 看什么   —— 底图 / 视角（逐层检查，只淡化不隐藏）/ 范围（洞号）
 *   ② 显示哪些 —— 一棵对象树：取景框 · 区域面（含通行语义分组）· 设施点 · 码数线
 *   ③ 派生与找回 —— 自动可行区（算出来的）/ 已隐藏清单（藏起来的）
 *   ④ 清单     —— 设施清单 / 区域清单，用来点选定位，每行带单项眼睛
 *
 * 可见规则只有一条，所有开关都是它的一个因子：
 *   可见 = 类别开 × 语义开 × 洞号命中 × 未单项隐藏
 * 界面里凡是「同名不同物」都写清了：区域面（面）与设施点（点）分开命名，沙坑/果岭两边各自计数。
 *
 * 移动端由父组件把它包进抽屉（Drawer），本组件只负责内容。
 * 图层状态由父组件持有并持久化到 localStorage（见 GolfApp），本组件只负责发出变更。
 */

import { useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  CloudDownload,
  Download,
  Eye,
  EyeOff,
  Layers,
  Lock,
  MapPin,
  Navigation,
  Route,
  Ruler,
  Unlock,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react'
import {
  AREA_ACCESS_META,
  AREA_TYPES,
  AREA_TYPE_KEYS,
  BASEMAP_PROVIDERS,
  FACILITY_TYPES,
  FACILITY_TYPE_KEYS,
  LEVEL_META,
  areaAccess,
  facilityTitle,
  type AreaShape,
  type FacilityPoint,
  type GolfData,
  type LayerPrefs,
} from './types'
import { levelStats } from './levels'
import { distanceMeters, formatDistance, type DistanceUnit } from './geo'
import type { SelectedRef } from './MapCanvas'

export type ViewMode = 'hole' | 'all'

/** 面积显示：小于 1 公顷写平方米，以上写公顷（逐层检查主要看量级，不追求位数） */
function fmtArea(m2: number): string {
  if (!Number.isFinite(m2) || m2 <= 0) return '0 m²'
  if (m2 < 10000) return `${Math.round(m2)} m²`
  return `${(m2 / 10000).toFixed(2)} ha`
}

export interface SidebarProps {
  data: GolfData
  online: boolean
  unit: DistanceUnit
  onUnitChange: (u: DistanceUnit) => void
  viewMode: ViewMode
  onViewModeChange: (m: ViewMode) => void
  activeHole: number | null
  onActiveHoleChange: (n: number | null) => void
  layerPrefs: LayerPrefs
  onLayerChange: (patch: Partial<LayerPrefs>) => void
  /**
   * 自动可行区（= 取景框 − 禁入区）的即时结果。
   * 侧栏只做展示与开关，几何由 GolfApp 用 computeAutoDrivable 算好后传进来，
   * 保证「地图上画的那片青色」和「侧栏写的面积」是同一份结果。
   */
  autoDrivable?: {
    boundsCount: number
    forbiddenCount: number
    effectiveForbiddenCount: number
    areaM2: number
  }
  manageMode: boolean
  onToggleManage: () => void
  selected: SelectedRef | null
  onSelect: (sel: SelectedRef) => void
  /** 单个区域的显示 / 隐藏（区域列表里的眼睛按钮） */
  onToggleAreaHidden: (id: string) => void
  /** 单个设施的显示 / 隐藏（设施列表里的眼睛按钮） */
  onToggleFacilityHidden: (id: string) => void
  /** 单条码数线的显示 / 隐藏（已隐藏清单里的眼睛按钮） */
  onToggleLineHidden: (id: string) => void
  /** 把当前列表里所有隐藏的区域一次性恢复显示 */
  onShowAllAreas: () => void
  /** 一次性恢复所有被单独隐藏的目标（设施 / 区域 / 码数线） */
  onShowAllHidden: () => void
  /** 缩放到取景框（只动视野，不改开关） */
  onFitCourse: () => void
  /** 只看球场范围：缩放到取景框 + 关掉区域面/设施点/码数线/自动可行区 */
  onSoloCourse: () => void
  onImport: () => void
  onExport: () => void
  onPrecache: () => void
  precacheHint: string | null
  onLocate: () => void
  /** 打开「选择球场」面板（标题处点击） */
  onOpenCourses: () => void
  gpsActive: boolean
  /** 导航中的目标名称 */
  navigateTargetName: string | null
  onStopNavigate: () => void
  onClose?: () => void
}

/** 可折叠分区 */
function Section({
  title,
  icon,
  children,
  defaultOpen = false,
}: {
  title: string
  icon?: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="border-b border-white/10">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2.5 text-left text-white/70 hover:text-white hover:bg-white/5"
      >
        {icon}
        <span className="text-sm font-medium flex-1">{title}</span>
        {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
      </button>
      {open && <div className="px-3 pb-3 space-y-2">{children}</div>}
    </div>
  )
}

/** 通用勾选行 */
function CheckRow({
  label,
  color,
  checked,
  onChange,
}: {
  label: string
  color?: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <label className="flex items-center gap-2 py-1 cursor-pointer min-h-[28px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="w-4 h-4 rounded accent-blue-500"
      />
      {color && <span className="w-3 h-3 rounded-sm shrink-0" style={{ background: color }} />}
      <span className="text-sm text-white/70">{label}</span>
    </label>
  )
}

export default function Sidebar(props: SidebarProps) {
  const {
    data,
    online,
    unit,
    onUnitChange,
    viewMode,
    onViewModeChange,
    activeHole,
    onActiveHoleChange,
    layerPrefs,
    onLayerChange,
    autoDrivable,
    manageMode,
    onToggleManage,
    selected,
    onSelect,
    onToggleAreaHidden,
    onToggleFacilityHidden,
    onToggleLineHidden,
    onShowAllAreas,
    onShowAllHidden,
    onFitCourse,
    onSoloCourse,
    onImport,
    onExport,
    onPrecache,
    precacheHint,
    onLocate,
    onOpenCourses,
    gpsActive,
    navigateTargetName,
    onStopNavigate,
    onClose,
  } = props

  /** 层级统计：球场取景框 / 地类 / 设施 各层块数与面积，逐层检查的客观口径 */
  const levels = useMemo(() => levelStats(data), [data])

  /** 当前洞的 Tee → Green 码数（按 Tee 分级分组） */
  const holeInfo = useMemo(() => {
    if (activeHole === null) return null
    const hole = data.holes.find((h) => h.number === activeHole)
    if (!hole) return null
    const green = data.facilities.find((f) => f.hole === activeHole && f.type === 'green')
    const tees = data.facilities.filter((f) => f.hole === activeHole && f.type === 'tee')
    const teeDistances = tees
      .map((t) => ({
        id: t.id,
        label: facilityTitle(t),
        meters: green ? distanceMeters([t.lng, t.lat], [green.lng, green.lat]) : null,
      }))
      .sort((a, b) => (b.meters ?? 0) - (a.meters ?? 0))
    return { hole, green, teeDistances }
  }, [activeHole, data.holes, data.facilities])

  /** 列表：当前洞（或全场）的设施与区域 */
  const listItems = useMemo(() => {
    const facilities = data.facilities.filter(
      (f) => activeHole === null || f.hole === activeHole || f.hole === undefined,
    )
    const areas = data.areas.filter(
      (a) => activeHole === null || a.hole === activeHole || a.hole === undefined,
    )
    return { facilities, areas }
  }, [data.facilities, data.areas, activeHole])

  /**
   * 被单独隐藏的目标清单（设施 / 区域 / 码数线）。
   * 隐藏之后它们在图上就不画了，点不到，所以必须在这里留一个「找回」入口，
   * 否则刷新一次就永远找不到、也不知道自己藏了什么。
   */
  const hiddenItems = useMemo(() => {
    const fac = data.facilities
      .filter((f) => f.hidden)
      .map((f) => ({
        kind: 'facility' as const,
        id: f.id,
        label: facilityTitle(f),
        color: FACILITY_TYPES[f.type]?.color,
      }))
    const ar = data.areas
      .filter((a) => a.hidden)
      .map((a) => ({
        kind: 'area' as const,
        id: a.id,
        label: a.name || AREA_TYPES[a.type]?.label || a.type,
        color: AREA_TYPES[a.type]?.fillColor,
      }))
    const ln = data.lines
      .filter((l) => l.hidden)
      .map((l) => ({ kind: 'line' as const, id: l.id, label: l.label || '码数线', color: '#f97316' }))
    return [...fac, ...ar, ...ln]
  }, [data.facilities, data.areas, data.lines])

  const toggleAllFacilityTypes = (v: boolean) => {
    const next: Record<string, boolean> = {}
    for (const k of FACILITY_TYPE_KEYS) next[k] = v
    onLayerChange({ facilityTypes: next })
  }
  const toggleAllHoles = (v: boolean) => {
    const next: Record<string, boolean> = {}
    for (const h of data.holes) next[String(h.number)] = v
    onLayerChange({ holes: next })
  }
  const toggleAllAreaTypes = (v: boolean) => {
    const next: Record<string, boolean> = {}
    for (const k of AREA_TYPE_KEYS) next[k] = v
    onLayerChange({ areaTypes: next })
  }

  /** 每类设施点的数量：开关旁边不写数量，用户看不出「关掉的是 0 还是 12 个」 */
  const facilityCounts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const f of data.facilities) m[f.type] = (m[f.type] ?? 0) + 1
    return m
  }, [data.facilities])

  /** 区域面按通行语义的块数：语义是同一批面的第二套分组，必须给出块数才看得出影响面 */
  const accessCounts = useMemo(() => {
    const c = { forbidden: 0, drivable: 0, neutral: 0 }
    for (const a of data.areas) c[areaAccess(a.type)] += 1
    return c
  }, [data.areas])

  /** 带洞号的对象数：洞号是「范围」而非「类别」，得说清它能筛掉多少东西 */
  const holeBoundCount = useMemo(
    () =>
      data.areas.filter((a) => a.hole !== undefined).length +
      data.facilities.filter((f) => f.hole !== undefined).length,
    [data.areas, data.facilities],
  )

  /**
   * 某个对象为什么在图上没出现：列表里直接标出原因。
   * 没有这个标签时，用户看到「类别勾着、数量也对，可是地图上没有」，只能挨个试开关。
   */
  const facilityReason = (f: FacilityPoint): string | null => {
    if (f.hidden) return '单项隐藏'
    if (layerPrefs.facilityTypes[f.type] === false) return '类别关闭'
    if (f.hole !== undefined && layerPrefs.holes[String(f.hole)] === false) return '洞号未选'
    return null
  }
  const areaReason = (a: AreaShape): string | null => {
    if (a.hidden) return '单项隐藏'
    if (layerPrefs.areaTypes[a.type] === false) return '类别关闭'
    const access = areaAccess(a.type)
    if (access === 'forbidden' && layerPrefs.showForbidden === false) return '禁入区关闭'
    if (access === 'drivable' && layerPrefs.showDrivable === false) return '可通行区关闭'
    if (a.hole !== undefined && layerPrefs.holes[String(a.hole)] === false) return '洞号未选'
    return null
  }

  return (
    <div className="flex flex-col h-full text-white">
      {/* 标题 + 在线状态 */}
      <div className="px-3 py-3 border-b border-white/10">
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <button
              onClick={onOpenCourses}
              className="w-full text-left group"
              title="选择 / 切换球场"
            >
              <div className="flex items-center gap-1">
                <h2 className="text-white/90 font-medium truncate">{data.courseName}</h2>
                <ChevronDown className="w-4 h-4 text-white/40 shrink-0 group-hover:text-white/70" />
              </div>
              <div className="text-[11px] text-white/35 mt-0.5">
                点击切换球场
                {(data.courseLibrary?.length ?? 0) > 0 ? `（已存 ${data.courseLibrary?.length} 个）` : ''}
              </div>
            </button>
            <div className="flex items-center gap-1.5 mt-1 text-xs">
              {online ? (
                <>
                  <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">在线</span>
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-amber-400" />
                  <span className="text-amber-400">离线（只读本地缓存）</span>
                </>
              )}
            </div>
          </div>
          {onClose && (
            <button
              onClick={onClose}
              className="shrink-0 px-2 py-1 rounded text-white/50 hover:text-white hover:bg-white/10 text-xs"
            >
              收起
            </button>
          )}
        </div>
      </div>

      {/* 视图模式 + 单位 */}
      <div className="px-3 py-2.5 border-b border-white/10 space-y-2">
        <div className="flex gap-1">
          <button
            onClick={() => onViewModeChange('hole')}
            className={`flex-1 px-2 py-1.5 rounded-lg text-xs ${
              viewMode === 'hole' ? 'bg-blue-500/80 text-white' : 'bg-white/5 text-white/60 hover:bg-white/10'
            }`}
          >
            单洞视图
          </button>
          <button
            onClick={() => onViewModeChange('all')}
            className={`flex-1 px-2 py-1.5 rounded-lg text-xs ${
              viewMode === 'all' ? 'bg-blue-500/80 text-white' : 'bg-white/5 text-white/60 hover:bg-white/10'
            }`}
          >
            全场总览
          </button>
        </div>
        <div className="flex items-center gap-2">
          <Ruler className="w-3.5 h-3.5 text-white/40" />
          <div className="flex gap-1 flex-1">
            <button
              onClick={() => onUnitChange('yard')}
              className={`flex-1 px-2 py-1 rounded text-xs ${
                unit === 'yard' ? 'bg-white/20 text-white' : 'bg-white/5 text-white/50 hover:bg-white/10'
              }`}
            >
              码
            </button>
            <button
              onClick={() => onUnitChange('meter')}
              className={`flex-1 px-2 py-1 rounded text-xs ${
                unit === 'meter' ? 'bg-white/20 text-white' : 'bg-white/5 text-white/50 hover:bg-white/10'
              }`}
            >
              米
            </button>
          </div>
        </div>
      </div>

      {/* 洞号切换 */}
      <div className="px-3 py-2.5 border-b border-white/10">
        <div className="grid grid-cols-6 gap-1">
          {data.holes.map((h) => (
            <button
              key={h.number}
              onClick={() => {
                onActiveHoleChange(h.number)
                onViewModeChange('hole')
              }}
              className={`h-9 rounded text-xs font-medium ${
                activeHole === h.number && viewMode === 'hole'
                  ? 'bg-blue-500 text-white'
                  : 'bg-white/5 text-white/60 hover:bg-white/10'
              }`}
            >
              {h.number}
            </button>
          ))}
        </div>
        {viewMode === 'hole' && activeHole !== null && (
          <button
            onClick={() => onViewModeChange('all')}
            className="mt-2 w-full px-2 py-1 rounded text-xs bg-white/5 text-white/50 hover:bg-white/10"
          >
            返回全场
          </button>
        )}
      </div>

      {/* 当前洞信息卡 */}
      {holeInfo && (
        <div className="px-3 py-2.5 border-b border-white/10">
          <div className="rounded-lg bg-white/5 p-2.5">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-white/90 font-medium">第 {holeInfo.hole.number} 洞</span>
              <span className="px-1.5 py-0.5 rounded bg-white/10 text-xs text-white/60">
                Par {holeInfo.hole.par}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-white/10 text-xs text-white/60">
                SI {holeInfo.hole.strokeIndex}
              </span>
            </div>
            {holeInfo.teeDistances.length > 0 ? (
              <div className="space-y-1">
                {holeInfo.teeDistances.map((t) => (
                  <div key={t.id} className="flex justify-between text-xs">
                    <span className="text-white/60">{t.label}</span>
                    <span className="text-white/80">
                      {t.meters === null ? '—' : formatDistance(t.meters, unit)}
                    </span>
                  </div>
                ))}
                <div className="text-[11px] text-white/35 pt-0.5">↑ 各 Tee 到果岭距离</div>
              </div>
            ) : (
              <p className="text-xs text-white/40">该洞还没有 Tee / 果岭标记</p>
            )}
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        {/* ① 看什么：底图 / 视角 / 范围 —— 这三样只改「怎么看」，不改「有什么」 */}
        <Section title="① 看什么" icon={<Eye className="w-4 h-4" />} defaultOpen>
          {/* 底图 */}
          <div>
            <p className="text-xs text-white/40 mb-1">底图</p>
            <div className="grid grid-cols-2 gap-1">
              {BASEMAP_PROVIDERS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => onLayerChange({ basemap: p.id })}
                  className={`px-2 py-1.5 rounded text-xs ${
                    layerPrefs.basemap === p.id
                      ? 'bg-blue-500/80 text-white'
                      : 'bg-white/5 text-white/60 hover:bg-white/10'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* 视角：只调强调度，不隐藏任何对象 */}
          <div>
            <p className="text-xs text-white/40 mb-1">视角（逐层检查）</p>
            <div className="grid grid-cols-4 gap-1">
              {(['all', 0, 1, 2] as const).map((v) => {
                const cur = (layerPrefs.inspectLevel ?? 'all') === v
                const text = v === 'all' ? '全部' : LEVEL_META[v].short
                return (
                  <button
                    key={String(v)}
                    onClick={() => onLayerChange({ inspectLevel: v })}
                    className={`h-7 rounded text-[11px] ${
                      cur ? 'bg-teal-500/80 text-white' : 'bg-white/5 text-white/55 hover:bg-white/10'
                    }`}
                  >
                    {text}
                  </button>
                )
              })}
            </div>
            <p className="text-[11px] text-white/35 leading-4 pt-1">
              视角只决定哪一层正常显示、其它层淡化留在底下做对位参照，不隐藏任何对象；要真的不画某一类，
              去下面「② 显示哪些」。
            </p>
          </div>

          {/* 只看整个球场：缩放到取景框 + 一键清空其它图层 */}
          <div>
            <p className="text-xs text-white/40 mb-1">只看整个球场（L0 取景框）</p>
            <div className="grid grid-cols-2 gap-1">
              <button
                onClick={onFitCourse}
                className="h-7 rounded text-[11px] bg-white/5 text-white/60 hover:bg-white/10"
              >
                缩放到取景框
              </button>
              <button
                onClick={onSoloCourse}
                className="h-7 rounded text-[11px] bg-white/5 text-white/60 hover:bg-white/10"
              >
                只剩取景框
              </button>
            </div>
            <p className="text-[11px] text-white/35 leading-4 pt-1">
              「缩放到取景框」只动视野，不改任何开关；「只剩取景框」会把区域面、设施点、码数线、自动可行区一起关掉，
              图上只留球场范围虚线，要回来看 ② 重新勾。配「港府高清」底图就是整场最清楚的一屏。
            </p>
          </div>

          {/* 范围：洞号 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <p className="text-xs text-white/40">范围：洞号</p>
              <div className="flex gap-1">
                <button
                  onClick={() => toggleAllHoles(true)}
                  className="text-[11px] px-1.5 py-0.5 rounded bg-white/5 text-white/50 hover:bg-white/10"
                >
                  全选
                </button>
                <button
                  onClick={() => toggleAllHoles(false)}
                  className="text-[11px] px-1.5 py-0.5 rounded bg-white/5 text-white/50 hover:bg-white/10"
                >
                  全不选
                </button>
              </div>
            </div>
            <div className="grid grid-cols-6 gap-1">
              {data.holes.map((h) => {
                const on = layerPrefs.holes[String(h.number)] !== false
                return (
                  <button
                    key={h.number}
                    onClick={() =>
                      onLayerChange({ holes: { ...layerPrefs.holes, [String(h.number)]: !on } })
                    }
                    className={`h-9 rounded leading-none flex flex-col items-center justify-center gap-0.5 ${
                      on ? 'bg-emerald-500/70 text-white' : 'bg-white/5 text-white/35'
                    }`}
                    title={`第 ${h.number} 洞 · Par ${h.par} · 差点 ${h.strokeIndex}${h.note ? ` · ${h.note}` : ''}`}
                  >
                    <span className="text-xs">{h.number}</span>
                    <span className="text-[9px] opacity-70">P{h.par}</span>
                  </button>
                )
              })}
            </div>
            <p className="text-[11px] text-white/35 leading-4 pt-1">
              只对带洞号的对象生效（当前 {holeBoundCount} 个）；没挂洞号的面和点不受影响。
            </p>
          </div>
        </Section>

        {/* ② 显示哪些：一棵对象树。这里的开关只决定「画不画」，不动任何数据 */}
        <Section title="② 显示哪些" icon={<Layers className="w-4 h-4" />} defaultOpen>
          <p className="text-[11px] text-white/35 leading-4 pb-1.5">
            可见 = 类别开 × 语义开 × 洞号命中 × 未单项隐藏。任一项关掉就不画，但几何与通行语义都还在。
          </p>

          {/* L0 取景框 */}
          <div className="rounded border border-white/10 bg-white/[0.03] px-2 py-1.5 mb-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[12px] text-white/80 leading-4">{LEVEL_META[0].label}</span>
              <span className="text-[11px] text-white/40 shrink-0">
                {levels[0] ? `${levels[0].count} 环 · ${fmtArea(levels[0].areaM2)}` : '—'}
              </span>
            </div>
            <CheckRow
              label="显示取景框（虚线，不是要素）"
              color={LEVEL_META[0].color}
              checked={layerPrefs.showBounds !== false}
              onChange={(v) => onLayerChange({ showBounds: v })}
            />
          </div>

          {/* 区域面 */}
          <div className="rounded border border-white/10 bg-white/[0.03] px-2 py-1.5 mb-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-white/80">区域面（面要素）</span>
              <div className="flex gap-1">
                <button
                  onClick={() => toggleAllAreaTypes(true)}
                  className="text-[11px] px-1.5 py-0.5 rounded bg-white/5 text-white/50 hover:bg-white/10"
                >
                  全选
                </button>
                <button
                  onClick={() => toggleAllAreaTypes(false)}
                  className="text-[11px] px-1.5 py-0.5 rounded bg-white/5 text-white/50 hover:bg-white/10"
                >
                  全不选
                </button>
              </div>
            </div>
            <p className="text-[10px] text-white/30 leading-3">
              树林·水域·沙坑群·果岭·球车道…都在这组；下面的「语义」是同一批面的另一种分组方式。
            </p>

            {/* 语义分组：同一批面的第二套开关 */}
            <div className="mt-1 pt-1 border-t border-white/10">
              <p className="text-[10px] text-white/30">再按通行语义切一刀</p>
              <CheckRow
                label={`${AREA_ACCESS_META.forbidden.label} ${accessCounts.forbidden} 块`}
                color={AREA_ACCESS_META.forbidden.color}
                checked={layerPrefs.showForbidden !== false}
                onChange={(v) => onLayerChange({ showForbidden: v })}
              />
              <CheckRow
                label={`${AREA_ACCESS_META.drivable.label} ${accessCounts.drivable} 块`}
                color={AREA_ACCESS_META.drivable.color}
                checked={layerPrefs.showDrivable !== false}
                onChange={(v) => onLayerChange({ showDrivable: v })}
              />
              <p className="text-[10px] text-white/30 leading-3 mt-0.5">
                语义与类型是「与」的关系：关掉禁入区，沙坑/树林/水域即使类型勾着也不画。
                中性面 {accessCounts.neutral} 块只看类型。
              </p>
            </div>

            {/* L1 / L2 逐个类型 */}
            {levels
              .filter((lv) => lv.level > 0)
              .map((lv) => (
                <div key={lv.level} className="mt-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] text-white/70">{LEVEL_META[lv.level].label}</span>
                    <span className="text-[10px] text-white/35 shrink-0">
                      {lv.count} 块 · {fmtArea(lv.areaM2)}
                    </span>
                  </div>
                  {lv.types.length === 0 ? (
                    <p className="text-[11px] text-amber-300/70 leading-4">本层还没有标注</p>
                  ) : (
                    lv.types.map((t) => (
                      <CheckRow
                        key={t.type}
                        label={`${AREA_TYPES[t.type].label} ${t.count} 块 · ${fmtArea(t.areaM2)}`}
                        color={AREA_TYPES[t.type].fillColor}
                        checked={layerPrefs.areaTypes[t.type] !== false}
                        onChange={(v) =>
                          onLayerChange({ areaTypes: { ...layerPrefs.areaTypes, [t.type]: v } })
                        }
                      />
                    ))
                  )}
                </div>
              ))}
          </div>

          {/* 设施点 */}
          <div className="rounded border border-white/10 bg-white/[0.03] px-2 py-1.5 mb-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-white/80">设施点（点标记）</span>
              <div className="flex gap-1">
                <button
                  onClick={() => toggleAllFacilityTypes(true)}
                  className="text-[11px] px-1.5 py-0.5 rounded bg-white/5 text-white/50 hover:bg-white/10"
                >
                  全选
                </button>
                <button
                  onClick={() => toggleAllFacilityTypes(false)}
                  className="text-[11px] px-1.5 py-0.5 rounded bg-white/5 text-white/50 hover:bg-white/10"
                >
                  全不选
                </button>
              </div>
            </div>
            <p className="text-[10px] text-white/30 leading-3">
              这里的「沙坑 / 果岭」是图上的点标记；同名的是面，在上面「区域面」那组里。
            </p>
            {FACILITY_TYPE_KEYS.map((k) => (
              <CheckRow
                key={k}
                label={`${FACILITY_TYPES[k].label} ${facilityCounts[k] ?? 0} 个`}
                color={FACILITY_TYPES[k].color}
                checked={layerPrefs.facilityTypes[k] !== false}
                onChange={(v) =>
                  onLayerChange({ facilityTypes: { ...layerPrefs.facilityTypes, [k]: v } })
                }
              />
            ))}
          </div>

          {/* 码数线 */}
          <div className="rounded border border-white/10 bg-white/[0.03] px-2 py-1.5">
            <CheckRow
              label={`码数线 ${data.lines.length} 条`}
              color="#f97316"
              checked={layerPrefs.showDistanceLines}
              onChange={(v) => onLayerChange({ showDistanceLines: v })}
            />
            <p className="text-[10px] text-white/30 leading-3">测量辅助线，不是球场要素，不进导航几何。</p>
          </div>
        </Section>

        {/* ③ 派生与找回：算出来的东西 + 被藏起来的清单 */}
        <Section title="③ 派生与找回" icon={<Route className="w-4 h-4" />}>
          <div>
            <p className="text-xs text-white/40 mb-1">自动可行区（禁入面反推，派生结果）</p>
            <CheckRow
              label="绿 = 可行驶（场内减去禁区）"
              color="#22d3ee"
              checked={layerPrefs.showAutoDrivable !== false}
              onChange={(v) => onLayerChange({ showAutoDrivable: v })}
            />
            {autoDrivable && autoDrivable.boundsCount > 0 ? (
              <>
                <p className="text-[11px] text-white/35 leading-4 pt-0.5">
                  取景框 {autoDrivable.boundsCount} 环 − 参与相减的禁入面{' '}
                  {autoDrivable.effectiveForbiddenCount} 块 ≈{' '}
                  {(autoDrivable.areaM2 / 10000).toFixed(2)} 万 m²
                </p>
                {autoDrivable.forbiddenCount > autoDrivable.effectiveForbiddenCount && (
                  <p className="text-[11px] text-amber-300/70 leading-4">
                    禁入类共 {autoDrivable.forbiddenCount} 块，其中{' '}
                    {autoDrivable.forbiddenCount - autoDrivable.effectiveForbiddenCount} 块整个落在取景框外，
                    相减时没有交集、不参与，等于白圈了，该挪进来或删掉。
                  </p>
                )}
                {accessCounts.forbidden > autoDrivable.forbiddenCount && (
                  <p className="text-[11px] text-amber-300/70 leading-4">
                    另有 {accessCounts.forbidden - autoDrivable.forbiddenCount} 块禁入面没交代形状（点不够 / 缺半径），
                    同样不参与相减，需要重画。
                  </p>
                )}
              </>
            ) : (
              <p className="text-[11px] text-amber-300/80 leading-4 pt-0.5">
                还没有取景框：先在「画多边形」里选「取景框」沿球场外围描一圈，再圈禁区（果岭 / 沙坑 / 水域 /
                林地 / 界外），剩余部分自动成为可行区。
              </p>
            )}
            <p className="text-[11px] text-white/35 leading-4 pt-0.5">
              它不是标注数据，是「取景框 − 禁入面」算出来的结果，所以没有单独开关之外的东西；
              单项隐藏的禁区照样参与相减。
            </p>
          </div>
        </Section>

        {/* ④ 清单：点选定位用，不是显示开关 */}
        <Section title={`设施清单（${listItems.facilities.length}）`} icon={<MapPin className="w-4 h-4" />}>
          {listItems.facilities.length === 0 ? (
            <p className="text-xs text-white/35">暂无设施标记</p>
          ) : (
            <div className="space-y-1">
              {listItems.facilities.map((f: FacilityPoint) => {
                const reason = facilityReason(f)
                return (
                <div
                  key={f.id}
                  className={`w-full flex items-center gap-2 pl-2 pr-1 py-1.5 rounded text-xs ${
                    selected?.id === f.id ? 'bg-blue-500/30' : 'hover:bg-white/10'
                  } ${reason ? 'opacity-50' : ''}`}
                >
                  <button
                    onClick={() => onSelect({ kind: 'facility', id: f.id })}
                    className="flex items-center gap-2 flex-1 min-w-0 text-left"
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ background: FACILITY_TYPES[f.type]?.color }}
                    />
                    <span className="truncate flex-1 text-white/75">{facilityTitle(f)}</span>
                    {reason && (
                      <span className="text-[10px] text-amber-300/80 shrink-0">{reason}</span>
                    )}
                    {f.hole !== undefined && (
                      <span className="text-white/35 shrink-0">#{f.hole}</span>
                    )}
                  </button>
                  {/* 单个设施的显示开关：只改渲染，不动坐标 */}
                  <button
                    onClick={() => onToggleFacilityHidden(f.id)}
                    title={f.hidden ? '显示这个设施' : '隐藏这个设施（只隐藏显示，不删除）'}
                    aria-label={f.hidden ? '显示这个设施' : '隐藏这个设施'}
                    className={`shrink-0 p-1 rounded ${
                      f.hidden ? 'text-white/40 hover:text-white/70' : 'text-emerald-300/80 hover:text-emerald-200'
                    }`}
                  >
                    {f.hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                )
              })}
            </div>
          )}
        </Section>

        {/* 区域清单 */}
        <Section title={`区域清单（${listItems.areas.length}）`} icon={<Layers className="w-4 h-4" />}>
          {listItems.areas.length === 0 ? (
            <p className="text-xs text-white/35">暂无区域</p>
          ) : (
            <div className="space-y-1">
              {listItems.areas.some((a) => a.hidden) && (
                <button
                  onClick={onShowAllAreas}
                  className="w-full flex items-center justify-center gap-1 px-2 py-1 rounded text-[11px] bg-white/5 text-white/60 hover:bg-white/10"
                >
                  <Eye className="w-3 h-3" />
                  全部显示（{listItems.areas.filter((a) => a.hidden).length} 个已隐藏）
                </button>
              )}
              {listItems.areas.map((a: AreaShape) => {
                const reason = areaReason(a)
                return (
                <div
                  key={a.id}
                  className={`w-full flex items-center gap-2 pl-2 pr-1 py-1.5 rounded text-xs ${
                    selected?.id === a.id ? 'bg-blue-500/30' : 'hover:bg-white/10'
                  } ${reason ? 'opacity-50' : ''}`}
                >
                  <button
                    onClick={() => onSelect({ kind: 'area', id: a.id })}
                    className="flex items-center gap-2 flex-1 min-w-0 text-left"
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ background: AREA_TYPES[a.type]?.fillColor }}
                    />
                    <span className="truncate flex-1 text-white/75">
                      {a.name || AREA_TYPES[a.type].label}
                    </span>
                    {reason && (
                      <span className="text-[10px] text-amber-300/80 shrink-0">{reason}</span>
                    )}
                    {a.hole !== undefined && <span className="text-white/35 shrink-0">#{a.hole}</span>}
                  </button>
                  {/* 单个区域的显示开关：只改渲染，不动几何 */}
                  <button
                    onClick={() => onToggleAreaHidden(a.id)}
                    title={a.hidden ? '显示这个区域' : '隐藏这个区域（只隐藏显示，不删除）'}
                    aria-label={a.hidden ? '显示这个区域' : '隐藏这个区域'}
                    className={`shrink-0 p-1 rounded ${
                      a.hidden ? 'text-white/40 hover:text-white/70' : 'text-emerald-300/80 hover:text-emerald-200'
                    }`}
                  >
                    {a.hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                )
              })}
            </div>
          )}
        </Section>

        {/* 已隐藏清单：隐藏不是删除，这里是唯一的「找回」入口 */}
        <Section
          title={`找回：已隐藏（${hiddenItems.length}）`}
          icon={<EyeOff className="w-4 h-4" />}
        >
          {hiddenItems.length === 0 ? (
            <p className="text-xs text-white/35 leading-5">
              没有单独隐藏的目标。在地图上点选任一设施 / 区域 / 码数线，信息卡右上角的
              「隐藏」就只藏这一个。
            </p>
          ) : (
            <div className="space-y-1">
              <button
                onClick={onShowAllHidden}
                className="w-full flex items-center justify-center gap-1 px-2 py-1 rounded text-[11px] bg-white/5 text-white/60 hover:bg-white/10"
              >
                <Eye className="w-3 h-3" />
                全部显示（{hiddenItems.length} 个已隐藏）
              </button>
              {hiddenItems.map((h) => (
                <div
                  key={`${h.kind}:${h.id}`}
                  className={`w-full flex items-center gap-2 pl-2 pr-1 py-1.5 rounded text-xs opacity-60 hover:opacity-90 ${
                    selected?.id === h.id ? 'bg-blue-500/30' : 'hover:bg-white/10'
                  }`}
                >
                  <button
                    onClick={() => onSelect({ kind: h.kind, id: h.id })}
                    className="flex items-center gap-2 flex-1 min-w-0 text-left"
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ background: h.color }}
                    />
                    <span className="truncate flex-1 text-white/75">{h.label}</span>
                    <span className="text-white/30 shrink-0">
                      {h.kind === 'facility' ? '设施' : h.kind === 'area' ? '区域' : '线'}
                    </span>
                  </button>
                  <button
                    onClick={() =>
                      h.kind === 'facility'
                        ? onToggleFacilityHidden(h.id)
                        : h.kind === 'area'
                          ? onToggleAreaHidden(h.id)
                          : onToggleLineHidden(h.id)
                    }
                    title="重新显示（不恢复也不影响数据）"
                    aria-label="重新显示"
                    className="shrink-0 p-1 rounded text-white/40 hover:text-white/70"
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </Section>
      </div>

      {/* GPS / 导航状态 */}
      <div className="px-3 py-2 border-t border-white/10 space-y-1.5">
        <button
          onClick={onLocate}
          className={`w-full flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg text-xs ${
            gpsActive ? 'bg-emerald-500/25 text-emerald-300' : 'bg-white/5 text-white/60 hover:bg-white/10'
          }`}
        >
          <Navigation className="w-3.5 h-3.5" />
          {gpsActive ? 'GPS 已开启' : '开启 GPS 定位'}
        </button>
        {navigateTargetName && (
          <div className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-blue-500/15 text-xs">
            <Navigation className="w-3.5 h-3.5 text-blue-300 shrink-0" />
            <span className="truncate flex-1 text-blue-200">导航中：{navigateTargetName}</span>
            <button onClick={onStopNavigate} className="text-white/50 hover:text-white shrink-0">
              结束
            </button>
          </div>
        )}
      </div>

      {/* 底部工具区 */}
      <div className="px-3 py-2.5 border-t border-white/10 space-y-2">
        <button
          onClick={onToggleManage}
          className={`w-full flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg text-xs ${
            manageMode ? 'bg-amber-500/80 text-white' : 'bg-white/5 text-white/60 hover:bg-white/10'
          }`}
        >
          {manageMode ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
          {manageMode ? '退出管理模式' : '进入管理模式'}
        </button>

        <div className="grid grid-cols-3 gap-1">
          <button
            onClick={onImport}
            className="flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-xs bg-white/5 text-white/60 hover:bg-white/10"
          >
            <Upload className="w-3.5 h-3.5" /> 导入
          </button>
          <button
            onClick={onExport}
            className="flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-xs bg-white/5 text-white/60 hover:bg-white/10"
          >
            <Download className="w-3.5 h-3.5" /> 导出
          </button>
          <button
            onClick={onPrecache}
            className="flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-xs bg-white/5 text-white/60 hover:bg-white/10"
          >
            <CloudDownload className="w-3.5 h-3.5" /> 缓存
          </button>
        </div>
        {precacheHint && <p className="text-[11px] text-white/40 text-center">{precacheHint}</p>}
      </div>
    </div>
  )
}
