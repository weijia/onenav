/**
 * 高尔夫球场地图 —— 地理计算工具
 *
 * 单位约定：内部一律用【米】计算与存储，仅在展示时按用户选择的单位换算成码。
 * 坐标约定：传入/传出的坐标均为 GCJ-02，与 types.ts 的存储约定一致。
 */

import type { DistanceLine } from './types'

/** 1 码 = 0.9144 米 */
export const YARD_IN_METERS = 0.9144

export type DistanceUnit = 'yard' | 'meter'

const EARTH_RADIUS_M = 6371008.8

function toRad(deg: number): number {
  return (deg * Math.PI) / 180
}

/** 两点球面距离（Haversine），返回米 */
export function distanceMeters(a: [number, number], b: [number, number]): number {
  const lat1 = toRad(a[1])
  const lat2 = toRad(b[1])
  const dLat = lat2 - lat1
  const dLng = toRad(b[0] - a[0])
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function metersToYards(m: number): number {
  return m / YARD_IN_METERS
}

export function yardsToMeters(y: number): number {
  return y * YARD_IN_METERS
}

/** 按单位把米格式化成展示文案 */
export function formatDistance(meters: number, unit: DistanceUnit): string {
  const value = unit === 'yard' ? metersToYards(meters) : meters
  const suffix = unit === 'yard' ? '码' : '米'
  if (value < 1000) return `${Math.round(value)} ${suffix}`
  return `${(value / 1000).toFixed(2)} 千${suffix}`
}

/** 线段的距离（米），用于码数线标注 */
export function lineDistanceMeters(line: Pick<DistanceLine, 'from' | 'to'>): number {
  return distanceMeters(line.from, line.to)
}

/** 折线总长度（米），用于多边形周长等 */
export function polylineLengthMeters(path: [number, number][]): number {
  let total = 0
  for (let i = 1; i < path.length; i++) total += distanceMeters(path[i - 1], path[i])
  return total
}

/**
 * 把「中心线 + 宽度」转成一个面（等宽带），用于球车道这类窄长可行驶区。
 *
 * 为什么需要它：手工沿路两侧各点一排顶点画出来的带子，宽度完全靠手感，
 * 实测会被画成 8.8 米宽（真实车道 2.5~3.5 米），两侧多出来的部分压到草皮上。
 * 改成只描一条中心线、宽度由参数给定，宽度就有确切含义、也不会随缩放漂。
 *
 * 算法：以中心线中点为切点做局部等距投影 → 每个顶点取相邻两段的角平分法线
 * （尖角处限制斜接长度，避免锐角爆出长毛刺）→ 左右两条偏移线首尾平封口成环。
 * 局部投影在几百米尺度上的误差 < 1 米，远小于球场标注精度需求。
 */
export function bandPolygon(path: [number, number][], widthMeters: number): [number, number][] {
  const pts = path.filter(
    (p): p is [number, number] =>
      Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]),
  )
  if (pts.length < 2) return []
  const half = Math.max(0.2, widthMeters) / 2
  const mid = pts[Math.floor(pts.length / 2)]
  const cosLat = Math.cos(toRad(mid[1]))
  const mPerDegLat = 110574
  const mPerDegLng = 111320 * cosLat
  // 以中点为原点的局部米制坐标
  const toXY = (p: [number, number]): [number, number] => [
    (p[0] - mid[0]) * mPerDegLng,
    (p[1] - mid[1]) * mPerDegLat,
  ]
  const toLngLat = (x: number, y: number): [number, number] => [
    mid[0] + x / mPerDegLng,
    mid[1] + y / mPerDegLat,
  ]

  const xy = pts.map(toXY)
  const norm = (v: [number, number]): [number, number] => {
    const len = Math.hypot(v[0], v[1]) || 1
    return [v[0] / len, v[1] / len]
  }

  const left: [number, number][] = []
  const right: [number, number][] = []
  for (let i = 0; i < xy.length; i++) {
    const prev = xy[Math.max(0, i - 1)]
    const next = xy[Math.min(xy.length - 1, i + 1)]
    const seg = norm([next[0] - prev[0], next[1] - prev[1]])
    // 左手法线
    let nx = -seg[1]
    let ny = seg[0]
    // 端点用相邻单段方向，避免首尾法线退化
    if (i === 0 || i === xy.length - 1) {
      const a = i === 0 ? xy[0] : xy[xy.length - 2]
      const b = i === 0 ? xy[1] : xy[xy.length - 1]
      const s = norm([b[0] - a[0], b[1] - a[1]])
      nx = -s[1]
      ny = s[0]
    }
    // 斜接补偿：相邻两段夹角越大，法线需要拉长的倍数越大（限制在 2 倍以内）
    let scale = 1
    if (i > 0 && i < xy.length - 1) {
      const s1 = norm([xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]])
      const s2 = norm([xy[i + 1][0] - xy[i][0], xy[i + 1][1] - xy[i][1]])
      const dot = Math.max(-1, Math.min(1, s1[0] * s2[0] + s1[1] * s2[1]))
      const turn = Math.acos(dot) / 2
      scale = Math.min(2, 1 / Math.max(0.5, Math.cos(turn)))
    }
    left.push([xy[i][0] + nx * half * scale, xy[i][1] + ny * half * scale])
    right.push([xy[i][0] - nx * half * scale, xy[i][1] - ny * half * scale])
  }

  // 左去 + 右回，闭合成一个环；首尾平封口（不加圆头，避免车道两端伸出到水面/沙坑里）
  const ring = [...left, ...right.slice().reverse()]
  return ring.map(([x, y]) => toLngLat(x, y))
}


// ───────────────────────────────────────────────────────────
// GCJ-02 ↔ WGS-84 互转
//
// 背景：国内地图（高德/腾讯）使用 GCJ-02（俗称火星坐标），在 WGS-84 基础上加了非线性偏移；
// 国外源（OSM / Google）使用 WGS-84。两者相差约 50~500 米。
// 本项目数据统一存 GCJ-02；当底图 provider 为 wgs84 时，渲染前把坐标转成 WGS-84 再上图，
// 这样去国外球场打球、切到 OSM 底图时标记也不会偏。
//
// 算法为业界通用的公开近似实现（基于克拉索夫斯基椭球参数），
// 正向精度约 1 米内，反向采用一次近似反解，精度同样在米级，满足球场标注需求。
// ───────────────────────────────────────────────────────────

const PI = Math.PI
const KRASOVSKY_A = 6378245.0 // 长半轴
// 偏心率平方。原值 0.00669342162296594323 超出双精度能表示的有效位数，
// 截到 double 能精确往返的长度，避免 no-loss-of-precision。
const KRASOVSKY_EE = 0.006693421622965943

/** 粗略判断是否在中国境内（境外不做偏移） */
function outOfChina(lng: number, lat: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271
}

function transformLat(x: number, y: number): number {
  let ret =
    -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0
  return ret
}

function transformLng(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0
  return ret
}

/** 计算该纬度上的经纬度偏移量（度） */
function delta(lng: number, lat: number): [number, number] {
  let dLat = transformLat(lng - 105.0, lat - 35.0)
  let dLng = transformLng(lng - 105.0, lat - 35.0)
  const radLat = toRad(lat)
  let magic = Math.sin(radLat)
  magic = 1 - KRASOVSKY_EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((KRASOVSKY_A * (1 - KRASOVSKY_EE)) / (magic * sqrtMagic)) * PI)
  dLng = (dLng * 180.0) / ((KRASOVSKY_A / sqrtMagic) * Math.cos(radLat) * PI)
  return [dLng, dLat]
}

/** WGS-84 → GCJ-02 */
export function wgs84ToGcj02(lng: number, lat: number): [number, number] {
  if (outOfChina(lng, lat)) return [lng, lat]
  const [dLng, dLat] = delta(lng, lat)
  return [lng + dLng, lat + dLat]
}

/**
 * GCJ-02 → WGS-84（一次近似反解）。
 * 迭代两次可进一步提升精度，但对球场标注（米级）而言一次已足够，故取简单实现。
 */
export function gcj02ToWgs84(lng: number, lat: number): [number, number] {
  if (outOfChina(lng, lat)) return [lng, lat]
  const [dLng, dLat] = delta(lng, lat)
  return [lng - dLng, lat - dLat]
}

/** 按底图坐标系把存储的 GCJ-02 坐标转换成该底图可用坐标 */
export function toDisplayCoord(
  lng: number,
  lat: number,
  crs: 'gcj02' | 'wgs84',
): [number, number] {
  return crs === 'wgs84' ? gcj02ToWgs84(lng, lat) : [lng, lat]
}

// ───────────────────────────────────────────────────────────
// 瓦片坐标（供「预缓存当前视野」使用）
// ───────────────────────────────────────────────────────────

/** 经纬度 → 瓦片编号（Web Mercator / XYZ 方案） */
export function lngLatToTile(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = Math.pow(2, z)
  const x = Math.floor(((lng + 180) / 360) * n)
  const latRad = toRad(lat)
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
  )
  return { x, y }
}

/** 根据视野边界与缩放级别，枚举需要下载的瓦片编号 */
export function tilesInBounds(
  bounds: { south: number; west: number; north: number; east: number },
  z: number,
): { x: number; y: number; z: number }[] {
  const max = Math.pow(2, z) - 1
  const clamp = (v: number) => Math.max(0, Math.min(max, v))
  const sw = lngLatToTile(bounds.west, bounds.south, z)
  const ne = lngLatToTile(bounds.east, bounds.north, z)
  const x0 = clamp(Math.min(sw.x, ne.x))
  const x1 = clamp(Math.max(sw.x, ne.x))
  const y0 = clamp(Math.min(sw.y, ne.y))
  const y1 = clamp(Math.max(sw.y, ne.y))
  const out: { x: number; y: number; z: number }[] = []
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) out.push({ x, y, z })
  }
  return out
}
