import { describe, expect, it } from 'vitest'
import { computeAutoDrivable, areaRing, circleRing, polygonAreaM2 } from './drivable'
import type { AreaShape, CourseBounds } from './types'

/**
 * 自动可行区（取景框 − 禁入区）的用例。
 *
 * 背景：用户 2026-12-31 换思路——不再逐段描 2.5~3.5 米宽的球车道（截图上只有 5~7 像素，
 * 连续两次取点取到修剪线上），改成「把禁区圈出来，剩下的就是可行区」，并且宁可多圈禁区。
 * 同一天用户又纠正了取景框语义：球场边界只是「在哪个范围内标定」的容器，
 * 不是和树林并列的要素，因此它落在 course 级 `bounds` 上，不进 areas。
 * 这里锁住五件事：
 *  1. 差集真的把禁区挖掉了（面积按预期减少、洞里不再有点）；
 *  2. 禁区越出取景框时不会把框外的部分算进可行区；
 *  3. 多个环的取景框、多个禁区能一次算完；
 *  4. hidden 的区域默认不参与（与图上看到的一致）；
 *  5. 取景框不再从 areas 里取（写成 area 的旧文档会被忽略，只剩兼容兜底）。
 */
const SITE: [number, number][] = [
  [114.12, 22.489],
  [114.122, 22.489],
  [114.122, 22.491],
  [114.12, 22.491],
  [114.12, 22.489],
]

const BOUNDS: CourseBounds = { paths: [SITE] }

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
  it('没有取景框时不产出可行区', () => {
    const r = computeAutoDrivable([makeArea({ type: 'green' })])
    expect(r.parts).toHaveLength(0)
    expect(r.boundsCount).toBe(0)
    expect(r.areaM2).toBe(0)
  })

  it('老文档把边界留在 areas（type=site）时，仍按取景框兜底识别', () => {
    // 迁移会把 site 搬进 bounds；这里模拟「库里还没跑迁移」的中间态，
    // 兜底逻辑保证可行区面板不会因为迁移时序而先炸成 0。
    const legacy = { ...makeArea({ type: 'green' }), type: 'site' as unknown as AreaShape['type'] }
    const r = computeAutoDrivable([legacy], {})
    expect(r.boundsCount).toBe(1)
    expect(r.parts).toHaveLength(1)
    // 一旦有了真取景框，areas 里的 site 就不再被当取景框
    const r2 = computeAutoDrivable([legacy], { bounds: BOUNDS })
    expect(r2.boundsCount).toBe(1)
  })

  it('有取景框、没有禁区时，可行区 = 整个取景框', () => {
    const r = computeAutoDrivable([], { bounds: BOUNDS })
    expect(r.boundsCount).toBe(1)
    expect(r.forbiddenCount).toBe(0)
    expect(r.parts).toHaveLength(1)
    expect(r.areaM2).toBeGreaterThan(SITE_AREA * 0.98)
    expect(r.areaM2).toBeLessThan(SITE_AREA * 1.02)
  })

  it('多环取景框按环数计数（如被道路切开的两块）', () => {
    const second: [number, number][] = [
      [114.124, 22.489],
      [114.125, 22.489],
      [114.125, 22.49],
      [114.124, 22.49],
      [114.124, 22.489],
    ]
    const r = computeAutoDrivable([], { bounds: { paths: [SITE, second] } })
    expect(r.boundsCount).toBe(2)
    expect(r.parts.length).toBeGreaterThanOrEqual(1)
  })

  it('挖掉一个中心方洞：面积减少且出现两个环（外环 + 洞）', () => {
    const hole: [number, number][] = [
      [114.1206, 22.4896],
      [114.1214, 22.4896],
      [114.1214, 22.4904],
      [114.1206, 22.4904],
      [114.1206, 22.4896],
    ]
    const r = computeAutoDrivable([makeArea({ type: 'green', path: hole })], { bounds: BOUNDS })
    expect(r.forbiddenCount).toBe(1)
    expect(r.parts).toHaveLength(1)
    expect(r.parts[0]).toHaveLength(2) // 外环 + 洞
    const holeArea = polygonAreaM2([hole])
    expect(r.areaM2).toBeCloseTo(SITE_AREA - holeArea, -1)
  })

  it('禁区越出取景框时，只按框内的部分相减（不会把外面算进来）', () => {
    // 一半在外面的禁区
    const half: [number, number][] = [
      [114.1218, 22.4898],
      [114.123, 22.4898],
      [114.123, 22.4902],
      [114.1218, 22.4902],
      [114.1218, 22.4898],
    ]
    const r = computeAutoDrivable([makeArea({ type: 'water', path: half })], { bounds: BOUNDS })
    expect(r.areaM2).toBeLessThan(SITE_AREA)
    expect(r.areaM2).toBeGreaterThan(SITE_AREA * 0.8)
    // 结果不得越界：所有输出点都要在取景框范围内（含极小容差）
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

  it('整个画到取景框外的禁区不计入「参与相减」，避免界面数字对不上', () => {
    const outside: [number, number][] = [
      [114.13, 22.5],
      [114.131, 22.5],
      [114.131, 22.501],
      [114.13, 22.501],
      [114.13, 22.5],
    ]
    const half: [number, number][] = [
      [114.1218, 22.4898],
      [114.123, 22.4898],
      [114.123, 22.4902],
      [114.1218, 22.4902],
      [114.1218, 22.4898],
    ]
    const r = computeAutoDrivable(
      [makeArea({ type: 'bunker', path: outside }), makeArea({ type: 'water', path: half })],
      { bounds: BOUNDS },
    )
    expect(r.forbiddenCount).toBe(2) // 交代了形状的禁入面
    expect(r.effectiveForbiddenCount).toBe(1) // 真正与取景框有交集的
  })

  it('多个禁入面按语义类型统一相减（果岭/沙坑/水域都是 forbidden）', () => {
    const a: [number, number][] = [
      [114.1202, 22.4892],
      [114.1206, 22.4892],
      [114.1206, 22.4896],
      [114.1202, 22.4896],
      [114.1202, 22.4892],
    ]
    const r = computeAutoDrivable(
      [
        makeArea({ type: 'green', path: a, id: 'g1' }),
        makeArea({ type: 'bunker', path: a, id: 'b1' }),
        makeArea({ type: 'water', path: a, id: 'w1' }),
        // neutral 类型不参与相减
        makeArea({ type: 'fairway', path: a, id: 'f1' }),
      ],
      { bounds: BOUNDS },
    )
    expect(r.forbiddenCount).toBe(3)
    expect(r.areaM2).toBeCloseTo(SITE_AREA - polygonAreaM2([a]), -1)
  })

  it('「单独隐藏」不影响通行口径：hidden 的禁区默认照样相减，只有显式 includeHidden:false 才排除', () => {
    const hole: [number, number][] = [
      [114.1206, 22.4896],
      [114.1214, 22.4896],
      [114.1214, 22.4904],
      [114.1206, 22.4904],
      [114.1206, 22.4896],
    ]
    const areas = [makeArea({ type: 'green', path: hole, hidden: true })]
    // 默认口径：藏起来只是不画，禁区还是禁区，可行区不能因此变大
    const def = computeAutoDrivable(areas, { bounds: BOUNDS })
    expect(def.forbiddenCount).toBe(1)
    expect(def.areaM2).toBeLessThan(SITE_AREA)
    // 只有「按屏幕上看到的东西推演」时才排除
    expect(computeAutoDrivable(areas, { bounds: BOUNDS, includeHidden: false }).forbiddenCount).toBe(0)
    expect(
      computeAutoDrivable(areas, { bounds: BOUNDS, includeHidden: false }).areaM2,
    ).toBeCloseTo(SITE_AREA, -1)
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
    const r1 = computeAutoDrivable([band], { bounds: BOUNDS })
    expect(r1.forbiddenCount).toBe(0)
    const r2 = computeAutoDrivable([closedBand], { bounds: BOUNDS })
    expect(r2.forbiddenCount).toBe(1)
    expect(r2.areaM2).toBeLessThan(SITE_AREA)

    const circle: AreaShape = { id: 'c1', type: 'water', kind: 'circle', center: [114.121, 22.49], radius: 20 }
    const r3 = computeAutoDrivable([circle], { bounds: BOUNDS })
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
