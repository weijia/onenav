import { describe, expect, it } from 'vitest'
import { computeAutoDrivable, areaRing, circleRing, polygonAreaM2 } from './drivable'
import type { AreaShape } from './types'

/**
 * 自动可行区（场地边界 − 禁入区）的用例。
 *
 * 背景：用户 2026-12-31 换思路——不再逐段描 2.5~3.5 米宽的球车道（截图上只有 5~7 像素，
 * 连续两次取点取到修剪线上），改成「把禁区圈出来，剩下的就是可行区」，并且宁可多圈禁区。
 * 这里锁住四件事：
 *  1. 差集真的把禁区挖掉了（面积按预期减少、洞里不再有点）；
 *  2. 禁区越出场地边界时不会把边界外的部分算进可行区；
 *  3. 多个场地边界、多个禁区能一次算完；
 *  4. hidden 的区域默认不参与（与图上看到的一致）。
 */
const SITE: [number, number][] = [
  [114.12, 22.489],
  [114.122, 22.489],
  [114.122, 22.491],
  [114.12, 22.491],
  [114.12, 22.489],
]

function makeArea(patch: Partial<AreaShape> & Pick<AreaShape, 'type'>): AreaShape {
  return {
    id: `${patch.type}_t`,
    kind: 'polygon',
    path: SITE,
    ...patch,
  } as AreaShape
}

/** 场地面积（约 200m × 222m，用极坐标近似算，只当作数量级参照） */
const SITE_AREA = polygonAreaM2([SITE])

describe('computeAutoDrivable 自动可行区', () => {
  it('没有场地边界时不产出可行区', () => {
    const r = computeAutoDrivable([makeArea({ type: 'green' })])
    expect(r.parts).toHaveLength(0)
    expect(r.siteCount).toBe(0)
  })

  it('有场地边界、没有禁区时，可行区 = 整个场地', () => {
    const r = computeAutoDrivable([makeArea({ type: 'site', path: SITE })])
    expect(r.siteCount).toBe(1)
    expect(r.forbiddenCount).toBe(0)
    expect(r.parts).toHaveLength(1)
    expect(r.areaM2).toBeGreaterThan(SITE_AREA * 0.98)
    expect(r.areaM2).toBeLessThan(SITE_AREA * 1.02)
  })

  it('挖掉一个中心方洞：面积减少且出现两个环（外环 + 洞）', () => {
    const hole: [number, number][] = [
      [114.1206, 22.4896],
      [114.1214, 22.4896],
      [114.1214, 22.4904],
      [114.1206, 22.4904],
      [114.1206, 22.4896],
    ]
    const r = computeAutoDrivable([
      makeArea({ type: 'site', path: SITE }),
      makeArea({ type: 'green', path: hole }),
    ])
    expect(r.forbiddenCount).toBe(1)
    expect(r.parts).toHaveLength(1)
    expect(r.parts[0]).toHaveLength(2) // 外环 + 洞
    const holeArea = polygonAreaM2([hole])
    expect(r.areaM2).toBeCloseTo(SITE_AREA - holeArea, -1)
  })

  it('禁区越出场地边界时，只按边界内的部分相减（不会把外面算进来）', () => {
    // 一半在外面的禁区
    const half: [number, number][] = [
      [114.1218, 22.4898],
      [114.123, 22.4898],
      [114.123, 22.4902],
      [114.1218, 22.4902],
      [114.1218, 22.4898],
    ]
    const r = computeAutoDrivable([
      makeArea({ type: 'site', path: SITE }),
      makeArea({ type: 'water', path: half }),
    ])
    expect(r.areaM2).toBeLessThan(SITE_AREA)
    expect(r.areaM2).toBeGreaterThan(SITE_AREA * 0.8)
    // 结果不得越界：所有输出点都要在场地范围内（含极小容差）
    for (const poly of r.parts) {
      for (const ring of poly) {
        for (const [lng, lat] of ring) {
          expect(lng).toBeGreaterThanOrEqual(114.12 - 1e-9)
          expect(lng).toBeLessThanOrEqual(114.122 + 1e-9)
          expect(lat).toBeGreaterThanOrEqual(22.489 - 1e-9)
          expect(lat).toBeLessThanOrEqual(22.491 + 1e-9)
        }
      }
    }
  })

  it('多个禁入面按语义类型统一相减（果岭/沙坑/水域都是 forbidden）', () => {
    const a: [number, number][] = [
      [114.1202, 22.4892],
      [114.1206, 22.4892],
      [114.1206, 22.4896],
      [114.1202, 22.4896],
      [114.1202, 22.4892],
    ]
    const r = computeAutoDrivable([
      makeArea({ type: 'site', path: SITE }),
      makeArea({ type: 'green', path: a, id: 'g1' }),
      makeArea({ type: 'bunker', path: a, id: 'b1' }),
      makeArea({ type: 'water', path: a, id: 'w1' }),
      // neutral 类型不参与相减
      makeArea({ type: 'fairway', path: a, id: 'f1' }),
    ])
    expect(r.forbiddenCount).toBe(3)
    expect(r.areaM2).toBeCloseTo(SITE_AREA - polygonAreaM2([a]), -1)
  })

  it('hidden 的禁区默认不参与（与图上看到的一致），includeHidden 时参与', () => {
    const hole: [number, number][] = [
      [114.1206, 22.4896],
      [114.1214, 22.4896],
      [114.1214, 22.4904],
      [114.1206, 22.4904],
      [114.1206, 22.4896],
    ]
    const areas = [
      makeArea({ type: 'site', path: SITE }),
      makeArea({ type: 'green', path: hole, hidden: true }),
    ]
    expect(computeAutoDrivable(areas).forbiddenCount).toBe(0)
    expect(computeAutoDrivable(areas, { includeHidden: true }).forbiddenCount).toBe(1)
  })

  it('等宽带与圆形禁区也能参与相减', () => {
    const band: AreaShape = {
      id: 'ct',
      type: 'cartway',
      kind: 'band',
      width: 3,
      path: [
        [114.1203, 22.4895],
        [114.1218, 22.4897],
      ],
    }
    // cartway 是 drivable，不参与相减；换成 forbidden 的 closed 才是禁区
    const closedBand: AreaShape = { ...band, id: 'cl', type: 'closed' }
    const r1 = computeAutoDrivable([makeArea({ type: 'site', path: SITE }), band])
    expect(r1.forbiddenCount).toBe(0)
    const r2 = computeAutoDrivable([makeArea({ type: 'site', path: SITE }), closedBand])
    expect(r2.forbiddenCount).toBe(1)
    expect(r2.areaM2).toBeLessThan(SITE_AREA)

    const circle: AreaShape = { id: 'c1', type: 'water', kind: 'circle', center: [114.121, 22.49], radius: 20 }
    const r3 = computeAutoDrivable([makeArea({ type: 'site', path: SITE }), circle])
    expect(r3.forbiddenCount).toBe(1)
    const expectCircle = Math.PI * 20 * 20
    // 32 边形比真圆略小（面积约 99.7%），用 1% 的相对容差即可
    expect(Math.abs(r3.areaM2 - (SITE_AREA - expectCircle))).toBeLessThan(expectCircle * 0.01)
  })
})

describe('areaRing 形态归一', () => {
  it('多边形直接返回；点不足 3 个返回 null', () => {
    expect(areaRing(makeArea({ type: 'green' }))).toHaveLength(SITE.length)
    expect(areaRing(makeArea({ type: 'green', path: [[114.12, 22.489], [114.121, 22.4899]] }))).toBeNull()
  })

  it('圆形转 32 边形且闭合', () => {
    const ring = circleRing([114.121, 22.49], 10)
    expect(ring).toHaveLength(33)
    expect(ring[0]).toEqual(ring[ring.length - 1])
  })
})
