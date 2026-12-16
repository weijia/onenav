/**
 * 防烧屏参数与屏保计时的验收：位移有界、呼吸幅度 / 周期、10 分钟进屏保、交互即恢复。
 */
import { describe, it, expect } from 'vitest'
import {
  BREATH_AMPLITUDE,
  HUD_OPACITY_MIN,
  MAX_SHIFT_PX,
  SCREENSAVER_BRIGHTNESS,
  createBurnInState,
  hudPresentation,
  noteInteraction,
  pickShift,
  speedScaleFor,
  tickBurnIn,
} from './burn-in'

const rngSeq = (values: number[]) => {
  let i = 0
  return () => {
    const v = values[i % values.length]
    i += 1
    return v
  }
}

describe('aquarium/burn-in', () => {
  it('pickShift 始终落在 ±1..4px 内', () => {
    const rng = rngSeq([0.99, 0.0, 0.5, 0.01])
    for (let i = 0; i < 200; i += 1) {
      const shift = pickShift(rng)
      expect(Math.abs(shift.x)).toBeGreaterThanOrEqual(1)
      expect(Math.abs(shift.x)).toBeLessThanOrEqual(MAX_SHIFT_PX)
      expect(Math.abs(shift.y)).toBeGreaterThanOrEqual(1)
      expect(Math.abs(shift.y)).toBeLessThanOrEqual(MAX_SHIFT_PX)
    }
  })

  it('30–90 秒之间才发生一次位移，且不连续抖', () => {
    const rng = rngSeq([0.5, 0.5, 0.5, 0.5, 0.5, 0.5])
    let state = createBurnInState(0, rng)
    const firstShiftAt = state.nextShiftAt
    expect(firstShiftAt).toBeGreaterThanOrEqual(30_000)
    expect(firstShiftAt).toBeLessThanOrEqual(90_000)

    const early = tickBurnIn(state, 10_000, rng)
    expect(early.shifted).toBe(false)

    const due = tickBurnIn(state, firstShiftAt + 1, rng)
    expect(due.shifted).toBe(true)
    expect(due.state.nextShiftAt).toBeGreaterThan(firstShiftAt + 29_000)
  })

  it('亮度呼吸幅度不超过 ±3%（周期 15s 时 3.75s 处最高、11.25s 处最低）', () => {
    const state = createBurnInState(0, () => 0)
    const high = tickBurnIn(state, 3_750)
    const low = tickBurnIn(state, 11_250)
    expect(high.brightness).toBeCloseTo(1 + BREATH_AMPLITUDE, 3)
    expect(low.brightness).toBeCloseTo(1 - BREATH_AMPLITUDE, 3)
  })

  it('无操作 10 分钟进屏保（亮度 0.3、鱼速 0.3x、不再位移）；触碰立即恢复', () => {
    const state = createBurnInState(0, () => 0.5)
    const idle = tickBurnIn(state, 10 * 60_000)
    expect(idle.screensaver).toBe(true)
    expect(idle.brightness).toBeCloseTo(SCREENSAVER_BRIGHTNESS, 5)
    expect(idle.shifted).toBe(false)
    expect(speedScaleFor(true)).toBeCloseTo(0.3, 5)

    const woken = tickBurnIn(noteInteraction(state, 10 * 60_000 + 1), 10 * 60_000 + 2)
    expect(woken.screensaver).toBe(false)
    expect(woken.brightness).toBeGreaterThan(SCREENSAVER_BRIGHTNESS)
    expect(speedScaleFor(false)).toBe(1)
  })

  it('prefers-reduced-motion 时不做位移也不做亮度呼吸', () => {
    const state = createBurnInState(0, () => 0.5)
    const reduced = tickBurnIn(state, 60_000, () => 0.5, {}, true)
    expect(reduced.shifted).toBe(false)
    expect(reduced.brightness).toBe(1)
  })

  it('HUD 跟画面共用同一套位移（不再钉死在同一像素）', () => {
    const state = { ...createBurnInState(0, () => 0.5), offsetX: -3, offsetY: 2, nextShiftAt: 10 * 60_000 }
    const tick = tickBurnIn(state, 60_000, () => 0.5)
    expect(tick.offsetX).toBe(-3)
    expect(tick.offsetY).toBe(2)
    expect(hudPresentation(tick).transform).toBe('translate3d(-3px, 2px, 0)')
  })

  it('HUD 不透明度跟着呼吸在 0.85–1 之间，屏保态压到 0', () => {
    const state = createBurnInState(0, () => 0)
    const high = hudPresentation(tickBurnIn(state, 3_750))
    const low = hudPresentation(tickBurnIn(state, 11_250))
    expect(high.opacity).toBeCloseTo(1, 2)
    expect(low.opacity).toBeCloseTo(HUD_OPACITY_MIN, 2)
    expect(hudPresentation(tickBurnIn(state, 10 * 60_000)).opacity).toBe(0)
  })
})
