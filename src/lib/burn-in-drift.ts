/**
 * 站内固定悬浮元素的慢速防烧屏漂移。
 *
 * 与鱼缸的 `lib/aquarium/burn-in.ts` 是两个量级：鱼缸是「挂机看几小时」的全屏画面，30–90 秒漂 1–4px；
 * 站内悬浮条是 UI 外壳，周期拉长到 60–120 秒、幅度压到 ±1–2px —— 眼睛几乎看不出在动，但同一块高对比
 * 文字不会连续几小时钉在同一批像素上。
 *
 * 纯函数 + 注入随机数，单测不需要等真实时间。
 */

/** 漂移间隔下限（毫秒） */
export const DRIFT_MIN_MS = 60_000
/** 漂移间隔上限（毫秒） */
export const DRIFT_MAX_MS = 120_000
/** 位移上限（px）：再大就能看出悬浮条在挪位置 */
export const DRIFT_MAX_PX = 2

export interface DriftOffset {
  x: number
  y: number
}

/** 一次漂移的偏移量：x / y 各自独立取 ±1..maxPx，不会同时为 0 */
export function pickDriftOffset(rng: () => number = Math.random, maxPx: number = DRIFT_MAX_PX): DriftOffset {
  const limit = Math.max(1, Math.floor(maxPx))
  const magnitudeX = 1 + Math.floor(rng() * limit)
  const magnitudeY = 1 + Math.floor(rng() * limit)
  return {
    x: (rng() < 0.5 ? -1 : 1) * magnitudeX,
    y: (rng() < 0.5 ? -1 : 1) * magnitudeY,
  }
}

/** 下一次漂移的等待时长：min..max 之间随机（毫秒） */
export function nextDriftDelay(
  rng: () => number = Math.random,
  minMs: number = DRIFT_MIN_MS,
  maxMs: number = DRIFT_MAX_MS,
): number {
  const lo = Math.min(minMs, maxMs)
  const hi = Math.max(minMs, maxMs)
  return Math.round(lo + rng() * (hi - lo))
}

/** reduced-motion 用户与后台页面完全不漂：前者是尊重偏好，后者是省电 */
export function shouldDrift(reducedMotion: boolean, hidden: boolean): boolean {
  return !reducedMotion && !hidden
}

/** 给 DOM 的 transform；用 translate3d 让它走合成层，不触发布局 */
export function driftTransform(offset: DriftOffset): string {
  return `translate3d(${offset.x}px, ${offset.y}px, 0)`
}
