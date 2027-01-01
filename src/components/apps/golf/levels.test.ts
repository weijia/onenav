import { describe, expect, it } from 'vitest'
import { areaShapeAreaM2, levelStats } from './levels'
import { AREA_TYPE_KEYS, createDefaultGolfData, type AreaShape, type GolfData } from './types'

/**
 * 逐层检查的统计口径用例。
 *
 * 背景：用户要求「按层级结构（球场 → 下一层）在地图上逐层检查标注」，
 * 判断「这一层有没有漏标」只能靠块数 + 面积这两个客观数，不能靠数头像。
 * 这里锁住四件事：
 *  1. 每类地物只归属一层（不重复计数，各层块数之和 = 区域总数）；
 *  2. 取景框算 L0，且以「环数」计数、面积与 boundsAreaM2 同源；
 *  3. 三种区域形态（多边形 / 圆形 / 等宽带）都换算成面参与面积；
 *  4. 行序固定按 AREA_TYPE_KEYS，不会随数据顺序跳动。
 */
const SQUARE: [number, number][] = [
  [114.12, 22.489],
  [114.122, 22.489],
  [114.122, 22.491],
  [114.12, 22.491],
]

function area(type: AreaShape['type'], patch: Partial<AreaShape> = {}): AreaShape {
  return { id: `a_${type}_${Math.random().toString(36).slice(2, 6)}`, type, kind: 'polygon', path: SQUARE, ...patch }
}

function data(areas: AreaShape[], extras: Partial<GolfData> = {}): GolfData {
  return { ...createDefaultGolfData(), areas, ...extras }
}

describe('levelStats 逐层统计', () => {
  it('树林/水域归 L1，沙坑/果岭/球车道归 L2，取景框单独算 L0', () => {
    const d = data(
      [
        area('woods'),
        area('woods'),
        area('water'),
        area('bunker'),
        area('green'),
        area('cartway', { kind: 'band', width: 3, path: [[114.1203, 22.4895], [114.1218, 22.4897]] }),
      ],
      { bounds: { paths: [SQUARE, SQUARE] } },
    )
    const [l0, l1, l2] = levelStats(d)
    expect(l0.level).toBe(0)
    expect(l0.count).toBe(2) // 环数
    expect(l0.types).toHaveLength(0) // 取景框不是一类地物
    // 层内行序 = 类型注册顺序（AREA_TYPE_KEYS），这里按注册顺序声明期望值
    const inOrder = (types: string[]) =>
      AREA_TYPE_KEYS.filter((k) => (types as readonly string[]).includes(k))
    expect(l1.types.map((t) => t.type)).toEqual(inOrder(['woods', 'water']))
    expect(l1.count).toBe(3)
    expect(l2.types.map((t) => t.type)).toEqual(inOrder(['bunker', 'green', 'cartway']))
    expect(l2.count).toBe(3)
    // 不重复计数：各层块数之和 = 区域总数
    expect(l1.count + l2.count).toBe(d.areas.length)
  })

  it('行序固定按 AREA_TYPE_KEYS，不随数据顺序变化', () => {
    const d1 = data([area('green'), area('bunker'), area('water')])
    const d2 = data([area('water'), area('bunker'), area('green')])
    const types1 = levelStats(d1).flatMap((l) => l.types.map((t) => t.type))
    const types2 = levelStats(d2).flatMap((l) => l.types.map((t) => t.type))
    expect(types1).toEqual(types2)
    const order = types1.map((t) => AREA_TYPE_KEYS.indexOf(t))
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('三种形态都换算成面积：多边形 ≈ 正方形、圆形 = πr²、等宽带 = 长×宽', () => {
    const poly = areaShapeAreaM2(area('woods'))
    // 200 m × 222 m 量级
    expect(poly).toBeGreaterThan(42000)
    expect(poly).toBeLessThan(46000)

    const circle = areaShapeAreaM2({ id: 'c', type: 'water', kind: 'circle', center: [114.121, 22.49], radius: 20 })
    expect(Math.abs(circle - Math.PI * 400)).toBeLessThan(Math.PI * 400 * 0.02)

    const band = areaShapeAreaM2({
      id: 'b',
      type: 'cartway',
      kind: 'band',
      width: 3,
      path: [
        [114.1203, 22.4895],
        [114.1218, 22.4897],
      ],
    })
    // 约 150 m 长、3 m 宽
    expect(band).toBeGreaterThan(400)
    expect(band).toBeLessThan(520)
  })

  it('隐藏的区域照算（这是标注清单，不是屏幕渲染数）', () => {
    const d = data([area('bunker'), area('bunker', { hidden: true })])
    const l2 = levelStats(d)[2]
    expect(l2.count).toBe(2)
  })
})
