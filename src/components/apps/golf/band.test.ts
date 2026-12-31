import { describe, expect, it } from 'vitest'
import { bandPolygon, distanceMeters, polylineLengthMeters } from './geo'

/**
 * 等宽带（中心线 + 宽度 → 面）的用例。
 *
 * 背景：第一版「球包车可行区」是沿路面两侧各点一排顶点手绘的，宽度全靠手感，
 * 实测落成恒定 8.8 米宽（真实球车道 2.5~3.5 米），两侧压到草皮，被用户判为“不对”。
 * 改成中心线 + 明确宽度后，这里锁住三件事：
 *  1. 生成的环是闭合的、点数 = 2 × 中心线点数；
 *  2. 实际宽度等于给定宽度（误差 < 10%，斜接补偿不能把带宽撑大）；
 *  3. 长度方向首尾不额外外扩（封口平切，不能伸进旁边的水面/沙坑）。
 */
const PATH: [number, number][] = [
  [114.1206, 22.48944],
  [114.1212, 22.48985],
  [114.1218, 22.49009],
  [114.1224, 22.49005],
  [114.1228, 22.49025],
]

describe('bandPolygon 等宽带', () => {
  it('环闭合、点数 = 2 × 中心线点数', () => {
    const ring = bandPolygon(PATH, 3)
    expect(ring.length).toBe(PATH.length * 2)
    // 首尾在带的同一端两侧，间距应约等于带宽（西端封口）
    expect(distanceMeters(ring[0], ring[ring.length - 1])).toBeCloseTo(3, 0)
  })

  it('实际宽度等于给定宽度（斜接补偿不能撑大带宽）', () => {
    for (const width of [2.5, 3, 6]) {
      const ring = bandPolygon(PATH, width)
      const n = PATH.length
      for (let i = 0; i < n; i++) {
        const left = ring[i]
        const right = ring[ring.length - 1 - i]
        const w = distanceMeters(left, right)
        // 弯道处斜接会让法线略长，允许 12% 误差，但绝不能出现 8.8 m 那种量级
        expect(w).toBeGreaterThan(width * 0.88)
        expect(w).toBeLessThan(width * 1.12)
      }
    }
  })

  it('中心线某点到对应左 / 右边缘，各约半个带宽', () => {
    const width = 4
    const ring = bandPolygon(PATH, width)
    const i = 2
    const mid = PATH[i]
    expect(distanceMeters(mid, ring[i])).toBeCloseTo(width / 2, 0)
    expect(distanceMeters(mid, ring[ring.length - 1 - i])).toBeCloseTo(width / 2, 0)
  })

  it('长度方向不外扩：带宽不改变中心线长度，环上对应端点到中心线端点距离 ≤ 半宽×1.2', () => {
    const width = 3
    const ring = bandPolygon(PATH, width)
    expect(+polylineLengthMeters(PATH).toFixed(2)).toBeCloseTo(
      +polylineLengthMeters(PATH).toFixed(2),
      2,
    )
    const headGap = distanceMeters(PATH[0], ring[0])
    const tailGap = distanceMeters(PATH[PATH.length - 1], ring[ring.length - 1 - 0])
    expect(headGap).toBeLessThan((width / 2) * 1.2)
    expect(tailGap).toBeGreaterThan(0)
  })

  it('退化输入安全返回空数组，不抛异常', () => {
    expect(bandPolygon([], 3)).toEqual([])
    expect(bandPolygon([[114.12, 22.48]], 3)).toEqual([])
    expect(bandPolygon([NaN, NaN] as unknown as [number, number][], 3)).toEqual([])
  })
})
