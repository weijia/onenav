/**
 * 「自动可行区」—— 用禁区反推可行驶面
 *
 * 思路（用户 2026-12-31 提出的第二次方案，比逐段描球车道稳得多）：
 *   可行区 = 场地边界 − 所有禁入区（果岭 / 发球台 / 沙坑 / 水域 / 树林 / 界外 / 施工区）
 *
 * 为什么这样更稳：
 *   1. 球车道只有 2.5~3.5 米宽，在卫星截图上就是 5~7 个像素，靠肉眼看线取点连错两次；
 *      而禁区（果岭、沙坑、水塘、林地）都是大块面，边界是「草色/沙色/水色」的明显分界。
 *   2. 宁可把禁区画大一点：多圈掉的禁区只是让可行区变小（保守），
 *      而漏圈一条球车道就会让导航把车带进沙坑或水塘（危险）。方向刚好反着，所以要偏保守。
 *
 * 因此这里不做「可行区内部求并」的复杂运算，只做一次稳健的布尔差：
 *   场地边界（可多个） 差 禁入面（可多个、可越出边界）
 * 差集由 polygon-clipping 完成，输出仍是 [lng, lat] 的环（外环 + 洞）。
 */

import polygonClipping from 'polygon-clipping'
import type { AreaShape } from './types'
import { areaAccess } from './types'
import { bandPolygon } from './geo'

type Ring = [number, number][]

/** 把任意区域形态转成一个闭合环（GCJ-02）；无效/点太少返回 null */
export function areaRing(a: AreaShape): Ring | null {
  if (a.kind === 'circle' && a.center && a.radius && a.radius > 0) {
    return circleRing(a.center, a.radius)
  }
  if (!a.path) return null
  if (a.kind === 'band') {
    if (a.path.length < 2) return null
    const ring = bandPolygon(a.path, a.width ?? 3)
    return ring.length >= 3 ? ring : null
  }
  if (a.kind === 'polygon') return a.path.length >= 3 ? a.path : null
  return null
}

/** 圆 → 32 边形（够导航用，避免圆在差集里被压成太粗的多边形） */
export function circleRing(center: [number, number], radiusMeters: number): Ring {
  const [lng, lat] = center
  const dLat = radiusMeters / 111320
  const dLng = radiusMeters / (111320 * Math.cos((lat * Math.PI) / 180))
  const ring: Ring = []
  for (let i = 0; i < 32; i += 1) {
    const ang = (i / 32) * Math.PI * 2
    ring.push([lng + dLng * Math.cos(ang), lat + dLat * Math.sin(ang)])
  }
  const first = ring[0]
  ring.push([first[0], first[1]])
  return ring
}

/** 环闭合（首尾相同），polygon-clipping 要求闭合环 */
function closeRing(ring: Ring): Ring {
  if (!ring.length) return ring
  const f = ring[0]
  const l = ring[ring.length - 1]
  if (f[0] === l[0] && f[1] === l[1]) return ring
  return [...ring, [f[0], f[1]]]
}

export interface DrivableResult {
  /** 差集结果：每个元素是一个多边形（第一个环是外环，其后是洞） */
  parts: Ring[][]
  /** 参与相减的禁区面数量（只统计真正交代了形状的） */
  forbiddenCount: number
  /** 场地边界数量 */
  siteCount: number
  /** 结果面积（平方米，球面近似） */
  areaM2: number
}

/**
 * 计算自动可行区。
 * @param areas 当前球场的全部区域（会自行按 hidden / access 过滤）
 * @param opts.includeHidden 是否把 hidden=true 的区域也算进几何（默认 false，与图上看到的一致）
 */
export function computeAutoDrivable(
  areas: AreaShape[],
  opts: { includeHidden?: boolean } = {},
): DrivableResult {
  const visible = (a: AreaShape) => opts.includeHidden === true || !a.hidden
  const sites = areas.filter((a) => a.type === 'site' && visible(a))
  const siteRings = sites.map(areaRing).filter((r): r is Ring => !!r)
  if (!siteRings.length) return { parts: [], forbiddenCount: 0, siteCount: 0, areaM2: 0 }

  const forbidden = areas
    .filter((a) => areaAccess(a.type) === 'forbidden' && visible(a))
    .map(areaRing)
    .filter((r): r is Ring => !!r)

  // 场地边界按 multi-polygon 处理，禁入面按一个 multi-polygon 处理；差集一次算完，
  // 避免逐块相减时出现「A 减 B 再减 C」的累积误差。
  const siteMulti = siteRings.map((r) => [closeRing(r)])
  const forbiddenMulti = forbidden.map((r) => [closeRing(r)])

  let diff: number[][][][]
  try {
    diff = forbiddenMulti.length
      ? (polygonClipping.difference(siteMulti as never, forbiddenMulti as never) as unknown as number[][][][])
      : (siteMulti as unknown as number[][][][])
  } catch {
    // 几何退化（自相交、重复点）时不让页面炸：退回「只有场地边界、没有挖洞」，
    // 界面上会显示「禁入面未能相减」，由用户去修该面。
    diff = siteMulti as unknown as number[][][][]
  }

  const parts = diff
    .filter((poly) => poly.length > 0)
    .map((poly) => poly.map((ring) => ring.map(([lng, lat]) => [lng, lat] as [number, number])))
    // 只保留有外环 + 至少 3 个点的结果
    .filter((poly) => poly[0] && poly[0].length >= 3)

  const areaM2 = parts.reduce((sum, poly) => sum + polygonAreaM2(poly), 0)

  return { parts, forbiddenCount: forbidden.length, siteCount: siteRings.length, areaM2 }
}

/**
 * 多边形面积（平方米）。第一个环为正、洞为负（与 GeoJSON 环顺序约定一致：
 * polygon-clipping 输出外环顺时针、洞逆时针，所以按环编号取符号即可）。
 */
export function polygonAreaM2(poly: Ring[]): number {
  if (!poly.length) return 0
  const lat0 = poly[0][0][1]
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180)
  const ky = 111320
  const ringArea = (ring: Ring): number => {
    let s = 0
    for (let i = 0; i < ring.length - 1; i += 1) {
      const [x1, y1] = [ring[i][0] * kx, ring[i][1] * ky]
      const [x2, y2] = [ring[i + 1][0] * kx, ring[i + 1][1] * ky]
      s += x1 * y2 - x2 * y1
    }
    return Math.abs(s) / 2
  }
  // 外环加、内环（洞）减；不依赖环的绕向，避免上游输出绕向变化时面积翻倍。
  return poly.reduce(
    (sum, ring, idx) => (idx === 0 ? sum + ringArea(ring) : sum - ringArea(ring)),
    0,
  )
}
