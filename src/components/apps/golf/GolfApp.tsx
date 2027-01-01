/**
 * 高尔夫球场地图 —— 主组件
 *
 * 负责：状态编排、绘制工具、搜索定位、GPS/导航、导入导出、管理模式门禁。
 * 数据层走共享层 useSharedGolfData：读写 golf 独立库（onenav-golf），经 appId=golf 的
 * zen-fs-config 数据同步组跨设备同步；与球场避障导航页共享同一份数据。
 * 任一页面标注的更新，另一页面刷新后即可见。
 *
 * 【坐标约定】所有业务坐标都是 GCJ-02 [lng, lat]。
 * 唯一例外：浏览器 Geolocation 返回的是 WGS-84，因此定位回调里要转成 GCJ-02 再入库/计算。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { Check, Circle, Flag, Locate, Menu, Plus, Route, Ruler, Search, Square, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useSharedGolfData } from '@/lib/golf-shared'
import GolfSyncPanel from '@/components/apps/golf-nav/GolfSyncPanel'
import {
  FACILITY_TYPES,
  AREA_TYPES,
  AREA_TYPE_KEYS,
  FACILITY_TYPE_KEYS,
  areaAccess,
  createDefaultGolfData,
  facilityTitle,
  getBasemap,
  normalizeCourses,
  needsNormalize,
  removeCourseFromLibrary,
  startNewCourse,
  switchToCourse,
  uid,
  type AreaShape,
  type DistanceLine,
  type FacilityPoint,
  type GolfData,
  type LayerPrefs,
} from './types'
import { bandPolygon, distanceMeters, formatDistance, wgs84ToGcj02, type DistanceUnit } from './geo'
import { circleRing, computeAutoDrivable } from './drivable'
import { hiddenCounts, isHidden, restoreAll } from './visibility'
import MapCanvas, { type DrawMode, type SelectedRef } from './MapCanvas'
import Sidebar, { type ViewMode } from './Sidebar'
import FeatureCard from './FeatureCard'
import CoursePanel from './CoursePanel'
import { applyImport, parseImportText, precacheTiles, toGeoJSON, type ImportMode } from './io'

/** 管理模式固定口令（用户指定） */
const MANAGE_PASSWORD = '123'

/**
 * 视野相关的两个「待办标记」。
 * 放模块级普通对象而不是 useRef：它们描述的是「这一个球场视图现在等着做什么」，
 * 不是随渲染变化的状态；而且 React Compiler 的 lint 不允许在回调里改 useRef.current。
 */
const viewFlags = {
  /** 等 GPS 首次回调就把视野居中到「我的位置」（只有用户显式点定位、或空球场开页才置 true） */
  pendingCenterOnUser: false,
  /** 球场数据是否已经从库里读完；没读完就别判「这球场没标注」 */
  dataLoaded: false,
}

/** 所有区域面摊成环：没有取景框时用它估算「球场在哪」 */
function collectAreaRings(areas: AreaShape[]): [number, number][][] {
  const out: [number, number][][] = []
  for (const a of areas) {
    if (a.kind === 'circle' && a.center && a.radius) {
      out.push(circleRing(a.center, a.radius))
    } else if (a.kind === 'band' && a.path && a.path.length >= 2) {
      const ring = bandPolygon(a.path, a.width ?? 3)
      if (ring.length >= 3) out.push(ring)
    } else if (a.path && a.path.length >= 3) {
      out.push(a.path)
    }
  }
  return out
}

/** 一组环的包围盒中心 */
function bboxCenter(rings: [number, number][][]): [number, number] {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const r of rings) {
    for (const [x, y] of r) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2]
}

/** 环的包围盒（度） */
function ringBBox(ring: [number, number][]): [number, number, number, number] {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const [x, y] of ring) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return [minX, minY, maxX, maxY]
}

/**
 * 把「离群块」剔掉再算球场范围。
 *
 * 老球场里混着别的城市的试验面（实测有一批 id 以 nearby_ 开头的面在杭州），
 * 直接用全体包围盒会把视野拉到整个东亚——用户看到的就是「地图缩到看不见球场」。
 * 这里按块重心的中位数锚点、1500 m 半径内取主体，主体为空才退回全体。
 */
function robustCourseRings(rings: [number, number][][]): [number, number][][] {
  if (rings.length <= 2) return rings
  const cx: number[] = []
  const cy: number[] = []
  for (const r of rings) {
    const [a, b, c, d] = ringBBox(r)
    cx.push((a + c) / 2)
    cy.push((b + d) / 2)
  }
  const med = (arr: number[]) => {
    const s = [...arr].sort((p, q) => p - q)
    return s[Math.floor(s.length / 2)]
  }
  const mx = med(cx)
  const my = med(cy)
  const kx = 111320 * Math.cos((my * Math.PI) / 180)
  const within = rings.filter((_, i) => {
    const dx = (cx[i] - mx) * kx
    const dy = (cy[i] - my) * 111320
    return Math.hypot(dx, dy) < 1500
  })
  return within.length ? within : rings
}

/**
 * 把浏览器的定位错误码翻译成人能看懂的原因，便于排查「点了没反应」。
 * 放在模块作用域：放在组件里会让依赖它的 useCallback 每次渲染都换依赖。
 */
function describeGeoError(err: GeolocationPositionError): string {
  switch (err.code) {
    case err.PERMISSION_DENIED:
      return '定位权限被拒绝：请在浏览器地址栏/站点设置里允许定位后重试'
    case err.POSITION_UNAVAILABLE:
      return '无法获取位置：设备无 GPS 信号或网络定位不可用'
    case err.TIMEOUT:
      return '定位超时：请到户外开阔处重试'
    default:
      return err.message || '定位失败'
  }
}

const PREFS_KEY = 'golf.layerPrefs.v1'

function defaultPrefs(holeCount: number): LayerPrefs {
  const holes: Record<string, boolean> = {}
  for (let i = 1; i <= holeCount; i++) holes[String(i)] = true
  return {
    facilityTypes: {},
    holes,
    areaTypes: {},
    showDistanceLines: true,
    basemap: 'amap-vector',
    // 两个通行语义总开关默认都开：打开先看到全部标注，再按需只留禁入或只留可通行
    showForbidden: true,
    showDrivable: true,
    // 「圈禁区、剩下的是可行区」这条路线默认打开：打开就能看到可行区随禁区一起收缩
    showAutoDrivable: true,
    // 取景框（球场边界）默认显示：它只是标定范围的参考虚线框，不是要素
    showBounds: true,
    // 逐层检查默认关闭（全部层同时显示）
    inspectLevel: 'all',
  }
}

export default function GolfApp() {
  const fallback = useMemo(() => createDefaultGolfData(), [])
  const { data, loading, save } = useSharedGolfData(fallback)

  // ── 视图状态 ───────────────────────────────────────────
  const [manageMode, setManageMode] = useState(false)
  const [pwdOpen, setPwdOpen] = useState(false)
  const [pwdInput, setPwdInput] = useState('')
  const [pwdError, setPwdError] = useState('')

  const [viewMode, setViewMode] = useState<ViewMode>('all')
  const [activeHole, setActiveHole] = useState<number | null>(null)
  const [unit, setUnit] = useState<DistanceUnit>('yard')

  const [layerPrefs, setLayerPrefs] = useState<LayerPrefs>(() => {
    try {
      const raw = localStorage.getItem(PREFS_KEY)
      if (raw) return { ...defaultPrefs(18), ...(JSON.parse(raw) as LayerPrefs) }
    } catch {
      // 忽略损坏的本地偏好
    }
    return defaultPrefs(18)
  })

  const [drawMode, setDrawMode] = useState<DrawMode>('none')
  const [newFacilityType, setNewFacilityType] = useState<FacilityPoint['type']>('tee')
  const [newFacilitySubtype, setNewFacilitySubtype] = useState<string>('white')
  /**
   * 绘制类型：普通区域类型 + 伪类型 `bounds`（取景框）。
   * 取景框不是要素——它落在 `data.bounds`（course 级容器）上，不进 areas 列表。
   */
  const [newAreaType, setNewAreaType] = useState<AreaShape['type'] | 'bounds'>('water')
  /** 等宽带（中心线）绘制时的带宽，米；默认 3 米贴合真实球车道宽度 */
  const [newBandWidth, setNewBandWidth] = useState<number>(3)
  const [tempPoints, setTempPoints] = useState<[number, number][]>([])

  const [selected, setSelected] = useState<SelectedRef | null>(null)
  const [flyTo, setFlyTo] = useState<{ lng: number; lat: number; zoom?: number; key: number } | null>(null)
  /** 缩放到取景框的请求：key 变一次，MapCanvas 就 fitBounds 一次 */
  const [fitBoundsReq, setFitBoundsReq] = useState<{ paths: [number, number][][]; key: number } | null>(
    null,
  )

  const [query, setQuery] = useState('')
  const [mobileOpen, setMobileOpen] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false)
  const [online, setOnline] = useState(() => navigator.onLine)

  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importMode, setImportMode] = useState<ImportMode>('merge')
  const [importError, setImportError] = useState<string | null>(null)
  const [importInfo, setImportInfo] = useState<string | null>(null)

  const [precacheHint, setPrecacheHint] = useState<string | null>(null)

  // 球场库（当前球场 + 已保存球场）
  const [coursesOpen, setCoursesOpen] = useState(false)
  const [viewCenter, setViewCenter] = useState<[number, number]>(data.center)

  // GPS / 导航
  const [userLocation, setUserLocation] = useState<{ lng: number; lat: number; accuracy: number } | null>(null)
  const [gpsActive, setGpsActive] = useState(false)
  const [gpsPending, setGpsPending] = useState(false)
  /** 定位已等待秒数（看门狗每秒刷新，避免「一直转但不知道有没有在工作」） */
  const [gpsElapsed, setGpsElapsed] = useState(0)
  /** 浏览器定位权限状态：prompt=等待用户授权 / denied=已被拒 / granted=已允许 */
  const [gpsPermission, setGpsPermission] = useState<PermissionState | null>(null)
  const [gpsError, setGpsError] = useState<string | null>(null)
  const [navTarget, setNavTarget] = useState<{ lng: number; lat: number; label: string } | null>(null)
  const watchIdRef = useRef<number | null>(null)
  const gpsWatchdogRef = useRef<number | null>(null)
  const gpsStartedAtRef = useRef<number>(0)
  const mapRef = useRef<L.Map | null>(null)

  const provider = getBasemap(layerPrefs.basemap)

  // ── 副作用 ─────────────────────────────────────────────
  useEffect(() => {
    // 图层偏好存 localStorage：这是"个人视图偏好"，不随同步走，避免多端互相覆盖
    localStorage.setItem(PREFS_KEY, JSON.stringify(layerPrefs))
  }, [layerPrefs])

  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])

  // 退出管理模式时，清理所有进行中的绘制
  useEffect(() => {
    if (!manageMode) {
      setDrawMode('none')
      setTempPoints([])
    }
  }, [manageMode])

  // 卸载时停止 GPS
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current)
    }
  }, [])

  // 打开应用自动尝试定位到「我的位置」：桌面/安卓直接生效；
  // iOS 因系统限制（定位必须由用户手势触发）会自动被忽略，此时页面会在超时后给出「请点击定位按钮」的提示，
  // 用户点一下右上角定位图标即可（手势触发后 iOS 才会弹授权框）。
  // 注意：这段必须放在 locateAndCenter 声明之后 —— 在声明前引用会被
  // react-hooks（React Compiler）判成「变量在声明前被访问」。
  const autoLocatedRef = useRef(false)
  /**
   * 挂载时快照一份「当前球场数据」，供自动定位判断要不要飞视野时使用。
   * 用 ref 而不是直接读 data：data 首帧是 fallback，随后异步读库替换，
   * 早先正是在 effect 里读到了 fallback，才出现"开页被拖到默认中心 / 我的位置"。
   */
  const bootDataRef = useRef(data)
  bootDataRef.current = data
  /** 数据是否已经从库里读完（自动定位要等它，别拿空球场当「这球场没标注」） */
  useEffect(() => {
    viewFlags.dataLoaded = !loading
  }, [loading])

  /** 可见洞：单洞视图只看当前洞（同时仍尊重图层面板里该洞的勾选） */
  const visibleHoles = useMemo(() => {
    if (viewMode === 'hole' && activeHole !== null) {
      return { [String(activeHole)]: layerPrefs.holes[String(activeHole)] !== false }
    }
    return layerPrefs.holes
  }, [viewMode, activeHole, layerPrefs.holes])

  const visibleFacilityTypes = useMemo(() => layerPrefs.facilityTypes, [layerPrefs.facilityTypes])
  const visibleAreaTypes = useMemo(() => layerPrefs.areaTypes, [layerPrefs.areaTypes])

  // ── 数据变更 ───────────────────────────────────────────
  const commit = useCallback((next: GolfData) => { void save(next) }, [save])

  /**
   * 旧数据迁移：缺 courseId / courseLibrary 的补一次，**以及 areas 里还留着旧 type='site'
   * 边界面的**（那是取景框迁移的唯一入口，只补字段的话线上老数据永远迁不过来）。
   * 迁移完再跑就是空转，所以只跑一次。
   */
  const normalizedRef = useRef(false)
  useEffect(() => {
    if (loading || normalizedRef.current) return
    normalizedRef.current = true
    if (needsNormalize(data)) commit(normalizeCourses(data))
  }, [loading, data, commit])

  const patchFacility = useCallback(
    (id: string, patch: Partial<FacilityPoint>) => {
      commit({ ...data, facilities: data.facilities.map((f) => (f.id === id ? { ...f, ...patch } : f)) })
    },
    [data, commit],
  )
  const patchArea = useCallback(
    (id: string, patch: Partial<AreaShape>) => {
      commit({ ...data, areas: data.areas.map((a) => (a.id === id ? { ...a, ...patch } : a)) })
    },
    [data, commit],
  )
  const patchLine = useCallback(
    (id: string, patch: Partial<DistanceLine>) => {
      commit({ ...data, lines: data.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) })
    },
    [data, commit],
  )

  /**
   * 单个设施 / 区域 / 码数线的显示 / 隐藏。
   * 只切 hidden 标记：几何、通行语义、导出全都不动，所以「藏一下」是安全操作；
   * 三类走同一个入口，避免哪一类忘了支持。
   */
  const toggleHidden = useCallback(
    (kind: 'facility' | 'area' | 'line', id: string) => {
      if (kind === 'facility') {
        const f = data.facilities.find((x) => x.id === id)
        if (f) patchFacility(id, { hidden: !isHidden(f) })
        return
      }
      if (kind === 'area') {
        const a = data.areas.find((x) => x.id === id)
        if (a) patchArea(id, { hidden: !isHidden(a) })
        return
      }
      const l = data.lines.find((x) => x.id === id)
      if (l) patchLine(id, { hidden: !isHidden(l) })
    },
    [data.facilities, data.areas, data.lines, patchFacility, patchArea, patchLine],
  )

  /** 单个区域显示 / 隐藏：只切 hidden 标记，几何与导航数据都不动 */
  const toggleAreaHidden = useCallback(
    (id: string) => toggleHidden('area', id),
    [toggleHidden],
  )

  /** 一次性恢复所有隐藏区域（点眼睛逐个开太麻烦） */
  const showAllAreas = useCallback(() => {
    if (!data.areas.some((a) => a.hidden)) return
    commit({ ...data, areas: data.areas.map((a) => (a.hidden ? { ...a, hidden: false } : a)) })
  }, [data, commit])

  /** 一次性恢复所有被单独隐藏的目标（设施 / 区域 / 码数线一起） */
  const showAllHidden = useCallback(() => {
    if (hiddenCounts(data).total === 0) return
    commit({
      ...data,
      facilities: restoreAll(data.facilities),
      areas: restoreAll(data.areas),
      lines: restoreAll(data.lines),
    })
  }, [data, commit])

  // ── 地图点击：按当前绘制模式解释 ─────────────────────────
  const handleMapClick = useCallback(
    (lng: number, lat: number) => {
      if (drawMode === 'marker' && manageMode) {
        const f: FacilityPoint = {
          id: uid('f'),
          hole: activeHole ?? undefined,
          type: newFacilityType,
          subtype:
            newFacilityType === 'tee'
              ? newFacilitySubtype
              : newFacilityType === 'bunker'
                ? 'fairway'
                : undefined,
          name: '',
          lng,
          lat,
        }
        commit({ ...data, facilities: [...data.facilities, f] })
        setSelected({ kind: 'facility', id: f.id })
        return
      }

      if (drawMode === 'polygon' && manageMode) {
        setTempPoints((pts) => [...pts, [lng, lat]])
        return
      }

      if (drawMode === 'band' && manageMode) {
        setTempPoints((pts) => [...pts, [lng, lat]])
        return
      }

      if (drawMode === 'circle' && manageMode) {
        // 取景框只支持多边形：圆形没有「顺着场地边界」的语义，直接忽略
        if (newAreaType === 'bounds') return
        // 点一下即为圆心，默认半径 50 米，之后可拖边缘手柄调整
        const a: AreaShape = {
          id: uid('a'),
          hole: activeHole ?? undefined,
          type: newAreaType,
          kind: 'circle',
          center: [lng, lat],
          radius: 50,
          name: '',
        }
        commit({ ...data, areas: [...data.areas, a] })
        setSelected({ kind: 'area', id: a.id })
        return
      }

      if (drawMode === 'measure') {
        // 临时测量：两点一段，再点重新开始（不入库）
        setTempPoints((pts) => (pts.length < 2 ? [...pts, [lng, lat]] : [[lng, lat]]))
        return
      }

      setSelected(null)
    },
    [drawMode, manageMode, activeHole, newFacilityType, newFacilitySubtype, newAreaType, data, commit],
  )

  /** 结束多边形绘制 */
  const finishPolygon = useCallback(() => {
    if (tempPoints.length < 3) {
      setTempPoints([])
      return
    }
    // 取景框：写进 course 级 bounds（追加一个环），不生成 area
    if (newAreaType === 'bounds') {
      const paths = [...(data.bounds?.paths ?? []), tempPoints]
      commit({ ...data, bounds: { ...(data.bounds ?? {}), paths, name: data.bounds?.name ?? '球场取景框' } })
      setTempPoints([])
      setSelected(null)
      return
    }
    const a: AreaShape = {
      id: uid('a'),
      hole: activeHole ?? undefined,
      type: newAreaType,
      kind: 'polygon',
      path: tempPoints,
      name: '',
    }
    commit({ ...data, areas: [...data.areas, a] })
    setTempPoints([])
    setSelected({ kind: 'area', id: a.id })
  }, [tempPoints, activeHole, newAreaType, data, commit])

  /** 结束等宽带（中心线）绘制：中心线 + 宽度 → 面 */
  const finishBand = useCallback(() => {
    if (tempPoints.length < 2) {
      setTempPoints([])
      return
    }
    // 取景框是闭合面，等宽带（开口折线）没有意义，忽略
    if (newAreaType === 'bounds') {
      setTempPoints([])
      return
    }
    const a: AreaShape = {
      id: uid('a'),
      hole: activeHole ?? undefined,
      type: newAreaType,
      kind: 'band',
      path: tempPoints,
      width: newBandWidth > 0 ? newBandWidth : 3,
      name: '',
    }
    commit({ ...data, areas: [...data.areas, a] })
    setTempPoints([])
    setSelected({ kind: 'area', id: a.id })
  }, [tempPoints, activeHole, newAreaType, newBandWidth, data, commit])

  /** 把当前测量线保存为码数线 */
  const saveMeasureAsLine = useCallback(() => {
    if (tempPoints.length < 2) return
    const meters = distanceMeters(tempPoints[0], tempPoints[1])
    const line: DistanceLine = {
      id: uid('l'),
      hole: activeHole ?? undefined,
      label: formatDistance(meters, unit),
      from: tempPoints[0],
      to: tempPoints[1],
    }
    commit({ ...data, lines: [...data.lines, line] })
    setTempPoints([])
  }, [tempPoints, activeHole, unit, data, commit])

  // ── 要素移动 / 顶点调整 ─────────────────────────────────
  const handleMoveFacility = useCallback(
    (id: string, lng: number, lat: number) => patchFacility(id, { lng, lat }),
    [patchFacility],
  )
  const handleMoveArea = useCallback(
    (id: string, lng: number, lat: number) => patchArea(id, { center: [lng, lat] }),
    [patchArea],
  )
  const handleMoveVertex = useCallback(
    (areaId: string, index: number, lng: number, lat: number) => {
      const area = data.areas.find((a) => a.id === areaId)
      if (!area?.path) return
      const path = area.path.map((p, i) => (i === index ? ([lng, lat] as [number, number]) : p))
      patchArea(areaId, { path })
    },
    [data.areas, patchArea],
  )
  const handleResizeCircle = useCallback(
    (areaId: string, radius: number) => patchArea(areaId, { radius }),
    [patchArea],
  )

  const handleDeleteSelected = useCallback(() => {
    if (!selected) return
    if (selected.kind === 'facility') {
      commit({ ...data, facilities: data.facilities.filter((f) => f.id !== selected.id) })
    } else if (selected.kind === 'area') {
      commit({ ...data, areas: data.areas.filter((a) => a.id !== selected.id) })
    } else {
      commit({ ...data, lines: data.lines.filter((l) => l.id !== selected.id) })
    }
    setSelected(null)
  }, [selected, data, commit])

  // ── 管理模式门禁 ───────────────────────────────────────
  const requestManage = useCallback(() => {
    if (manageMode) {
      setManageMode(false)
      return
    }
    setPwdInput('')
    setPwdError('')
    setPwdOpen(true)
  }, [manageMode])

  const submitPassword = useCallback(() => {
    if (pwdInput === MANAGE_PASSWORD) {
      setManageMode(true)
      setPwdOpen(false)
      setPwdInput('')
    } else {
      setPwdError('口令不正确')
    }
  }, [pwdInput])

  // ── 导入导出 ───────────────────────────────────────────
  const handleExport = useCallback(
    (format: 'json' | 'geojson') => {
      const payload = format === 'json' ? data : toGeoJSON(data)
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `golf-course.${format === 'json' ? 'json' : 'geojson'}`
      a.click()
      URL.revokeObjectURL(url)
    },
    [data],
  )

  const runImport = useCallback(
    (text: string, mode: ImportMode) => {
      setImportError(null)
      setImportInfo(null)
      try {
        const parsed = parseImportText(text)
        const next = applyImport(data, parsed.payload, mode)
        commit(next)
        setImportInfo(
          `导入成功（${parsed.format === 'golf' ? '应用 JSON' : 'GeoJSON'}）：设施 ${parsed.counts.facilities}、区域 ${parsed.counts.areas}、码数线 ${parsed.counts.lines}`,
        )
        setImportText('')
      } catch (e) {
        setImportError(e instanceof Error ? e.message : '导入失败')
      }
    },
    [data, commit],
  )

  // ── 瓦片预缓存 ─────────────────────────────────────────
  const handlePrecache = useCallback(async () => {
    const map = mapRef.current
    if (!map) {
      setPrecacheHint('地图尚未就绪')
      return
    }
    const b = map.getBounds()
    setPrecacheHint('准备缓存…')
    try {
      const n = await precacheTiles(
        provider,
        { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() },
        map.getZoom(),
        (done, total) => setPrecacheHint(`缓存中 ${done}/${total}`),
      )
      setPrecacheHint(`已缓存 ${n} 张瓦片，可离线查看`)
    } catch {
      setPrecacheHint('缓存失败（可能离线或跨域受限）')
    }
    setTimeout(() => setPrecacheHint(null), 4000)
  }, [provider])

  /** 定位总超时（秒）：超过仍未拿到坐标就明确报错，不再无限转圈 */
  const GPS_TIMEOUT_S = 30

  const stopGpsWatchdog = useCallback(() => {
    if (gpsWatchdogRef.current !== null) {
      window.clearInterval(gpsWatchdogRef.current)
      gpsWatchdogRef.current = null
    }
  }, [])

  /**
   * 看门狗：每秒刷新已等待秒数；到点仍未拿到坐标就判定失败。
   * 没有它的话，watchPosition 在「等待用户点授权」或「信号不可用」时既不回调成功也不回调失败，
   * 界面就会一直显示「定位中…」，用户无法判断是卡住还是在正常工作。
   */
  const startGpsWatchdog = useCallback(() => {
    stopGpsWatchdog()
    gpsStartedAtRef.current = Date.now()
    setGpsElapsed(0)
    gpsWatchdogRef.current = window.setInterval(() => {
      const sec = Math.floor((Date.now() - gpsStartedAtRef.current) / 1000)
      setGpsElapsed(sec)
      if (sec >= GPS_TIMEOUT_S) {
        stopGpsWatchdog()
        setGpsPending(false)
        setGpsError(
          `定位超时：${GPS_TIMEOUT_S} 秒内未拿到坐标。常见原因：未允许定位授权、室内/地下无 GPS 信号、或非 HTTPS 访问。若页面未弹出授权框（iOS 需先点一下定位按钮才会请求授权），请点击右上角定位图标重试。`,
        )
      }
    }, 1000)
  }, [stopGpsWatchdog])

  /** 写入一次定位结果（浏览器给的是 WGS-84，统一转 GCJ-02 后再进入业务数据） */
  const applyPosition = useCallback(
    (pos: GeolocationPosition) => {
      const [lng, lat] = wgs84ToGcj02(pos.coords.longitude, pos.coords.latitude)
      console.log('[golf] 定位成功', { lng, lat, accuracy: pos.coords.accuracy })
      setUserLocation({ lng, lat, accuracy: pos.coords.accuracy ?? 20 })
      setGpsPending(false)
      setGpsError(null)
      stopGpsWatchdog()
    },
    [stopGpsWatchdog],
  )

  /**
   * 启动 GPS 监听。关键约束：**任意时刻只保留「一个」地理定位请求**。
   * iOS Safari 的已知坑：同时挂着 getCurrentPosition + watchPosition（或连续多次 getCurrentPosition）
   * 会永久不回调，界面就卡在「定位中」。所以这里只用一个 watchPosition；
   * 高精度首定位失败（室内/弱信号的手机常见）时，先 clearWatch 旧请求、再起一个低精度请求，
   * 保证同一时刻只有一个请求在场，避免移动端卡死。
   */
  const startGps = useCallback(
    (opts: { highAccuracy: boolean; isFirstTry: boolean }) => {
      // 递归降级用一个内部函数实现：直接引用 startGps 自己会踩到
      // react-hooks（React Compiler）的「变量在声明前被访问」检查。
      const attempt = (current: { highAccuracy: boolean; isFirstTry: boolean }) => {
        if (watchIdRef.current !== null) {
          navigator.geolocation.clearWatch(watchIdRef.current)
          watchIdRef.current = null
        }
        const id = navigator.geolocation.watchPosition(
          applyPosition,
          (err) => {
            console.warn('[golf] watchPosition 错误:', err.code, err.message, { highAccuracy: current.highAccuracy })
            // 高精度首定位失败 → 清掉旧 watch，降一级（关闭高精度）再试一次，仍只保留一个请求
            if (current.highAccuracy && current.isFirstTry) {
              setGpsError(null)
              attempt({ highAccuracy: false, isFirstTry: false })
              return
            }
            setGpsPending(false)
            setGpsError(describeGeoError(err))
          },
          {
            enableHighAccuracy: current.highAccuracy,
            maximumAge: current.highAccuracy ? 0 : 60000,
            timeout: current.highAccuracy ? 20000 : 30000,
          },
        )
        watchIdRef.current = id
      }
      attempt(opts)
    },
    [applyPosition],
  )

  const handleLocate = useCallback(
    (opts?: { restart?: boolean }) => {
      const restart = opts?.restart === true
      if (gpsActive && !restart) {
        if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current)
        watchIdRef.current = null
        setGpsActive(false)
        setGpsPending(false)
        setGpsElapsed(0)
        setGpsPermission(null)
        setUserLocation(null)
        setNavTarget(null)
        stopGpsWatchdog()
        return
      }
      // restart：先清掉上一轮的监听与看门狗，再重新走一遍开启流程（用于超时后重试）
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current)
        watchIdRef.current = null
      }
      stopGpsWatchdog()
      if (!('geolocation' in navigator)) {
        setGpsError('当前浏览器不支持定位')
        return
      }
      // 浏览器只在安全上下文（HTTPS / localhost）下才允许定位，非 HTTPS 会被直接拒绝
      if (!window.isSecureContext) {
        setGpsError('当前页面非 HTTPS，浏览器已禁用定位（请用 https 访问本站）')
        return
      }

      setGpsError(null)
      setGpsPermission(null)
      setGpsPending(true)
      setGpsActive(true)
      startGpsWatchdog()

      // 先探测权限状态：prompt 表示浏览器正在等用户点授权，denied 表示之前被拒过。
      // 注意：iOS Safari 不支持对 geolocation 调 permissions.query（会 reject），这里 catch 掉即可。
      navigator.permissions?.query({ name: 'geolocation' as PermissionName })?.then((st) => {
        console.log('[golf] 定位权限状态:', st.state)
        setGpsPermission(st.state)
        if (st.state === 'denied') {
          stopGpsWatchdog()
          setGpsPending(false)
          setGpsError('定位权限已被拒绝：请在浏览器站点设置里把「位置信息」改为允许，然后重试')
        }
      }).catch(() => { /* 不支持 Permissions API 的浏览器忽略 */ })

      // 单一 watchPosition：高精度首定位，失败由 startGps 内部降级，绝不并发多个请求
      startGps({ highAccuracy: true, isFirstTry: true })
    },
    [gpsActive, startGps, startGpsWatchdog, stopGpsWatchdog],
  )

  /** GPS 到导航目标的实时距离 */
  const navDistance = useMemo(() => {
    if (!userLocation || !navTarget) return null
    return distanceMeters([userLocation.lng, userLocation.lat], [navTarget.lng, navTarget.lat])
  }, [userLocation, navTarget])

  // ── 搜索 ───────────────────────────────────────────────
  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const out: { kind: SelectedRef['kind']; id: string; label: string; lng: number; lat: number }[] = []
    for (const f of data.facilities) {
      const label = facilityTitle(f)
      const haystack = `${label} ${FACILITY_TYPES[f.type]?.label ?? ''} ${f.hole ?? ''} ${f.note ?? ''}`.toLowerCase()
      if (haystack.includes(q)) out.push({ kind: 'facility', id: f.id, label, lng: f.lng, lat: f.lat })
    }
    for (const a of data.areas) {
      const label = a.name || AREA_TYPES[a.type].label
      const haystack = `${label} ${AREA_TYPES[a.type].label} ${a.hole ?? ''}`.toLowerCase()
      if (haystack.includes(q)) {
        const p = a.kind === 'circle' ? a.center : a.path?.[0]
        if (p) out.push({ kind: 'area', id: a.id, label, lng: p[0], lat: p[1] })
      }
    }
    return out.slice(0, 30)
  }, [query, data.facilities, data.areas])

  const flyToTarget = useCallback((lng: number, lat: number, zoom?: number) => {
    setFlyTo({ lng, lat, zoom, key: Date.now() })
  }, [])

  // ── 球场库：选择 / 新建 / 重命名 / 删除 ──────────────────
  /** 当前视野中心（新建球场、记住打开位置用）；地图还没就绪时退回已存中心 */
  const currentViewCenter = useCallback((): [number, number] => {
    const c = mapRef.current?.getCenter()
    return c ? [c.lng, c.lat] : data.center
  }, [data.center])

  const openCourses = useCallback(() => {
    setViewCenter(currentViewCenter())
    setCoursesOpen(true)
  }, [currentViewCenter])

  /**
   * 把视野对准某个球场（打开 / 切换球场时用）。
   * 只认几何不认 center：center 只是「上次从哪看」的记录，可能是脏值；
   * 几何里也剔掉离群块（老球场混着别的城市的试验面），最后由跨度兜底。
   * 返回球场几何的包围盒中心，供调用方顺手修正脏的 center。
   */
  const focusCourse = useCallback(
    (d: GolfData): [number, number] | null => {
      const paths = (d.bounds?.paths ?? []).filter(
        (r) => Array.isArray(r) && r.length >= 3,
      ) as [number, number][][]
      const geo = paths.length ? paths : robustCourseRings(collectAreaRings(d.areas))
      if (!geo.length || !mapRef.current) {
        flyToTarget(d.center[0], d.center[1], d.zoom)
        return null
      }
      const box = bboxCenter(geo)
      const [minX, minY, maxX, maxY] = ringBBox(geo.flat())
      const kx = 111320 * Math.cos((box[1] * Math.PI) / 180)
      const spanKm = Math.max((maxX - minX) * kx, (maxY - minY) * 111320) / 1000
      // 跨度超过 20 km 说明几何里还混着别的城市，铺满只会缩到什么都看不见，退回中心
      if (spanKm > 20) flyToTarget(box[0], box[1], Math.max(15, Math.min(d.zoom, 17)))
      else setFitBoundsReq({ paths: geo, key: Date.now() })
      return box
    },
    [flyToTarget],
  )

  /**
   * 切换球场：当前球场自动进库，目标出库成为当前，视野回到球场本身。
   *
   * 「选择球场」的意图是「我要看这个球场」，所以：
   *   1. 按球场几何定位（focusCourse），不是按用户位置、也不是按可能被写脏的 center；
   *   2. 顺手清掉「等 GPS 回调就居中到用户」的待办标记 ——
   *      否则用户在别处点过定位，几百毫秒后回调一到，视野会被拽到他脚下，
   *      看起来就是「选了球场却被定位到我自己」；
   *   3. 即使选中的就是当前球场（next === data），也要回球场，不能直接 return 什么都不做。
   */
  const handleSwitchCourse = useCallback(
    (id: string) => {
      const next = switchToCourse(data, id)
      viewFlags.pendingCenterOnUser = false
      setSelected(null)
      setTempPoints([])
      setDrawMode('none')
      setActiveHole(null)
      setViewMode('all')
      if (next !== data) commit(next)
      focusCourse(next)
      setCoursesOpen(false)
    },
    [data, commit, focusCourse],
  )

  /** 新建球场：以当前视野中心为球场中心，18 洞空壳；原球场自动进库 */
  const handleCreateCourse = useCallback(
    (name: string) => {
      const center = currentViewCenter()
      const zoom = mapRef.current?.getZoom() ?? data.zoom
      const next = startNewCourse(data, name, center, Math.max(15, Math.min(zoom, 19)))
      viewFlags.pendingCenterOnUser = false
      commit(next)
      setSelected(null)
      setTempPoints([])
      setDrawMode('none')
      setActiveHole(null)
      setViewMode('all')
      flyToTarget(center[0], center[1], next.zoom)
      setCoursesOpen(false)
    },
    [data, commit, currentViewCenter, flyToTarget],
  )

  const handleRenameCourse = useCallback(
    (name: string) => {
      const n = name.trim()
      if (!n || n === data.courseName) return
      commit({ ...data, courseName: n })
    },
    [data, commit],
  )

  const handleDeleteCourse = useCallback(
    (id: string) => {
      commit(removeCourseFromLibrary(data, id))
    },
    [data, commit],
  )

  /** 把当前球场记住的打开位置改成现在的视野 */
  const handleUseViewCenter = useCallback(() => {
    const center = currentViewCenter()
    const zoom = mapRef.current?.getZoom() ?? data.zoom
    commit({ ...data, center, zoom })
    setViewCenter(center)
  }, [commit, data, currentViewCenter])


  /**
   * 打开 / 切换到某个球场时，视野落在「球场本身」。
   *
   * 只认几何，不认 data.center：center 是「上次从哪看这个球场」的记录，
   * 会被「记为打开位置」改写，也可能是历史遗留的脏值（这次就出现过存成用户所在地的情况，
   * 于是每次打开都飞到那儿，看起来像「定位到了我的位置」）。
   * 顺带自愈：存着的中心离几何超过 1 km 就改回包围盒中心。
   */
  const focusedCourseRef = useRef<string | null>(null)
  useEffect(() => {
    if (loading) return
    const cid = data.courseId ?? ''
    if (focusedCourseRef.current === cid) return
    focusedCourseRef.current = cid
    const box = focusCourse(data)
    if (box && distanceMeters(data.center, box) > 1000) {
      commit({ ...data, center: box })
    }
    // focusedCourseRef 挡住 data 变化引起的重复定位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, data.courseId, data.bounds, data.areas])

  // ── 定位到「我的位置」 ────────────────────────────────
  // GPS 首次回调是异步的，所以先置一个待居中标记，等拿到坐标再飞行过去。
  // 标记放在模块级 viewFlags 上：它描述的是「这一个球场视图的待办」，
  // 不是随组件重渲染变化的渲染状态，也不是 useRef（lint 不允许在回调里改 .current）。

  const locateAndCenter = useCallback(() => {
    if (userLocation) {
      flyToTarget(userLocation.lng, userLocation.lat, 17)
      return
    }
    viewFlags.pendingCenterOnUser = true
    if (!gpsActive) handleLocate()
  }, [userLocation, gpsActive, handleLocate, flyToTarget])

  useEffect(() => {
    if (autoLocatedRef.current) return
    autoLocatedRef.current = true
    if (!('geolocation' in navigator) || !window.isSecureContext) return
    // 球场已经有标注时，开页只静默启动 GPS（地图上打蓝点、供导航用），不把视野拽到"我的位置"。
    // 之前无条件居中，人在外地打开页面就会被拖离球场，看起来像"数据丢了/回到默认中心"。
    //
    // 判定必须等数据读完：库里读数据是异步的，早先固定等 400 ms 就判，
    // 遇到慢一点的情况会读到「还没有标注」的空球场，于是把视野飞到用户脚下——
    // 表现就是「明明有球场，打开却定位到我自己」。改成数据读完再判，最多等 5 秒。
    let tries = 0
    let timer = 0
    const tick = () => {
      if (gpsActive) return
      const notLoadedYet = !viewFlags.dataLoaded && tries < 16
      if (notLoadedYet) {
        tries += 1
        timer = window.setTimeout(tick, 300)
        return
      }
      const d = bootDataRef.current
      const hasCourseData = (d.facilities?.length ?? 0) + (d.areas?.length ?? 0) + (d.bounds?.paths?.length ?? 0) > 0
      if (hasCourseData) handleLocate()
      else locateAndCenter()
    }
    timer = window.setTimeout(tick, 400)
    return () => window.clearTimeout(timer)
    // 仅挂载时执行一次；locateAndCenter/gpsActive 用初始值即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!userLocation) return
    // 只有「明确要居中」的路径才飞视野：用户点定位按钮 / 空球场开页自动居中。
    // 后台静默启动的 GPS（球场已有标注时）只打蓝点，不拽视野——否则人不在球场时一开页就被拖走。
    if (viewFlags.pendingCenterOnUser) {
      viewFlags.pendingCenterOnUser = false
      flyToTarget(userLocation.lng, userLocation.lat, 17)
    }
  }, [userLocation, flyToTarget])

  const selectedFacility = selected?.kind === 'facility' ? data.facilities.find((f) => f.id === selected.id) : undefined
  const selectedArea = selected?.kind === 'area' ? data.areas.find((a) => a.id === selected.id) : undefined
  const selectedLine = selected?.kind === 'line' ? data.lines.find((l) => l.id === selected.id) : undefined

  /**
   * 自动可行区（场地边界 − 禁入区）。
   * 每次区域几何变化都重算一次：圈完一块禁区，可行区立刻跟着收缩，
   * 不用等保存、也不用切页面。侧栏与地图读的是同一份结果，口径不会分叉。
   */
  const autoDrivable = useMemo(
    // 不传 includeHidden = 禁区照旧是禁区：「单独隐藏」只影响渲染。
    // 否则藏掉一块树林，可行区会立刻长出来，把车放进树林。
    () => computeAutoDrivable(data.areas, { bounds: data.bounds }),
    [data.areas, data.bounds],
  )

  /** 把整场装进视野：只读取景框，与任何类别开关无关 */
  const fitToCourseBounds = useCallback(() => {
    const paths = (data.bounds?.paths ?? []).filter((r) => Array.isArray(r) && r.length >= 3)
    if (!paths.length) return
    setFitBoundsReq({ paths: paths as [number, number][][], key: Date.now() })
  }, [data.bounds])

  /**
   * 只看球场范围：缩放到取景框，同时把区域面 / 设施点 / 码数线 / 自动可行区全关掉。
   * 用 0（L0）视角，别让「逐层检查」的淡化效果把取景框之外的参考层留在底下。
   * 这是纯视图操作：不改任何几何，恢复靠 ② 重新勾。
   */
  const soleCourseBounds = useCallback(() => {
    fitToCourseBounds()
    setLayerPrefs((p) => ({
      ...p,
      inspectLevel: 0,
      showBounds: true,
      showAutoDrivable: false,
      showDistanceLines: false,
      showForbidden: false,
      showDrivable: false,
      areaTypes: Object.fromEntries(AREA_TYPE_KEYS.map((k) => [k, false])),
      facilityTypes: Object.fromEntries(FACILITY_TYPE_KEYS.map((k) => [k, false])),
    }))
  }, [fitToCourseBounds])

  const sidebarProps = {
    data,
    online,
    unit,
    onUnitChange: setUnit,
    viewMode,
    onViewModeChange: (m: ViewMode) => {
      setViewMode(m)
      if (m === 'all') setActiveHole(null)
    },
    activeHole,
    onActiveHoleChange: setActiveHole,
    layerPrefs,
    onLayerChange: (patch: Partial<LayerPrefs>) => setLayerPrefs((p) => ({ ...p, ...patch })),
    autoDrivable,
    manageMode,
    onToggleManage: requestManage,
    selected,
    onSelect: (sel: SelectedRef) => {
      setSelected(sel)
      const f = data.facilities.find((x) => x.id === sel.id)
      if (f) {
        flyToTarget(f.lng, f.lat)
      } else {
        // 区域此前完全没有定位反馈：飞到圆心 / 多边形重心，与设施选中体验对齐。
        const a = data.areas.find((x) => x.id === sel.id)
        if (a?.kind === 'circle' && a.center) {
          flyToTarget(a.center[0], a.center[1])
        } else if ((a?.kind === 'polygon' || a?.kind === 'band') && a.path && a.path.length > 0) {
          const lng = a.path.reduce((sum, p) => sum + p[0], 0) / a.path.length
          const lat = a.path.reduce((sum, p) => sum + p[1], 0) / a.path.length
          flyToTarget(lng, lat)
        }
      }
      setMobileOpen(false)
    },
    onToggleAreaHidden: toggleAreaHidden,
    onToggleFacilityHidden: (id: string) => toggleHidden('facility', id),
    onToggleLineHidden: (id: string) => toggleHidden('line', id),
    onShowAllAreas: showAllAreas,
    onShowAllHidden: showAllHidden,
    onFitCourse: fitToCourseBounds,
    onSoloCourse: soleCourseBounds,
    onImport: () => setImportOpen(true),
    onExport: () => handleExport('json'),
    onPrecache: handlePrecache,
    precacheHint,
    onLocate: handleLocate,
    onOpenCourses: openCourses,
    gpsActive,
    navigateTargetName: navTarget?.label ?? null,
    onStopNavigate: () => setNavTarget(null),
  }

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-white/50 text-sm">
        正在加载球场数据…
      </div>
    )
  }

  return (
    <div className="h-full min-h-0 flex">
      {/* 桌面侧边栏 */}
      <aside className="hidden md:block w-[340px] shrink-0 border-r border-white/10 bg-slate-900/50">
        <Sidebar {...sidebarProps} />
      </aside>

      {/* 移动端抽屉 */}
      {mobileOpen && (
        <div className="md:hidden absolute inset-0 z-[1200] flex">
          <div className="w-[86%] max-w-[340px] h-full bg-slate-900 border-r border-white/10">
            <Sidebar {...sidebarProps} onClose={() => setMobileOpen(false)} />
          </div>
          <div className="flex-1 bg-black/50" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      {/* 地图区 */}
      <div className="flex-1 relative min-w-0">
        {/* 球场入口 + 数据同步组入口（右上角；球场放前面，是"去哪看"的第一入口） */}
        <div className="absolute top-3 right-3 z-[650] flex items-center gap-1.5">
          <button
            onClick={openCourses}
            className="flex items-center gap-1 max-w-[180px] px-2.5 py-1.5 rounded-lg bg-slate-900/90 border border-white/15 text-white/80 text-xs"
            title="选择 / 切换球场"
          >
            <Flag className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">{data.courseName || '未命名球场'}</span>
            <span className="text-white/40 shrink-0">切换</span>
          </button>
          <button
            onClick={() => setSyncOpen((v) => !v)}
            className="px-3 py-1.5 rounded-lg bg-slate-900/90 border border-white/15 text-white/70 text-xs"
            title="数据同步组设置"
          >
            同步组
          </button>
        </div>
        {/* 面板常驻挂载、只切显隐：连接由 config-ui 在挂载时发起，条件渲染会导致「不点开就永不连接」 */}
        <div
          className={`absolute top-14 right-3 z-[650] w-96 max-w-[calc(100%-1.5rem)] rounded-lg bg-slate-900/95 border border-white/15 text-white shadow-lg ${syncOpen ? '' : 'hidden'}`}
        >
          <GolfSyncPanel />
        </div>
        <MapCanvas
          data={data}
          basemapId={layerPrefs.basemap}
          visibleFacilityTypes={visibleFacilityTypes}
          visibleHoles={visibleHoles}
          visibleAreaTypes={visibleAreaTypes}
          showForbidden={layerPrefs.showForbidden !== false}
          showDrivable={layerPrefs.showDrivable !== false}
          showAutoDrivable={layerPrefs.showAutoDrivable !== false}
          showBounds={layerPrefs.showBounds !== false}
          inspectLevel={layerPrefs.inspectLevel ?? 'all'}
          showLines={layerPrefs.showDistanceLines}
          manageMode={manageMode}
          unit={unit}
          drawMode={drawMode}
          tempPoints={tempPoints}
          bandWidth={newBandWidth}
          selected={selected}
          userLocation={userLocation}
          flyTo={flyTo}
          fitBounds={fitBoundsReq}
          onMapClick={handleMapClick}
          onSelect={(kind, id) => setSelected({ kind, id })}
          onMoveFacility={handleMoveFacility}
          onMoveArea={handleMoveArea}
          onMoveVertex={handleMoveVertex}
          onResizeCircle={handleResizeCircle}
          onReady={(map) => {
            mapRef.current = map
          }}
        />

        {/* 顶部：菜单 + 搜索 */}
        <div className="absolute top-3 left-3 right-3 z-[600] flex gap-2 pointer-events-none">
          <button
            onClick={() => setMobileOpen(true)}
            className="md:hidden pointer-events-auto w-10 h-10 rounded-lg bg-slate-900/90 border border-white/15 text-white/70 flex items-center justify-center"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="pointer-events-auto relative flex-1 max-w-[320px]">
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900/90 border border-white/15">
              <Search className="w-4 h-4 text-white/40 shrink-0" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索洞号 / 设施 / 区域"
                className="flex-1 min-w-0 bg-transparent text-white text-xs outline-none placeholder:text-white/30"
              />
              {query && (
                <button onClick={() => setQuery('')} className="text-white/40 hover:text-white">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {searchResults.length > 0 && (
              <div className="absolute mt-1 w-full max-h-64 overflow-y-auto rounded-lg bg-slate-900/95 border border-white/15 py-1">
                {searchResults.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => {
                      setSelected({ kind: r.kind, id: r.id })
                      flyToTarget(r.lng, r.lat, 17)
                      setQuery('')
                    }}
                    className="w-full px-2.5 py-1.5 text-left text-xs text-white/75 hover:bg-white/10 truncate"
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/*
          缩放 / 定位按钮组
          Leaflet 自带 zoomControl 固定在左上、层级 1000，会盖住上方的菜单与搜索框，
          因此 MapCanvas 里已把它关掉，改在这里用普通按钮实现，层级统一 z-[600]。
          放在搜索框下方（top-16）避开所有浮层；按钮尺寸 44px 满足户外单手点触。
        */}
        <div className="absolute left-3 top-16 z-[600] flex flex-col gap-1.5">
          <button
            onClick={() => mapRef.current?.zoomIn()}
            title="放大"
            className="w-11 h-11 rounded-lg bg-slate-900/90 border border-white/15 text-white/75 flex items-center justify-center active:bg-slate-800"
          >
            <ZoomIn className="w-5 h-5" />
          </button>
          <button
            onClick={() => mapRef.current?.zoomOut()}
            title="缩小"
            className="w-11 h-11 rounded-lg bg-slate-900/90 border border-white/15 text-white/75 flex items-center justify-center active:bg-slate-800"
          >
            <ZoomOut className="w-5 h-5" />
          </button>
          <button
            onClick={() => {
              // 正在定位：忽略重复点击，否则会被当成「关闭 GPS」
              if (gpsPending) return
              // 已开启但没拿到坐标（超时/失败）：再点一次即重试
              if (gpsActive && !userLocation) {
                handleLocate({ restart: true })
                return
              }
              locateAndCenter()
            }}
            title={
              gpsActive && !userLocation
                ? '正在定位…'
                : gpsActive
                  ? '定位到我的位置'
                  : '开启 GPS 并定位到我的位置'
            }
            className={`w-11 h-11 rounded-lg border flex items-center justify-center ${
              gpsActive
                ? 'bg-blue-500/90 border-blue-300/60 text-white'
                : 'bg-slate-900/90 border-white/15 text-white/75 active:bg-slate-800'
            }`}
          >
            <Locate className="w-5 h-5" />
          </button>

          {/* GPS 状态：让「点了没反应」变成看得见的等待/精度，便于排查 */}
          {(gpsPending || (gpsActive && !userLocation)) && (
            <div className="whitespace-nowrap px-1.5 py-0.5 rounded bg-slate-900/90 border border-white/15 text-[10px] text-white/60 text-center">
              {gpsPermission === 'prompt' ? '请在授权框点允许' : '定位中…'} {gpsElapsed}s / {GPS_TIMEOUT_S}s
            </div>
          )}
          {gpsActive && userLocation && (
            <div className="whitespace-nowrap px-1.5 py-0.5 rounded bg-blue-500/25 border border-blue-300/40 text-[10px] text-blue-100 text-center">
              ±{Math.round(userLocation.accuracy)}m
            </div>
          )}
        </div>

        {/* 绘制工具栏（管理模式显示完整，浏览模式只给测距） */}
        <div className="absolute top-16 right-3 z-[600] flex flex-col gap-1.5 items-end">
          {manageMode && (
            <>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-900/90 border border-white/15">
                <select
                  value={newFacilityType}
                  onChange={(e) => setNewFacilityType(e.target.value as FacilityPoint['type'])}
                  className="px-1.5 py-1 rounded bg-white/10 text-white text-xs outline-none"
                >
                  {Object.entries(FACILITY_TYPES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
                {newFacilityType === 'tee' && (
                  <select
                    value={newFacilitySubtype}
                    onChange={(e) => setNewFacilitySubtype(e.target.value)}
                    className="px-1.5 py-1 rounded bg-white/10 text-white text-xs outline-none"
                  >
                    {(FACILITY_TYPES.tee.subtypes ?? []).map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  onClick={() => {
                    setDrawMode(drawMode === 'marker' ? 'none' : 'marker')
                    setTempPoints([])
                  }}
                  className={`flex items-center gap-1 px-2 py-1.5 rounded text-xs ${
                    drawMode === 'marker' ? 'bg-blue-500 text-white' : 'bg-white/10 text-white/70'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" /> 点图添加
                </button>
              </div>

              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-900/90 border border-white/15">
                <select
                  value={newAreaType}
                  onChange={(e) => setNewAreaType(e.target.value as AreaShape['type'] | 'bounds')}
                  className="px-1.5 py-1 rounded bg-white/10 text-white text-xs outline-none"
                >
                  {/* 取景框单独一档：它不是地物，只是「在哪个范围内标定」的容器 */}
                  <optgroup label="取景框（球场边界，非要素）">
                    <option value="bounds">取景框（球场边界）</option>
                  </optgroup>
                  {/* 按通行语义分组：要画"球包车能走的范围"直接在第一组里选，不用翻整张表 */}
                  <optgroup label="可通行区（球包车可行驶）">
                    {AREA_TYPE_KEYS.filter((k) => areaAccess(k) === 'drivable').map((k) => (
                      <option key={k} value={k}>
                        {AREA_TYPES[k].label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="禁入区（球包车不得驶入）">
                    {AREA_TYPE_KEYS.filter((k) => areaAccess(k) === 'forbidden').map((k) => (
                      <option key={k} value={k}>
                        {AREA_TYPES[k].label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="其他">
                    {AREA_TYPE_KEYS.filter((k) => areaAccess(k) === 'neutral').map((k) => (
                      <option key={k} value={k}>
                        {AREA_TYPES[k].label}
                      </option>
                    ))}
                  </optgroup>
                </select>
                <button
                  onClick={() => {
                    setDrawMode(drawMode === 'polygon' ? 'none' : 'polygon')
                    setTempPoints([])
                  }}
                  className={`flex items-center gap-1 px-2 py-1.5 rounded text-xs ${
                    drawMode === 'polygon' ? 'bg-blue-500 text-white' : 'bg-white/10 text-white/70'
                  }`}
                >
                  <Square className="w-3.5 h-3.5" /> 画多边形
                </button>
                <button
                  onClick={() => {
                    setDrawMode(drawMode === 'circle' ? 'none' : 'circle')
                    setTempPoints([])
                  }}
                  className={`flex items-center gap-1 px-2 py-1.5 rounded text-xs ${
                    drawMode === 'circle' ? 'bg-blue-500 text-white' : 'bg-white/10 text-white/70'
                  }`}
                >
                  <Circle className="w-3.5 h-3.5" /> 画圆
                </button>
                {/* 等宽带：只描一条中心线 + 给宽度，面向球车道这类窄长可行驶面 */}
                <button
                  onClick={() => {
                    setDrawMode(drawMode === 'band' ? 'none' : 'band')
                    setTempPoints([])
                  }}
                  className={`flex items-center gap-1 px-2 py-1.5 rounded text-xs ${
                    drawMode === 'band' ? 'bg-blue-500 text-white' : 'bg-white/10 text-white/70'
                  }`}
                  title="沿路面中心点几个点，生成固定宽度的面（比手点两排顶点准）"
                >
                  <Route className="w-3.5 h-3.5" /> 画中心线
                </button>
                <label className="flex items-center gap-1 px-1 text-[11px] text-white/60">
                  带宽
                  <input
                    type="number"
                    min={1}
                    max={30}
                    step={0.5}
                    value={newBandWidth}
                    onChange={(e) => setNewBandWidth(Number(e.target.value))}
                    className="w-12 px-1 py-0.5 rounded bg-white/10 text-white text-xs outline-none"
                  />
                  米
                </label>
              </div>
            </>
          )}

          <button
            onClick={() => {
              setDrawMode(drawMode === 'measure' ? 'none' : 'measure')
              setTempPoints([])
            }}
            className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs border ${
              drawMode === 'measure'
                ? 'bg-red-500/80 text-white border-transparent'
                : 'bg-slate-900/90 text-white/70 border-white/15'
            }`}
          >
            <Ruler className="w-3.5 h-3.5" /> 测距
          </button>

          {/* 多边形进行中：完成 / 取消 */}
          {drawMode === 'polygon' && tempPoints.length > 0 && (
            <div className="flex gap-1">
              <button
                onClick={finishPolygon}
                disabled={tempPoints.length < 3}
                className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs bg-emerald-500/85 text-white disabled:opacity-40"
              >
                <Check className="w-3.5 h-3.5" /> 完成({tempPoints.length})
              </button>
              <button
                onClick={() => setTempPoints([])}
                className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs bg-slate-900/90 text-white/70 border border-white/15"
              >
                <X className="w-3.5 h-3.5" /> 清除
              </button>
            </div>
          )}

          {/* 等宽带（中心线）进行中：完成 / 清除 */}
          {drawMode === 'band' && tempPoints.length > 0 && (
            <div className="flex gap-1">
              <button
                onClick={finishBand}
                disabled={tempPoints.length < 2}
                className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs bg-emerald-500/85 text-white disabled:opacity-40"
              >
                <Check className="w-3.5 h-3.5" /> 生成面({tempPoints.length}点 / {newBandWidth}米宽)
              </button>
              <button
                onClick={() => setTempPoints([])}
                className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs bg-slate-900/90 text-white/70 border border-white/15"
              >
                <X className="w-3.5 h-3.5" /> 清除
              </button>
            </div>
          )}

          {/* 测距完成两点：可存为码数线（管理模式） */}
          {drawMode === 'measure' && tempPoints.length === 2 && (
            <div className="flex gap-1">
              {manageMode && (
                <button
                  onClick={saveMeasureAsLine}
                  className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs bg-emerald-500/85 text-white"
                >
                  <Check className="w-3.5 h-3.5" /> 存为码数线
                </button>
              )}
              <button
                onClick={() => setTempPoints([])}
                className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs bg-slate-900/90 text-white/70 border border-white/15"
              >
                <X className="w-3.5 h-3.5" /> 清除
              </button>
            </div>
          )}
        </div>

        {/* 导航距离读数（bottom-7：给底部版权条让出空间） */}
        {navDistance !== null && (
          <div className="absolute bottom-7 right-3 z-[600] px-3 py-2 rounded-lg bg-slate-900/90 border border-white/15 text-xs text-white">
            <div className="text-white/50">距 {navTarget?.label}</div>
            <div className="text-lg font-semibold text-blue-300">{formatDistance(navDistance, unit)}</div>
            {userLocation && (
              <div className="text-[11px] text-white/40">定位精度 ±{Math.round(userLocation.accuracy)} 米</div>
            )}
          </div>
        )}

        {/* GPS 提示 */}
        {gpsError && (
          <div className="absolute bottom-7 right-3 z-[600] px-3 py-2 rounded-lg bg-red-500/25 text-red-200 text-xs">
            {gpsError}
          </div>
        )}

        {/* 要素信息卡 */}
        {selected && (selectedFacility || selectedArea || selectedLine) && (
          <FeatureCard
            kind={selected.kind}
            facility={selectedFacility}
            area={selectedArea}
            line={selectedLine}
            data={data}
            unit={unit}
            manageMode={manageMode}
            onPatchFacility={patchFacility}
            onPatchArea={patchArea}
            onPatchLine={patchLine}
            onToggleHidden={() => selected && toggleHidden(selected.kind, selected.id)}
            onDelete={handleDeleteSelected}
            onClose={() => setSelected(null)}
            onNavigate={(lng, lat, label) => {
              setNavTarget({ lng, lat, label })
              if (!gpsActive) handleLocate()
            }}
          />
        )}
      </div>

      {/* 选择球场 */}
      {coursesOpen && (
        <CoursePanel
          data={data}
          viewCenter={viewCenter}
          onClose={() => setCoursesOpen(false)}
          onSwitchCourse={handleSwitchCourse}
          onCreateCourse={handleCreateCourse}
          onRenameCourse={handleRenameCourse}
          onDeleteCourse={handleDeleteCourse}
          onUseViewCenter={handleUseViewCenter}
        />
      )}

      {/* 口令弹窗 */}
      {pwdOpen && (
        <div className="absolute inset-0 z-[1500] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-xs rounded-xl bg-slate-900 border border-white/15 p-4">
            <h3 className="text-white text-sm font-medium mb-2">进入管理模式</h3>
            <p className="text-xs text-white/40 mb-3">可添加/编辑/删除标记与区域</p>
            <input
              type="password"
              value={pwdInput}
              onChange={(e) => setPwdInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitPassword()}
              placeholder="请输入口令"
              className="w-full px-3 py-2 rounded-lg bg-black/30 border border-white/15 text-white text-sm outline-none focus:border-white/40"
            />
            {pwdError && <p className="mt-1.5 text-xs text-red-400">{pwdError}</p>}
            <div className="flex gap-2 mt-3">
              <button
                onClick={submitPassword}
                className="flex-1 px-3 py-2 rounded-lg text-xs bg-blue-500/85 text-white"
              >
                确认
              </button>
              <button
                onClick={() => setPwdOpen(false)}
                className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/5 text-white/60 border border-white/10"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 导入弹窗（文件 + 粘贴二合一） */}
      {importOpen && (
        <div className="absolute inset-0 z-[1500] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-xl bg-slate-900 border border-white/15 p-4">
            <h3 className="text-white text-sm font-medium mb-2">导入球场数据</h3>
            <p className="text-xs text-white/40 mb-3">
              支持本应用导出的 JSON 或标准 GeoJSON；坐标按 GCJ-02 处理
            </p>
            <div className="flex gap-2 mb-2">
              <label className="px-2.5 py-1.5 rounded-lg text-xs bg-white/10 text-white/70 cursor-pointer hover:bg-white/15">
                选择文件
                <input
                  type="file"
                  accept=".json,.geojson,application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    const text = await file.text()
                    setImportText(text)
                    e.target.value = ''
                  }}
                />
              </label>
              <div className="flex gap-1">
                <button
                  onClick={() => setImportMode('merge')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs ${
                    importMode === 'merge' ? 'bg-blue-500/85 text-white' : 'bg-white/5 text-white/60'
                  }`}
                >
                  合并（按 ID）
                </button>
                <button
                  onClick={() => setImportMode('replace')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs ${
                    importMode === 'replace' ? 'bg-blue-500/85 text-white' : 'bg-white/5 text-white/60'
                  }`}
                >
                  覆盖全部
                </button>
              </div>
            </div>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder='也可以直接把 JSON / GeoJSON 粘贴到这里'
              className="w-full h-40 rounded-lg bg-black/30 border border-white/15 text-white text-xs px-3 py-2 outline-none focus:border-white/40 font-mono resize-y"
            />
            {importError && <p className="mt-1.5 text-xs text-red-400">{importError}</p>}
            {importInfo && <p className="mt-1.5 text-xs text-emerald-400">{importInfo}</p>}
            <div className="flex gap-2 mt-3">
              <button
                onClick={() => runImport(importText, importMode)}
                disabled={!importText.trim()}
                className="flex-1 px-3 py-2 rounded-lg text-xs bg-emerald-500/85 text-white disabled:opacity-40"
              >
                开始导入
              </button>
              <button
                onClick={() => {
                  setImportOpen(false)
                  setImportText('')
                  setImportError(null)
                  setImportInfo(null)
                }}
                className="px-3 py-2 rounded-lg text-xs bg-white/5 text-white/60 border border-white/10"
              >
                关闭
              </button>
            </div>
            <div className="mt-2 flex gap-2">
              <button
                onClick={() => handleExport('geojson')}
                className="text-[11px] text-white/40 hover:text-white/70 underline"
              >
                导出 GeoJSON
              </button>
              <button
                onClick={() => handleExport('json')}
                className="text-[11px] text-white/40 hover:text-white/70 underline"
              >
                导出应用 JSON
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
