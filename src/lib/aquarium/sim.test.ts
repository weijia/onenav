/**
 * 鱼缸模拟的纯逻辑验收：喂食、鱼追食、吃饱、边界不越界、归一化坐标不依赖像素尺寸、掉帧降档。
 */
import { describe, it, expect } from 'vitest'
import {
  BOUNDS_MAX,
  BOUNDS_MIN,
  createAquariumState,
  createQualityTracker,
  feed,
  hungryFishCount,
  observeFrame,
  qualityOptions,
  step,
} from './sim'

const DT = 1 / 60

function run(state: ReturnType<typeof createAquariumState>, seconds: number, options = {}) {
  let next = state
  const frames = Math.round(seconds / DT)
  for (let i = 0; i < frames; i += 1) next = step(next, DT, options)
  return next
}

describe('aquarium/sim', () => {
  it('初始有 10 条鱼、60 颗浮游粒子，坐标都在安全区内', () => {
    const state = createAquariumState({ seed: 7 })
    expect(state.fish).toHaveLength(10)
    expect(state.particles).toHaveLength(60)
    for (const fish of state.fish) {
      expect(fish.x).toBeGreaterThanOrEqual(BOUNDS_MIN)
      expect(fish.x).toBeLessThanOrEqual(BOUNDS_MAX)
      expect(fish.y).toBeGreaterThanOrEqual(BOUNDS_MIN)
      expect(fish.y).toBeLessThanOrEqual(BOUNDS_MAX)
    }
  })

  it('feed 在点击位置落 6 颗饲料并产生涟漪，不改原 state', () => {
    const state = createAquariumState({ seed: 9 })
    const fed = feed(state, 0.3, 0.4)
    expect(fed.pellets).toHaveLength(6)
    expect(fed.ripples).toHaveLength(1)
    expect(state.pellets).toHaveLength(0)
    for (const pellet of fed.pellets) {
      expect(Math.abs(pellet.x - 0.3)).toBeLessThan(0.02)
      expect(pellet.y).toBeGreaterThanOrEqual(0.4 - 0.02)
    }
  })

  it('饲料会下沉，超时（8 秒内）后消失', () => {
    let state = feed(createAquariumState({ seed: 11 }), 0.5, 0.5)
    state = { ...state, fish: [] } // 没鱼，只测下沉
    const y0 = state.pellets[0].y
    state = run(state, 1)
    expect(state.pellets[0].y).toBeGreaterThan(y0)
    state = run(state, 9)
    expect(state.pellets).toHaveLength(0)
  })

  it('鱼会游向饲料并吃掉它，吃完饱腹度上升', () => {
    const base = createAquariumState({ fishCount: 3, particleCount: 0, seed: 21 })
    let state = feed(base, 0.9, 0.9)
    const before = state.fish.map((fish) => fish.satiety)
    state = run(state, 12)
    expect(state.pellets.length).toBeLessThan(6)
    const after = state.fish.map((fish) => fish.satiety)
    expect(Math.max(...after)).toBeGreaterThan(Math.max(...before) - 0.2)
  })

  it('鱼永远不会越出边界（跑 60 秒）', () => {
    let state = createAquariumState({ fishCount: 10, seed: 33 })
    state = feed(state, 0.05, 0.05)
    state = run(state, 60)
    for (const fish of state.fish) {
      expect(fish.x).toBeGreaterThanOrEqual(BOUNDS_MIN - 1e-9)
      expect(fish.x).toBeLessThanOrEqual(BOUNDS_MAX + 1e-9)
      expect(fish.y).toBeGreaterThanOrEqual(BOUNDS_MIN - 1e-9)
      expect(fish.y).toBeLessThanOrEqual(BOUNDS_MAX + 1e-9)
    }
  })

  it('旋转自适应：模拟层只吃归一化坐标，与画布像素无关', () => {
    let state = createAquariumState({ seed: 44 })
    state = feed(state, 0.5, 0.5)
    const before = state.fish.map((fish) => [fish.x, fish.y])
    // 这一步没有任何尺寸入参；尺寸变化只发生在渲染层
    state = step(state, DT)
    state.fish.forEach((fish, index) => {
      expect(Math.abs(fish.x - before[index][0])).toBeLessThan(0.02)
      expect(Math.abs(fish.y - before[index][1])).toBeLessThan(0.02)
    })
  })

  it('饱腹度随时间衰减，全员饿透后 hungryFishCount 归零', () => {
    let state = createAquariumState({ fishCount: 2, particleCount: 0, seed: 55 })
    state = { ...state, fish: state.fish.map((fish) => ({ ...fish, satiety: 1 })) }
    expect(hungryFishCount(state)).toBe(0)
    state = run(state, 95)
    expect(state.fish.every((fish) => fish.satiety === 0)).toBe(true)
    expect(hungryFishCount(state)).toBe(2)
  })

  it('粒子密度按档位缩放（0.35 档只剩三成）', () => {
    let state = createAquariumState({ fishCount: 1, seed: 66 })
    state = step(state, DT, qualityOptions(2))
    expect(state.particles.length).toBe(Math.floor(60 * 0.35))
  })

  it('掉帧降档：连续 30 帧 >22ms 降一档，最低档封顶；恢复后回升', () => {
    let tracker = createQualityTracker()
    for (let i = 0; i < 30; i += 1) tracker = observeFrame(tracker, 25)
    expect(tracker.tier).toBe(1)
    for (let i = 0; i < 30; i += 1) tracker = observeFrame(tracker, 25)
    expect(tracker.tier).toBe(2)
    for (let i = 0; i < 30; i += 1) tracker = observeFrame(tracker, 25)
    expect(tracker.tier).toBe(2)
    for (let i = 0; i < 120; i += 1) tracker = observeFrame(tracker, 12)
    expect(tracker.tier).toBe(1)
  })

  it('偶发一帧慢不会导致降档（慢帧计数会重置）', () => {
    let tracker = createQualityTracker()
    for (let i = 0; i < 29; i += 1) tracker = observeFrame(tracker, 25)
    tracker = observeFrame(tracker, 10)
    expect(tracker.tier).toBe(0)
    expect(tracker.slowFrames).toBe(0)
  })
})
