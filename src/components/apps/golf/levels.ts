/**
 * 层级统计：把当前球场的标注按「球场取景框 → 地类 → 设施」聚合，供侧栏逐层检查。
 *
 * 为什么单独一个模块而不是在组件里临时算：
 *   1. 检查标注时「这一层有几块、一共多少面积」是判断有没有漏标的唯一客观口径，
 *      必须能在用例里锁住，不能靠肉眼看列表数头像；
 *   2. 面积口径要和地图上看到的形状一致（多边形 / 圆形 / 等宽带三种形态都换算成面），
 *      所以复用 drivable.ts 的 areaRing 与 polygonAreaM2，不另写一套面积算法。
 *
 * 统计范围：**所有区域**（含 hidden）。这是「标注清单」，不是「当前屏幕上画了几块」，
 * 把隐藏的算进来才看得出「标过但被关掉了」和「根本没标」的区别。
 */

import type { AreaType, GolfData, LayerLevel } from './types'
import { AREA_LEVEL, AREA_TYPE_KEYS, LEVEL_ORDER, boundsAreaM2 } from './types'
import { areaRing, polygonAreaM2 } from './drivable'

export interface TypeStat {
  type: AreaType
  /** 该类型的面数 */
  count: number
  /** 该类型的合计面积（平方米） */
  areaM2: number
}

export interface LevelStat {
  level: LayerLevel
  /** 本层的面数（L0 为取景框环数） */
  count: number
  /** 本层的合计面积（平方米） */
  areaM2: number
  /** 按类型细分（L0 为空：取景框不是一类地物） */
  types: TypeStat[]
}

/** 闭合环（polygonAreaM2 期望首尾相同，否则会漏算最后一条边） */
function closeRing(ring: [number, number][]): [number, number][] {
  if (!ring.length) return ring
  const f = ring[0]
  const l = ring[ring.length - 1]
  if (f[0] === l[0] && f[1] === l[1]) return ring
  return [...ring, [f[0], f[1]]]
}

/** 单个区域换算成面积（平方米）；形态不合法时记 0，不抛异常 */
export function areaShapeAreaM2(area: Parameters<typeof areaRing>[0]): number {
  const ring = areaRing(area)
  if (!ring || ring.length < 3) return 0
  return polygonAreaM2([closeRing(ring)])
}

/**
 * 按层级聚合当前球场。
 * 返回的顺序固定为 L0 → L1 → L2；每层内部按 AREA_TYPE_KEYS 的注册顺序排，
 * 保证「同一份数据每次渲染行序一致」，不会因为 Map 迭代顺序而跳动。
 */
export function levelStats(data: GolfData): LevelStat[] {
  const buckets = new Map<LayerLevel, Map<AreaType, TypeStat>>()
  for (const level of LEVEL_ORDER) buckets.set(level, new Map())

  for (const a of data.areas) {
    const level = AREA_LEVEL[a.type] ?? 2
    const bucket = buckets.get(level)!
    const prev = bucket.get(a.type) ?? { type: a.type, count: 0, areaM2: 0 }
    prev.count += 1
    prev.areaM2 += areaShapeAreaM2(a)
    bucket.set(a.type, prev)
  }

  const boundsRings = (data.bounds?.paths ?? []).filter((r) => r.length >= 3)
  const boundsStat: LevelStat = {
    level: 0,
    count: boundsRings.length,
    areaM2: boundsAreaM2(data.bounds),
    types: [],
  }

  return LEVEL_ORDER.map((level) => {
    if (level === 0) return boundsStat
    const bucket = buckets.get(level)!
    const types = AREA_TYPE_KEYS.filter((k) => bucket.has(k)).map((k) => bucket.get(k)!)
    return {
      level,
      count: types.reduce((s, t) => s + t.count, 0),
      areaM2: types.reduce((s, t) => s + t.areaM2, 0),
      types,
    }
  })
}
