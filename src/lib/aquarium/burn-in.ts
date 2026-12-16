/**
 * 防烧屏（burn-in）纯逻辑：像素位移 / 亮度呼吸 / HUD 淡出 / 屏保计时。
 *
 * 全部注入时钟（`nowMs`）与随机数（传入 `rng`），不读全局 `Date.now()`，
 * 这样单测能用「假时钟」跑到 10 分钟而不真的等 10 分钟。
 */

export interface BurnInState {
  /** 下一次整幅位移的时刻 */
  nextShiftAt: number
  /** 当前位移（-4..4 px） */
  offsetX: number
  offsetY: number
  /** 亮度呼吸相位（弧度） */
  breathPhase: number
  /** 最后一次交互时刻（喂食 / 点按 / 按键 / 旋屏） */
  lastInteractionAt: number
}

export interface BurnInOptions {
  /** 位移间隔范围（毫秒） */
  shiftMinMs?: number
  shiftMaxMs?: number
  /** 呼吸周期（毫秒） */
  breathPeriodMs?: number
  /** 无操作多久进屏保（毫秒） */
  screensaverAfterMs?: number
}

const DEFAULTS: Required<BurnInOptions> = {
  shiftMinMs: 30_000,
  shiftMaxMs: 90_000,
  breathPeriodMs: 15_000,
  screensaverAfterMs: 10 * 60_000,
}

/** 位移上限：OLED 上 4px 足够打散像素驻留，再多就会明显看出画面在动 */
export const MAX_SHIFT_PX = 4
export const BREATH_AMPLITUDE = 0.03
export const SCREENSAVER_BRIGHTNESS = 0.3
export const SCREENSAVER_SPEED = 0.3

export function createBurnInState(nowMs: number, rng: () => number = Math.random, options: BurnInOptions = {}): BurnInState {
  const opts = { ...DEFAULTS, ...options }
  return {
    nextShiftAt: nowMs + opts.shiftMinMs + rng() * (opts.shiftMaxMs - opts.shiftMinMs),
    offsetX: 0,
    offsetY: 0,
    breathPhase: rng() * Math.PI * 2,
    lastInteractionAt: nowMs,
  }
}

/** 一次位移量：±1..4 px，且绝不越界 */
export function pickShift(rng: () => number): { x: number; y: number } {
  const magnitudeX = 1 + Math.floor(rng() * MAX_SHIFT_PX)
  const magnitudeY = 1 + Math.floor(rng() * MAX_SHIFT_PX)
  return {
    x: (rng() < 0.5 ? -1 : 1) * magnitudeX,
    y: (rng() < 0.5 ? -1 : 1) * magnitudeY,
  }
}

export interface BurnInTick {
  state: BurnInState
  /** 本次是否需要重绘（位移或呼吸相位变了才有意义重绘画面外层） */
  shifted: boolean
  offsetX: number
  offsetY: number
  /** 亮度倍率（0.97–1.03，屏保态再乘 0.3） */
  brightness: number
  screensaver: boolean
}

export function tickBurnIn(
  state: BurnInState,
  nowMs: number,
  rng: () => number = Math.random,
  options: BurnInOptions = {},
  reducedMotion = false,
): BurnInTick {
  const opts = { ...DEFAULTS, ...options }
  const screensaver = nowMs - state.lastInteractionAt >= opts.screensaverAfterMs
  let next = state
  let shifted = false

  // 屏保态不再位移（画面已经暗到 30%，继续动只会白耗电）；
  // reduced-motion 用户也完全不位移、不呼吸。
  if (!reducedMotion && !screensaver && nowMs >= state.nextShiftAt) {
    const shift = pickShift(rng)
    next = {
      ...next,
      offsetX: shift.x,
      offsetY: shift.y,
      nextShiftAt: nowMs + opts.shiftMinMs + rng() * (opts.shiftMaxMs - opts.shiftMinMs),
    }
    shifted = true
  }

  const breath = reducedMotion || screensaver
    ? 1
    : 1 + Math.sin((nowMs / opts.breathPeriodMs) * Math.PI * 2 + state.breathPhase) * BREATH_AMPLITUDE
  const brightness = screensaver ? SCREENSAVER_BRIGHTNESS : breath

  return { state: next, shifted, offsetX: next.offsetX, offsetY: next.offsetY, brightness, screensaver }
}

/** 任意交互重置屏保计时（喂食、点按、按键、旋屏都算） */
export function noteInteraction(state: BurnInState, nowMs: number): BurnInState {
  return { ...state, lastInteractionAt: nowMs }
}

/** 屏保态下鱼速倍率 */
export function speedScaleFor(screensaver: boolean): number {
  return screensaver ? SCREENSAVER_SPEED : 1
}
