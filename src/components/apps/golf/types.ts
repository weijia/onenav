/**
 * 高尔夫球场地图 —— 数据模型与类型注册表
 *
 * 【坐标系约定】
 *   所有持久化存储的坐标一律为【GCJ-02】（火星坐标系），与高德底图一致。
 *   当底图切换到国外源（OSM 等 WGS-84）时，仅在"渲染前"用 geo.ts 的 gcj02ToWgs84 转换，
 *   存储层始终保持 GCJ-02，避免同一份数据出现两种坐标系的二义性。
 *
 * 【可扩展性】
 *   设施类型、区域类型、底图源均采用"注册表"模式（与记账应用的 PRICE_TYPES 同思路）：
 *   新增一种类型 = 联合类型加一项 + 注册表加一条，列表/图层开关/图标渲染自动适配。
 */

// ───────────────────────────────────────────────────────────
// 基础工具
// ───────────────────────────────────────────────────────────

/** 生成局部唯一 id（前缀 + 时间 + 随机，够用即可，不需要 uuid 依赖） */
export function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

// ───────────────────────────────────────────────────────────
// 球洞
// ───────────────────────────────────────────────────────────

export interface Hole {
  /** 洞号，1..N（通常 1-18，也支持 9 洞 / 27 洞） */
  number: number
  /** 标准杆 Par 3 / 4 / 5 */
  par: 3 | 4 | 5
  /** 差点指数 Stroke Index，1..18 */
  strokeIndex: number
  note?: string
}

// ───────────────────────────────────────────────────────────
// 设施标记点
// ───────────────────────────────────────────────────────────

export type FacilityType =
  | 'tee' // Tee 台（按分级不同颜色）
  | 'green' // 果岭
  | 'bunker' // 沙坑
  | 'fairway' // 球道指示点
  | 'rest' // 休息区
  | 'restroom' // 洗手间
  | 'cartpath' // 电瓶车道
  | 'water' // 水障碍（点标记）
  | 'distance' // 码数桩

/** Tee 台分级，由难到易：黑 → 金 → 蓝 → 白 → 红 */
export type TeeLevel = 'black' | 'gold' | 'blue' | 'white' | 'red'

export interface FacilityPoint {
  id: string
  /** 所属洞号；不填表示不属于具体某洞（例如全场共用的洗手间） */
  hole?: number
  type: FacilityType
  /**
   * 子类型：
   *  - tee      → TeeLevel（black/gold/blue/white/red）
   *  - bunker   → 'fairway' | 'green'（球道沙坑 / 果岭沙坑）
   *  - distance → 存码数值字符串，如 '150'
   */
  subtype?: string
  name?: string
  note?: string
  /** GCJ-02 经度 */
  lng: number
  /** GCJ-02 纬度 */
  lat: number
  /**
   * 单个设施的显示开关（与 AreaShape.hidden 同一语义：只影响渲染，不删数据、不影响导出）。
   * 用于「这块点挡着我要检查的面，先藏一下」这类临时取舍。
   */
  hidden?: boolean
}

// ───────────────────────────────────────────────────────────
// 区域（多边形 / 圆形）
// ───────────────────────────────────────────────────────────

export type AreaType =
  | 'water' // 水域
  | 'bunker' // 沙坑群
  | 'green' // 果岭（面）—— 球包车禁入
  | 'tee' // 发球台（面）—— 球包车禁入
  | 'fairway' // 球道（面）
  | 'cartway' // 球包车可行区域（面）—— 导航用的"可行驶范围"真值
  | 'rough' // 长草区
  | 'ob' // 界外
  | 'woods' // 树林
  | 'closed' // 禁区 / 施工区
  | 'rest' // 休息区（楼盘 / 大楼框）

/**
 * 区域的「通行语义」：与具体地形类型解耦，用于两个总开关（显示禁入区 / 显示可通行区）。
 *  - forbidden：球包车不得驶入（果岭、发球台、沙坑、水域、树林、界外、施工区）
 *  - drivable ：球包车可以行驶（球包车可行区）
 *  - neutral  ：不参与通行判定（球道、长草区、休息区等，仍按类型勾选单独控制）
 * 语义按类型固定声明，不做运行时推断，避免同一块地两次出现两种结论。
 */
export type AreaAccess = 'forbidden' | 'drivable' | 'neutral'

export interface AreaShape {
  id: string
  hole?: number
  type: AreaType
  name?: string
  note?: string
  kind: 'polygon' | 'circle' | 'band'
  /** 多边形顶点（GCJ-02，[lng, lat]）；kind='band' 时这里是中心线 */
  path?: [number, number][]
  /** 圆形中心（GCJ-02） */
  center?: [number, number]
  /** 圆形半径（米） */
  radius?: number
  /**
   * kind='band' 的带宽（米）。中心线 + 宽度自动生成面，
   * 宽度是确切数值（默认 3 米，常见球车道 2.5~3.5 米），不再靠手点两排顶点估宽度。
   */
  width?: number
  /**
   * 单个区域的显示开关（只影响渲染，不动几何、不影响导航与导出）。
   * 数据来自旧文档时该字段为 undefined，语义等同「显示」。
   */
  hidden?: boolean
}

// ───────────────────────────────────────────────────────────
// 取景框（球场边界）—— 容器级，不是与树林等并列的要素
// ───────────────────────────────────────────────────────────

/**
 * 取景框：只在「哪个范围内标定」这件事上有意义。
 *
 * 为什么单独放一份、不放进 areas：
 *   1. 它没有通行语义（既不是禁区也不是可通行区），和树林/沙坑并列会被当成一类地物；
 *   2. 全场只能有一个（可以被道路分成多块，用多个环表达），而区域可以有很多个；
 *   3. 它是派生的基准，不是被标注的对象：可行区 = 取景框 − 禁入面。
 *
 * 画不画出来只是显示开关（hidden / layerPrefs.showBounds），不影响几何与导航。
 */
export interface CourseBounds {
  /** 环（GCJ-02，[lng, lat]，不要求首尾闭合）。球场被道路/河流切成多块时给多个环 */
  paths: [number, number][][]
  name?: string
  note?: string
  /** 只影响渲染，不动几何 */
  hidden?: boolean
}

/** 取景框面积（平方米，球面近似）；无环或有退化环时返回 0 */
export function boundsAreaM2(bounds?: CourseBounds): number {
  if (!bounds?.paths?.length) return 0
  let total = 0
  for (const ring of bounds.paths) {
    if (ring.length < 3) continue
    const lat0 = ring[0][1]
    const kx = 111320 * Math.cos((lat0 * Math.PI) / 180)
    const ky = 111320
    let s = 0
    for (let i = 0; i < ring.length; i += 1) {
      const [x1, y1] = [ring[i][0] * kx, ring[i][1] * ky]
      const [x2, y2] = [ring[(i + 1) % ring.length][0] * kx, ring[(i + 1) % ring.length][1] * ky]
      s += x1 * y2 - x2 * y1
    }
    total += Math.abs(s) / 2
  }
  return total
}

// ───────────────────────────────────────────────────────────
// 码数线 / 测距线
// ───────────────────────────────────────────────────────────

export interface DistanceLine {
  id: string
  hole?: number
  /** 文字标注，如 "150 yds" */
  label?: string
  from: [number, number]
  to: [number, number]
  /** 单条码数线的显示开关（只影响渲染） */
  hidden?: boolean
}

// ───────────────────────────────────────────────────────────
// 层级结构：球场 → 地类 → 设施（用于在地图上逐层检查标注）
// ───────────────────────────────────────────────────────────

/**
 * 标注层级。一个球场只有一棵树，最上层是「球场本身」（取景框），往下是成片地类，
 * 再往下是具体设施。这样「检查标注」就变成一件事：从上往下逐层看，每层只关心
 * 本层该有的东西有没有、贴不贴。
 *  - L0 取景框：球场的范围容器（CourseBounds），不是要素
 *  - L1 地类：树林 / 水域这类成片面，是禁入面的主干
 *  - L2 设施：沙坑 / 果岭 / 发球台 / 球道 / 球车道 / 长草 / 界外 / 施工 / 休息区
 */
export type LayerLevel = 0 | 1 | 2

export const LEVEL_ORDER: LayerLevel[] = [0, 1, 2]

export const LEVEL_META: Record<LayerLevel, { label: string; short: string; hint: string; color: string }> = {
  0: {
    label: 'L0 球场取景框',
    short: '取景框',
    hint: '球场边界，只回答「在哪个范围内标定」，不进区域列表',
    color: '#0d9488',
  },
  1: {
    label: 'L1 地类（树林 / 水域）',
    short: '地类',
    hint: '成片地物，先在这里把大块禁入面圈对，再往下标设施',
    color: '#14532d',
  },
  2: {
    label: 'L2 设施（沙坑 / 果岭 / 球车道…）',
    short: '设施',
    hint: '具体设施与窄条通行面，边界要贴真实沙/草、草/林分界',
    color: '#ca8a04',
  },
}

/**
 * 区域类型 → 所属层级。每一类只能属于一层，避免同一块地在两层里各算一次面积。
 * 分类依据是「图形的尺度」而不是「重要程度」：成片面（树林、水域）在 L1，
 * 点位与窄条（沙坑、果岭、球车道）在 L2。
 */
export const AREA_LEVEL: Record<AreaType, LayerLevel> = {
  woods: 1,
  water: 1,
  bunker: 2,
  green: 2,
  tee: 2,
  fairway: 2,
  cartway: 2,
  rough: 2,
  ob: 2,
  closed: 2,
  rest: 2,
}

/** 某区域类型所属层级；未知类型按 L2（最细一层）兜底，保证不会消失 */
export function areaLevel(t: AreaType): LayerLevel {
  return AREA_LEVEL[t] ?? 2
}

// ───────────────────────────────────────────────────────────
// 图层偏好（存 localStorage，不入库同步，避免多端互相覆盖）
// ───────────────────────────────────────────────────────────

export interface LayerPrefs {
  /** 设施类型 → 是否显示 */
  facilityTypes: Record<string, boolean>
  /** 洞号 → 是否显示 */
  holes: Record<string, boolean>
  /** 区域类型 → 是否显示 */
  areaTypes: Record<string, boolean>
  /** 码数线总开关 */
  showDistanceLines: boolean
  /** 当前底图 provider id */
  basemap: string
  /** 禁入区总开关（语义维度，默认开） */
  showForbidden: boolean
  /** 可通行区总开关（语义维度，默认开） */
  showDrivable: boolean
  /** 取景框（球场边界）显示开关，默认开；它只是标定范围参考，不参与通行判定 */
  showBounds?: boolean
  /**
   * 「自动可行区」派生图层开关（默认开）：
   * 可行区 = 场地边界 − 所有禁入区，不需要再逐段描球车道。
   */
  showAutoDrivable?: boolean
  /**
   * 逐层检查：'all' 或未设置 = 各层同时显示；
   * 设成某一层（0/1/2）时，只有该层正常显示，其他层淡化但仍可见（留作对位参考）。
   */
  inspectLevel?: LayerLevel | 'all'
}

// ───────────────────────────────────────────────────────────
// 球场数据根（一个球场一份，用 useAppData('golf') 存取）
// ───────────────────────────────────────────────────────────

export interface GolfData {
  courseName: string
  /** 当前球场的稳定 id（切换球场、并入球场库时用作键；旧数据由 normalizeCourses 补齐） */
  courseId?: string
  /** 地图中心 [lng, lat]（GCJ-02） */
  center: [number, number]
  zoom: number
  /**
   * 取景框（球场边界）：标定范围的外轮廓，不是要素。
   * 旧文档里它可能是 areas 里 type='site' 的面，normalizeCourses 会迁移到这里。
   */
  bounds?: CourseBounds
  holes: Hole[]
  facilities: FacilityPoint[]
  areas: AreaShape[]
  lines: DistanceLine[]
  /**
   * 已保存的其它球场（当前球场不在这里，见 switchToCourse）。
   * 放在同一个 GolfData 文档里，同步/导入导出沿用既有通道，不需要新库。
   */
  courseLibrary?: CourseSnapshot[]
}

// ───────────────────────────────────────────────────────────
// 设施类型注册表
// ───────────────────────────────────────────────────────────

export interface FacilityTypeMeta {
  label: string
  /** 主色（用于图标底色与列表色块） */
  color: string
  /** 图标内字符（divIcon 内联 SVG 用，做形状+字符区分，非纯色圆点） */
  glyph: string
  /** 可选子类型（分级） */
  subtypes?: { value: string; label: string; color: string }[]
}

/** Tee 台分级颜色：黑 / 金 / 蓝 / 白 / 红 */
const TEE_LEVELS: { value: string; label: string; color: string }[] = [
  { value: 'black', label: '黑 Tee', color: '#111827' },
  { value: 'gold', label: '金 Tee', color: '#d97706' },
  { value: 'blue', label: '蓝 Tee', color: '#2563eb' },
  { value: 'white', label: '白 Tee', color: '#e5e7eb' },
  { value: 'red', label: '红 Tee', color: '#dc2626' },
]

export const FACILITY_TYPES: Record<FacilityType, FacilityTypeMeta> = {
  tee: { label: 'Tee 台', color: '#2563eb', glyph: 'T', subtypes: TEE_LEVELS },
  green: { label: '果岭', color: '#16a34a', glyph: 'G' },
  bunker: {
    label: '沙坑',
    color: '#eab308',
    glyph: 'B',
    subtypes: [
      { value: 'fairway', label: '球道沙坑', color: '#eab308' },
      { value: 'green', label: '果岭沙坑', color: '#f59e0b' },
    ],
  },
  fairway: { label: '球道', color: '#0ea5e9', glyph: 'F' },
  rest: { label: '休息区', color: '#a855f7', glyph: 'R' },
  restroom: { label: '洗手间', color: '#8b5cf6', glyph: 'W' },
  cartpath: { label: '电瓶车道', color: '#6b7280', glyph: 'P' },
  water: { label: '水障碍', color: '#1e3a8a', glyph: 'H' },
  distance: { label: '码数桩', color: '#f97316', glyph: 'Y' },
}

export const FACILITY_TYPE_KEYS = Object.keys(FACILITY_TYPES) as FacilityType[]

/** 取某个设施点的实际显示色：tee 按分级、bunker 按子类，其余用类型主色 */
export function facilityColor(f: FacilityPoint): string {
  const meta = FACILITY_TYPES[f.type]
  if (meta.subtypes && f.subtype) {
    return meta.subtypes.find((s) => s.value === f.subtype)?.color ?? meta.color
  }
  return meta.color
}

/** 设施点的可读标题：优先自定义名称，否则用类型(+分级)名 */
export function facilityTitle(f: FacilityPoint): string {
  if (f.name) return f.name
  const meta = FACILITY_TYPES[f.type]
  if (meta.subtypes && f.subtype) {
    const sub = meta.subtypes.find((s) => s.value === f.subtype)
    return sub ? sub.label : meta.label
  }
  if (f.type === 'distance') return `码数桩 ${f.subtype ?? ''}`.trim()
  return meta.label
}

// ───────────────────────────────────────────────────────────
// 区域类型注册表
// ───────────────────────────────────────────────────────────

export interface AreaTypeMeta {
  label: string
  /** 边框色 */
  color: string
  /** 填充色 */
  fillColor: string
  /** 填充不透明度 */
  fillOpacity: number
  /** 虚线样式（OB 用虚线边框） */
  dashArray?: string
  /** 通行语义（决定它归「禁入区」还是「可通行区」总开关管） */
  access: AreaAccess
}

export const AREA_TYPES: Record<AreaType, AreaTypeMeta> = {
  // 【取景框不是要素】球场边界见 CourseBounds（容器级），不在这里注册。
  // 它只是「可活动范围」的外轮廓/取景框，只能有一个（可分多环），
  // 不进区域列表、不参与并列统计；真正决定能不能开的是「自动可行区 = 取景框 − 禁入区」。
  water: { label: '水域', color: '#1d4ed8', fillColor: '#3b82f6', fillOpacity: 0.35, access: 'forbidden' },
  bunker: { label: '沙坑群', color: '#ca8a04', fillColor: '#facc15', fillOpacity: 0.45, access: 'forbidden' },
  green: { label: '果岭', color: '#15803d', fillColor: '#22c55e', fillOpacity: 0.3, access: 'forbidden' },
  tee: { label: '发球台', color: '#1e40af', fillColor: '#3b82f6', fillOpacity: 0.26, access: 'forbidden' },
  fairway: { label: '球道', color: '#0284c7', fillColor: '#38bdf8', fillOpacity: 0.18, access: 'neutral' },
  cartway: {
    label: '球包车可行区',
    color: '#22d3ee',
    fillColor: '#06b6d4',
    fillOpacity: 0.22,
    dashArray: '8 4',
    access: 'drivable',
  },
  rough: { label: '长草区', color: '#4d7c0f', fillColor: '#84cc16', fillOpacity: 0.28, access: 'neutral' },
  ob: { label: '界外 OB', color: '#dc2626', fillColor: '#ef4444', fillOpacity: 0.06, dashArray: '6 6', access: 'forbidden' },
  woods: { label: '树林', color: '#14532d', fillColor: '#166534', fillOpacity: 0.35, access: 'forbidden' },
  closed: { label: '禁区/施工', color: '#6b7280', fillColor: '#9ca3af', fillOpacity: 0.35, dashArray: '4 4', access: 'forbidden' },
  rest: { label: '休息区', color: '#a855f7', fillColor: '#a855f7', fillOpacity: 0.18, access: 'neutral' },
}

/** 两个通行语义总开关的展示信息（侧栏分组标题、图例色） */
export const AREA_ACCESS_META: Record<'forbidden' | 'drivable', { label: string; hint: string; color: string }> = {
  forbidden: { label: '禁入区', hint: '球包车不得驶入', color: '#dc2626' },
  drivable: { label: '可通行区', hint: '球包车可行驶', color: '#22d3ee' },
}

/** 某区域类型的通行语义（缺省视作 neutral，避免未登记类型被误判为禁入） */
export function areaAccess(type: AreaType): AreaAccess {
  return AREA_TYPES[type]?.access ?? 'neutral'
}

/**
 * 区域是否该显示：同时受「类型勾选」与「通行语义总开关」两层控制。
 * 与 MapCanvas 渲染、侧栏列表共用同一实现，避免两处口径不一致。
 */
export function areaVisible(
  type: AreaType,
  typeVisible: Record<string, boolean>,
  showForbidden: boolean,
  showDrivable: boolean,
): boolean {
  if (typeVisible[type] === false) return false
  const access = areaAccess(type)
  if (access === 'forbidden') return showForbidden
  if (access === 'drivable') return showDrivable
  return true
}

export const AREA_TYPE_KEYS = Object.keys(AREA_TYPES) as AreaType[]

// ───────────────────────────────────────────────────────────
// 底图 provider 注册表
// ───────────────────────────────────────────────────────────

export interface BasemapProvider {
  id: string
  label: string
  /** 瓦片 URL 模板，支持 {z}/{x}/{y}/{s} */
  url: string
  /** 子域名串（高德为 1234） */
  subdomains: string
  /**
   * 瓦片坐标系：
   *  - 'gcj02'：国内高德，与存储一致，可直接使用
   *  - 'wgs84'：OSM 等国外源，渲染前需把存储的 GCJ-02 转成 WGS-84
   */
  crs: 'gcj02' | 'wgs84'
  maxZoom: number
  attribution: string
}

export const BASEMAP_PROVIDERS: BasemapProvider[] = [
  {
    id: 'amap-vector',
    label: '高德矢量',
    // 高德公开矢量路网瓦片（免 Key，国内加载快）
    url: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
    subdomains: '1234',
    crs: 'gcj02',
    maxZoom: 18,
    attribution: '© 高德地图',
  },
  {
    id: 'amap-satellite',
    label: '高德卫星影像',
    url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
    subdomains: '1234',
    crs: 'gcj02',
    maxZoom: 18,
    attribution: '© 高德地图',
  },
  {
    id: 'amap-terrain',
    label: '高德地形',
    url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=7&x={x}&y={y}&z={z}',
    subdomains: '1234',
    crs: 'gcj02',
    maxZoom: 18,
    attribution: '© 高德地图',
  },
  {
    id: 'osm',
    label: 'OSM（国外球场用）',
    // 国外源：WGS-84，渲染时会自动把 GCJ-02 数据转换过去
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    subdomains: 'abc',
    crs: 'wgs84',
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors',
  },
  {
    id: 'hk-landsd',
    label: '港府高清（香港）',
    // 香港地政总署 MapAPI 数码正射影像：EPSG:3857、免 Key，最高 z20
    // 实测地面分辨率 0.14 m/px（z20），约为高德卫星 z18（0.55 m/px）的 4 倍
    // 注意：只覆盖香港范围；瓦片偶有缺洞，缺洞处为空白
    url: 'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/imagery/WGS84/{z}/{x}/{y}.png',
    subdomains: '',
    crs: 'wgs84',
    maxZoom: 20,
    attribution: '© 香港地政总署',
  },
  {
    id: 'esri-satellite',
    label: 'Esri 卫星（对照）',
    // Esri World Imagery：全球覆盖、免 Key，图源年代常比高德新
    // maxZoom 只给 18：实测 z19 是把 z18 放大（相关系数 0.98+），放开只会产生"更清楚"的错觉
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    subdomains: '',
    crs: 'wgs84',
    maxZoom: 18,
    attribution: '© Esri, Maxar, Earthstar Geographics',
  },
]

export function getBasemap(id: string): BasemapProvider {
  return BASEMAP_PROVIDERS.find((p) => p.id === id) ?? BASEMAP_PROVIDERS[0]
}

// ───────────────────────────────────────────────────────────
// 默认数据：18 洞骨架 + 少量示例标记
// ───────────────────────────────────────────────────────────

/** 默认球场中心（上海），缩放 15 —— 需求指定 */
export const DEFAULT_CENTER: [number, number] = [121.18, 31.09]
export const DEFAULT_ZOOM = 15

/** 生成 18 洞骨架：Par 默认 4；SI 采用通行排布（前九奇数 1..17，后九偶数 2..18） */
function buildHoles(count = 18): Hole[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1
    return {
      number: n,
      par: 4,
      strokeIndex: n <= 9 ? 2 * n - 1 : 2 * (n - 9),
    }
  })
}

/** 以中心点为基准做小偏移，生成示例坐标（GCJ-02） */
function offset(lng: number, lat: number, dLng: number, dLat: number): [number, number] {
  return [lng + dLng, lat + dLat]
}

/**
 * 创建默认球场数据：18 洞 + 少量示例标记（1 号洞的黑/白 Tee、果岭、球道沙坑、码数桩，
 * 2 号洞的白 Tee 与果岭，外加一片示例水域），便于验收时直接对照效果。
 */
export function createDefaultGolfData(): GolfData {
  const [lng, lat] = DEFAULT_CENTER
  const holes = buildHoles(18)

  // 1 号洞示例：由南向北，Tee → 球道沙坑 → 码数桩 → 果岭
  const h1TeeBlack = offset(lng, lat, 0, -0.003)
  const h1TeeWhite = offset(lng, lat, 0.0004, -0.0022)
  const h1Bunker = offset(lng, lat, 0.0006, -0.0012)
  const h1Marker = offset(lng, lat, 0.0002, -0.0006)
  const h1Green = offset(lng, lat, 0.0008, 0.0006)

  // 2 号洞示例
  const h2TeeWhite = offset(lng, lat, 0.004, -0.001)
  const h2Green = offset(lng, lat, 0.0052, 0.0008)

  const facilities: FacilityPoint[] = [
    { id: uid('f'), hole: 1, type: 'tee', subtype: 'black', name: '1 号洞黑 Tee', lng: h1TeeBlack[0], lat: h1TeeBlack[1] },
    { id: uid('f'), hole: 1, type: 'tee', subtype: 'white', name: '1 号洞白 Tee', lng: h1TeeWhite[0], lat: h1TeeWhite[1] },
    { id: uid('f'), hole: 1, type: 'bunker', subtype: 'fairway', name: '1 号洞球道沙坑', lng: h1Bunker[0], lat: h1Bunker[1] },
    { id: uid('f'), hole: 1, type: 'distance', subtype: '150', name: '150 码桩', lng: h1Marker[0], lat: h1Marker[1] },
    { id: uid('f'), hole: 1, type: 'green', name: '1 号洞果岭', lng: h1Green[0], lat: h1Green[1] },
    { id: uid('f'), hole: 2, type: 'tee', subtype: 'white', name: '2 号洞白 Tee', lng: h2TeeWhite[0], lat: h2TeeWhite[1] },
    { id: uid('f'), hole: 2, type: 'green', name: '2 号洞果岭', lng: h2Green[0], lat: h2Green[1] },
  ]

  // 示例水域：1 号洞果岭东侧一小片
  const areas: AreaShape[] = [
    {
      id: uid('a'),
      hole: 1,
      type: 'water',
      name: '示例水塘',
      note: '可删除，仅用于展示区域样式',
      kind: 'polygon',
      path: [
        offset(lng, lat, 0.0018, 0.0002),
        offset(lng, lat, 0.0028, 0.0004),
        offset(lng, lat, 0.0026, 0.0014),
        offset(lng, lat, 0.0016, 0.0012),
      ],
    },
  ]

  return {
    courseName: '我的高尔夫球场',
    courseId: uid('c'),
    center: DEFAULT_CENTER,
    zoom: DEFAULT_ZOOM,
    holes,
    facilities,
    areas,
    lines: [],
    courseLibrary: [],
  }
}

// ───────────────────────────────────────────────────────────
// 多球场：当前球场 + 球场库
//
// 设计取舍：**当前球场就是 GolfData 的顶层字段**，已保存的其它球场整份放在
// courseLibrary 里。切换球场 = 当前进库 + 目标出库覆盖顶层。这样渲染、标注、
// 导航（golfDataToCourse）全部只认顶层字段，一行都不用改，也不会出现
// 「两个页面各读各的当前球场」。
// ───────────────────────────────────────────────────────────

/** 已保存球场的整份快照（结构与 GolfData 的要素字段一一对应） */
export interface CourseSnapshot {
  id: string
  name: string
  center: [number, number]
  zoom: number
  /** 取景框（球场边界），随球场一起存/取 */
  bounds?: CourseBounds
  holes: Hole[]
  facilities: FacilityPoint[]
  areas: AreaShape[]
  lines: DistanceLine[]
  /** 进库时间（毫秒），用于列表按"最近更新"排序 */
  savedAt: number
}

/** 球场库条目的统计信息（列表展示用，不参与判定） */
export interface CourseStats {
  facilities: number
  areas: number
  lines: number
  holes: number
}

export function courseStats(d: GolfData | CourseSnapshot): CourseStats {
  return {
    facilities: d.facilities?.length ?? 0,
    areas: d.areas?.length ?? 0,
    lines: d.lines?.length ?? 0,
    holes: d.holes?.length ?? 0,
  }
}

/** 把当前球场抓成快照（id 缺失时补一个，不落库由调用方决定） */
export function captureCourse(d: GolfData): CourseSnapshot {
  return {
    id: d.courseId ?? uid('c'),
    name: d.courseName?.trim() || '未命名球场',
    center: d.center,
    zoom: d.zoom,
    bounds: d.bounds,
    holes: d.holes ?? [],
    facilities: d.facilities ?? [],
    areas: d.areas ?? [],
    lines: d.lines ?? [],
    savedAt: Date.now(),
  }
}

/** 当前球场并入球场库（同 id 覆盖，其它保持原顺序） */
export function libraryWithCurrent(d: GolfData): CourseSnapshot[] {
  const snap = captureCourse(d)
  const rest = (d.courseLibrary ?? []).filter((c) => c.id !== snap.id)
  return [snap, ...rest]
}

/** 新球场空壳：18 洞骨架，无标注。用于「新建球场」后再去标注。 */
export function createEmptyCourse(
  name: string,
  center: [number, number],
  zoom = DEFAULT_ZOOM,
  holeCount = 18,
): GolfData {
  return {
    courseName: name.trim() || '未命名球场',
    courseId: uid('c'),
    center,
    zoom,
    holes: buildHoles(holeCount),
    facilities: [],
    areas: [],
    lines: [],
    courseLibrary: [],
  }
}

/** 切换球场：当前球场进库，目标球场出库并成为顶层 */
export function switchToCourse(d: GolfData, targetId: string): GolfData {
  const target = (d.courseLibrary ?? []).find((c) => c.id === targetId)
  if (!target) return d
  const library = libraryWithCurrent(d).filter((c) => c.id !== target.id)
  return {
    courseName: target.name,
    courseId: target.id,
    center: target.center,
    zoom: target.zoom,
    bounds: target.bounds,
    holes: target.holes,
    facilities: target.facilities,
    areas: target.areas,
    lines: target.lines,
    courseLibrary: library,
  }
}

/** 新建并切到新球场（当前球场自动进库） */
export function startNewCourse(
  d: GolfData,
  name: string,
  center: [number, number],
  zoom = DEFAULT_ZOOM,
): GolfData {
  const empty = createEmptyCourse(name, center, zoom)
  return { ...empty, courseLibrary: libraryWithCurrent(d) }
}

/** 从球场库删除一个球场（当前球场不可删，由调用方保证） */
export function removeCourseFromLibrary(d: GolfData, id: string): GolfData {
  return { ...d, courseLibrary: (d.courseLibrary ?? []).filter((c) => c.id !== id) }
}

/**
 * 是否需要跑 normalizeCourses。
 *
 * 除了「没有 courseId / courseLibrary」这种一次性补字段，还要覆盖**已有 courseId 但
 * areas 里仍留着旧 type='site' 边界面**的文档：那是取景框迁移的唯一入口，漏掉就永远
 * 迁不过去（曾经因为只在缺 id 时才跑，线上 162 面一直带着 2 个 site 面，bounds 始终为空）。
 */
export function needsNormalize(d: GolfData): boolean {
  if (!d.courseId || !d.courseLibrary) return true
  const hasLegacySite = (areas?: AreaShape[]) => (areas ?? []).some((a) => (a.type as string) === 'site')
  return hasLegacySite(d.areas) || (d.courseLibrary ?? []).some((c) => hasLegacySite(c.areas))
}

/**
 * 旧数据迁移与字段兜底：
 *  - 没有 courseId → 补一个（旧文档 = 一个球场）
 *  - 没有 courseLibrary → 空数组
 *  - 库里条目缺要素数组时补空，避免列表/切换时炸
 *  - **取景框迁移**：旧文档把球场边界当成 areas 里 type='site' 的面（和树林并列），
 *    这里把它抽出来变成 course 级 bounds，并从 areas 里移除，避免继续按要素渲染与统计。
 */
export function normalizeCourses(d: GolfData): GolfData {
  const migrate = (course: {
    bounds?: CourseBounds
    areas?: AreaShape[]
  }): { bounds?: CourseBounds; areas: AreaShape[] } => {
    const all = course.areas ?? []
    // 旧类型 'site'：已从 AreaType 联合里移除，这里按字符串识别并迁移
    const legacy = all.filter((a) => (a.type as string) === 'site')
    const areas = all.filter((a) => (a.type as string) !== 'site')
    let bounds = course.bounds
    if (!bounds && legacy.length) {
      const paths = legacy
        .map((a) => a.path)
        .filter((p): p is [number, number][] => Array.isArray(p) && p.length >= 3)
      if (paths.length) {
        bounds = {
          paths,
          name: '球场取景框',
          note: '由旧数据（区域里的“场地边界”面）自动迁移为取景框，不再是并列要素',
        }
      }
    }
    return { bounds, areas }
  }

  const top = migrate(d)
  const library = (d.courseLibrary ?? []).map((c) => {
    const m = migrate(c)
    return {
      ...c,
      bounds: m.bounds,
      holes: c.holes ?? [],
      facilities: c.facilities ?? [],
      areas: m.areas,
      lines: c.lines ?? [],
      savedAt: c.savedAt ?? 0,
    }
  })
  return {
    ...d,
    courseId: d.courseId ?? uid('c'),
    bounds: top.bounds,
    holes: d.holes ?? [],
    facilities: d.facilities ?? [],
    areas: top.areas,
    lines: d.lines ?? [],
    courseLibrary: library,
  }
}
