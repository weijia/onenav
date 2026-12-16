/**
 * 赛博鱼缸：鱼群 / 饲料 / 浮游粒子的纯逻辑模拟。
 *
 * 设计约束（这是本应用能在中端手机上常亮长跑的关键）：
 * - 坐标一律**归一化**（0–1），与画布像素尺寸无关：旋屏只改画布大小，鱼不会跳变；
 * - 时间只通过入参 `dt`（秒）推进，不读 `Date.now()`/`performance`，因此可确定性测试；
 * - 随机数走可播种的 mulberry32，测试可复现；
 * - 掉帧降级用「连续慢帧计数」而不是瞬时帧率，避免偶发一帧导致档位抖动。
 */

export interface Fish {
  /** 归一化位置 0–1 */
  x: number
  y: number
  /** 归一化速度（每秒） */
  vx: number
  vy: number
  /** 霓虹色相 0–360 */
  hue: number
  /** 体型（归一化） */
  size: number
  /** 饱腹度 0–1，吃一口 +1，随时间衰减 */
  satiety: number
  /** 尾鳍相位 */
  phase: number
  /** 巡航速度上限（归一化/秒） */
  speed: number
}

export interface Pellet {
  id: number
  x: number
  y: number
  /** 下沉速度（归一化/秒） */
  vy: number
  ttl: number
}

export interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  hue: number
  life: number
}

export interface Ripple {
  x: number
  y: number
  life: number
  hue: number
}

export interface AquariumState {
  fish: Fish[]
  pellets: Pellet[]
  particles: Particle[]
  ripples: Ripple[]
  nextPelletId: number
  /** deterministic rng 的内部状态 */
  seed: number
}

export interface StepOptions {
  /** 粒子密度系数（0.4 = 降档），只影响视觉，不改鱼逻辑 */
  particleScale?: number
  /** 鱼速倍率：屏保态 0.3 */
  speedScale?: number
}

export const BOUNDS_MIN = 0.03
export const BOUNDS_MAX = 0.97
const SATIETY_DECAY_PER_SEC = 1 / 90 // 90 秒饿透
const SATIETY_HUNGRY_THRESHOLD = 0.35

/** mulberry32：小、快、可播种，测试可复现 */
export function nextRandom(seed: number): { value: number; seed: number } {
  let s = (seed + 0x6d2b79f5) >>> 0
  let t = s
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296
  s >>>= 0
  return { value, seed: s }
}

export function createAquariumState(options: { fishCount?: number; particleCount?: number; seed?: number } = {}): AquariumState {
  const fishCount = options.fishCount ?? 10
  const particleCount = options.particleCount ?? 60
  let seed = (options.seed ?? 20261215) >>> 0
  const rand = (): number => {
    const r = nextRandom(seed)
    seed = r.seed
    return r.value
  }
  const fish: Fish[] = []
  for (let i = 0; i < fishCount; i += 1) {
    const hue = 170 + rand() * 110 // 青→蓝→紫的赛博色带
    fish.push({
      x: BOUNDS_MIN + rand() * (BOUNDS_MAX - BOUNDS_MIN),
      y: BOUNDS_MIN + rand() * (BOUNDS_MAX - BOUNDS_MIN),
      vx: (rand() - 0.5) * 0.06,
      vy: (rand() - 0.5) * 0.04,
      hue,
      size: 0.022 + rand() * 0.014,
      satiety: rand(),
      phase: rand() * Math.PI * 2,
      speed: 0.055 + rand() * 0.03,
    })
  }
  const particles: Particle[] = []
  for (let i = 0; i < particleCount; i += 1) {
    particles.push({
      x: rand(),
      y: rand(),
      vx: (rand() - 0.5) * 0.01,
      vy: (rand() - 0.5) * 0.01,
      hue: 160 + rand() * 120,
      life: rand(),
    })
  }
  return { fish, pellets: [], particles, ripples: [], nextPelletId: 1, seed }
}

/**
 * 撒饲料：点哪里在哪里落 6 颗，带一点点随机散开。
 * 返回新的 state（不改入参，方便测试与 React 快照对比）。
 */
export function feed(state: AquariumState, x: number, y: number, count = 6): AquariumState {
  const cx = clamp01(x)
  const cy = clamp01(y)
  let seed = state.seed
  const rand = (): number => {
    const r = nextRandom(seed)
    seed = r.seed
    return r.value
  }
  const pellets = state.pellets.slice()
  let nextId = state.nextPelletId
  for (let i = 0; i < count; i += 1) {
    const angle = rand() * Math.PI * 2
    const radius = rand() * 0.01
    pellets.push({
      id: nextId,
      x: clamp01(cx + Math.cos(angle) * radius),
      y: clamp01(cy + Math.sin(angle) * radius),
      vy: 0.012 + rand() * 0.01,
      ttl: 6 + rand() * 2,
    })
    nextId += 1
  }
  const ripples = state.ripples.slice()
  ripples.push({ x: cx, y: cy, life: 1, hue: 190 + rand() * 40 })
  return { ...state, pellets, ripples: ripples.slice(-6), nextPelletId: nextId, seed }
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

/**
 * 推进一帧。boids（分离 / 对齐 / 聚合）+ 追食 + 边界软反弹 + 饱腹衰减。
 * `dt` 会被夹在 [0, 0.1]，避免后台标签页回来时一帧跳很远。
 */
export function step(state: AquariumState, dtSeconds: number, options: StepOptions = {}): AquariumState {
  const dt = Math.min(Math.max(dtSeconds, 0), 0.1)
  if (dt === 0) return state
  const particleScale = options.particleScale ?? 1
  const speedScale = options.speedScale ?? 1
  let seed = state.seed
  const rand = (): number => {
    const r = nextRandom(seed)
    seed = r.seed
    return r.value
  }

  // ---- 饲料：先下沉，超时或被吃消失 ----
  const pellets: Pellet[] = []
  for (const pellet of state.pellets) {
    const nextY = pellet.y + pellet.vy * dt
    const nextTtl = pellet.ttl - dt
    if (nextTtl <= 0 || nextY > BOUNDS_MAX + 0.02) continue
    pellets.push({ ...pellet, y: nextY, ttl: nextTtl })
  }

  // ---- 鱼：boids + 追食 ----
  const fish: Fish[] = state.fish.map((self) => {
    let ax = 0
    let ay = 0
    let alignX = 0
    let alignY = 0
    let cohesionX = 0
    let cohesionY = 0
    let neighbours = 0

    for (const other of state.fish) {
      if (other === self) continue
      const dx = other.x - self.x
      const dy = other.y - self.y
      const dist = Math.hypot(dx, dy)
      if (dist === 0) continue
      if (dist < 0.12) {
        // 分离：太近就被推开
        ax -= dx / dist / dist / 400
        ay -= dy / dist / dist / 400
      }
      if (dist < 0.3) {
        alignX += other.vx
        alignY += other.vy
        cohesionX += dx
        cohesionY += dy
        neighbours += 1
      }
    }
    if (neighbours > 0) {
      ax += (alignX / neighbours - self.vx) * 0.9
      ay += (alignY / neighbours - self.vy) * 0.9
      ax += cohesionX / neighbours * 3
      ay += cohesionY / neighbours * 3
    }

    // 追最近的一颗饲料；越饿越积极，吃饱后兴趣下降
    const hunger = 1 - self.satiety
    if (hunger > 0.05 && pellets.length > 0) {
      let best: Pellet | null = null
      let bestDist = Infinity
      for (const pellet of pellets) {
        const dist = Math.hypot(pellet.x - self.x, pellet.y - self.y)
        if (dist < bestDist) {
          bestDist = dist
          best = pellet
        }
      }
      if (best) {
        const pull = 0.16 * hunger * (1 - Math.min(bestDist, 1))
        ax += (best.x - self.x) * pull
        ay += (best.y - self.y) * pull
      }
    }

    let vx = self.vx + ax * dt
    let vy = self.vy + ay * dt
    const speedLimit = self.speed * speedScale
    const speed = Math.hypot(vx, vy)
    if (speed > speedLimit) {
      vx = (vx / speed) * speedLimit
      vy = (vy / speed) * speedLimit
    }
    // 加一点随机摆尾抖动，画面才不呆
    vx += (rand() - 0.5) * 0.0012
    vy += (rand() - 0.5) * 0.0012

    let x = self.x + vx * dt
    let y = self.y + vy * dt
    // 边界软反弹
    if (x < BOUNDS_MIN) {
      x = BOUNDS_MIN
      vx = Math.abs(vx)
    } else if (x > BOUNDS_MAX) {
      x = BOUNDS_MAX
      vx = -Math.abs(vx)
    }
    if (y < BOUNDS_MIN) {
      y = BOUNDS_MIN
      vy = Math.abs(vy)
    } else if (y > BOUNDS_MAX) {
      y = BOUNDS_MAX
      vy = -Math.abs(vy)
    }

    const satiety = Math.max(0, self.satiety - SATIETY_DECAY_PER_SEC * dt)
    return {
      ...self,
      x,
      y,
      vx,
      vy,
      satiety,
      phase: self.phase + dt * (2.4 + Math.hypot(vx, vy) * 30),
    }
  })

  // ---- 吃饲料：按鱼与饲料的距离判定，一口只吃一颗 ----
  const eaten = new Set<number>()
  let updatedFish = fish
  for (let index = 0; index < updatedFish.length; index += 1) {
    const self = updatedFish[index]
    if (self.satiety >= 1) continue
    for (const pellet of pellets) {
      if (eaten.has(pellet.id)) continue
      if (Math.hypot(pellet.x - self.x, pellet.y - self.y) < self.size / 2 + 0.012) {
        eaten.add(pellet.id)
        updatedFish = updatedFish.slice()
        updatedFish[index] = { ...self, satiety: Math.min(1, self.satiety + 1) }
        break
      }
    }
  }
  const remainingPellets = pellets.filter((pellet) => !eaten.has(pellet.id))

  // ---- 浮游粒子：漂移 + 循环 ----
  const targetParticles = Math.floor(state.particles.length * particleScale)
  const particles: Particle[] = []
  for (let i = 0; i < state.particles.length; i += 1) {
    const particle = state.particles[i]
    if (i >= targetParticles) break
    let x = particle.x + particle.vx * dt
    let y = particle.y + particle.vy * dt
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (y < 0) y += 1
    if (y > 1) y -= 1
    particles.push({ ...particle, x, y, life: (particle.life + dt * 0.05) % 1 })
  }

  const ripples = state.ripples
    .map((ripple) => ({ ...ripple, life: ripple.life - dt * 0.8 }))
    .filter((ripple) => ripple.life > 0)

  return {
    fish: updatedFish,
    pellets: remainingPellets,
    particles,
    ripples,
    nextPelletId: state.nextPelletId,
    seed,
  }
}

/** 喂食 HUD 用的「最饿的鱼」饱腹度，0 表示全员吃饱 */
export function hungerLevel(state: AquariumState): number {
  let maxHunger = 0
  for (const fish of state.fish) {
    maxHunger = Math.max(maxHunger, 1 - fish.satiety)
  }
  return maxHunger
}

/** 是否还有鱼想吃东西（决定「饿了 N 条」提示） */
export function hungryFishCount(state: AquariumState): number {
  return state.fish.filter((fish) => 1 - fish.satiety > SATIETY_HUNGRY_THRESHOLD).length
}

export type QualityTier = 0 | 1 | 2

export interface QualityTracker {
  tier: QualityTier
  slowFrames: number
  fastFrames: number
}

/** 掉帧降级：连续 30 帧 >22ms 降一档；连续 120 帧 <15ms 升一档；最低档不再降 */
export function createQualityTracker(): QualityTracker {
  return { tier: 0, slowFrames: 0, fastFrames: 0 }
}

export function observeFrame(tracker: QualityTracker, frameMs: number): QualityTracker {
  const slow = frameMs > 22
  const fast = frameMs < 15
  const slowFrames = slow ? tracker.slowFrames + 1 : 0
  const fastFrames = fast ? tracker.fastFrames + 1 : 0
  let tier = tracker.tier
  if (slowFrames >= 30 && tier < 2) {
    tier = (tier + 1) as QualityTier
  } else if (fastFrames >= 120 && tier > 0) {
    tier = (tier - 1) as QualityTier
  }
  return {
    tier,
    slowFrames: slowFrames >= 30 ? 0 : slowFrames,
    fastFrames: fastFrames >= 120 ? 0 : fastFrames,
  }
}

/** 档位 → 渲染参数：粒子密度与鱼速上限 */
export function qualityOptions(tier: QualityTier): Required<StepOptions> & { dprCap: number } {
  if (tier === 0) return { particleScale: 1, speedScale: 1, dprCap: 2 }
  if (tier === 1) return { particleScale: 0.6, speedScale: 0.9, dprCap: 1.5 }
  return { particleScale: 0.35, speedScale: 0.8, dprCap: 1.25 }
}
