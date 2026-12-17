import { describe, expect, it } from 'vitest'
import {
  DRIFT_MAX_MS,
  DRIFT_MAX_PX,
  DRIFT_MIN_MS,
  driftTransform,
  nextDriftDelay,
  pickDriftOffset,
  shouldDrift,
} from './burn-in-drift'

/** 顺序消耗一组固定随机数，方便断言边界 */
function seq(values: number[]): () => number {
  let i = 0
  return () => values[i++ % values.length]
}

describe('pickDriftOffset', () => {
  it('幅度落在 ±1..maxPx 且绝不为 0 向量', () => {
    const rng = seq([0, 0.5, 0.1, 0.9, 0.99, 0.02])
    for (let i = 0; i < 40; i++) {
      const { x, y } = pickDriftOffset(rng, DRIFT_MAX_PX)
      expect(Math.abs(x)).toBeGreaterThanOrEqual(1)
      expect(Math.abs(x)).toBeLessThanOrEqual(DRIFT_MAX_PX)
      expect(Math.abs(y)).toBeGreaterThanOrEqual(1)
      expect(Math.abs(y)).toBeLessThanOrEqual(DRIFT_MAX_PX)
      expect(x !== 0 || y !== 0).toBe(true)
    }
  })

  it('maxPx < 1 时按下限 1 处理，不会出现 0', () => {
    const { x, y } = pickDriftOffset(seq([0.3]), 0)
    expect(Math.abs(x)).toBe(1)
    expect(Math.abs(y)).toBe(1)
  })
})

describe('nextDriftDelay', () => {
  it('落在 60–120 秒区间', () => {
    expect(nextDriftDelay(seq([0]))).toBe(DRIFT_MIN_MS)
    expect(nextDriftDelay(seq([0.999999]))).toBeLessThanOrEqual(DRIFT_MAX_MS)
    expect(nextDriftDelay(seq([0.5]))).toBe(Math.round((DRIFT_MIN_MS + DRIFT_MAX_MS) / 2))
  })

  it('min/max 传反了也不会返回负数', () => {
    expect(nextDriftDelay(seq([0]), DRIFT_MAX_MS, DRIFT_MIN_MS)).toBe(DRIFT_MIN_MS)
  })
})

describe('shouldDrift', () => {
  it('reduced-motion 或后台页面都停', () => {
    expect(shouldDrift(false, false)).toBe(true)
    expect(shouldDrift(true, false)).toBe(false)
    expect(shouldDrift(false, true)).toBe(false)
  })
})

describe('driftTransform', () => {
  it('输出 translate3d，0,0 也合法', () => {
    expect(driftTransform({ x: 0, y: 0 })).toBe('translate3d(0px, 0px, 0)')
    expect(driftTransform({ x: -2, y: 1 })).toBe('translate3d(-2px, 1px, 0)')
  })
})
