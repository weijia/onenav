/**
 * 赛博鱼缸的 Canvas 绘制层：只吃「状态 + 画布尺寸」，不读 DOM、不持有 rAF。
 *
 * 约定：
 * - 传入的 ctx 已经按 DPR 缩放过（逻辑尺寸用 CSS 像素填）；这里不再处理 DPR；
 * - 坐标全是归一化 0–1，绘制时乘 `width` / `height`，所以旋屏只影响观感不影响模拟；
 * - 画面元素按顺序：水体渐变 → 光柱 → 浮游粒子 → 饲料 → 鱼 → 涟漪 → 扫描线。
 */

import type { AquariumState, Particle, Pellet, Fish } from './sim'

export interface RenderOptions {
  /** 亮度倍率（防烧屏呼吸 / 屏保 0.3） */
  brightness?: number
  /** 整个画面的位移（防烧屏像素漂移，单位 CSS 像素） */
  offsetX?: number
  offsetY?: number
  /** 时间（秒），用于扫描线与光柱动画 */
  time: number
  /** 关掉动态装饰（光柱 / 扫描线） */
  reducedMotion?: boolean
}

export function drawScene(
  ctx: CanvasRenderingContext2D,
  state: AquariumState,
  width: number,
  height: number,
  options: RenderOptions,
): void {
  const brightness = options.brightness ?? 1
  const ox = options.offsetX ?? 0
  const oy = options.offsetY ?? 0

  ctx.clearRect(0, 0, width, height)
  ctx.save()
  ctx.translate(ox, oy)

  const water = ctx.createRadialGradient(
    width * 0.5,
    height * 0.25,
    Math.min(width, height) * 0.1,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.8,
  )
  water.addColorStop(0, shade(0.06, brightness))
  water.addColorStop(0.45, shade(0.04, brightness))
  water.addColorStop(1, '#01060a')
  ctx.fillStyle = water
  ctx.fillRect(-8, -8, width + 16, height + 16)

  if (!options.reducedMotion) {
    for (let i = 0; i < 3; i += 1) {
      const cx = width * (0.2 + i * 0.3) + Math.sin(options.time * 0.3 + i) * width * 0.04
      const beam = ctx.createLinearGradient(cx, 0, cx + width * 0.08, height)
      beam.addColorStop(0, `hsla(${185 + i * 12}, 90%, 70%, ${0.06 * brightness})`)
      beam.addColorStop(1, 'hsla(200, 90%, 60%, 0)')
      ctx.fillStyle = beam
      ctx.beginPath()
      ctx.moveTo(cx - width * 0.03, 0)
      ctx.lineTo(cx + width * 0.11, 0)
      ctx.lineTo(cx + width * 0.22, height)
      ctx.lineTo(cx + width * 0.06, height)
      ctx.closePath()
      ctx.fill()
    }
  }

  for (const particle of state.particles) drawParticle(ctx, particle, width, height, brightness)
  for (const pellet of state.pellets) drawPellet(ctx, pellet, width, height, brightness)
  for (const fish of state.fish) drawFish(ctx, fish, width, height, brightness)

  for (const ripple of state.ripples) {
    const radius = (1 - ripple.life) * Math.min(width, height) * 0.08
    ctx.strokeStyle = `hsla(${ripple.hue}, 90%, 70%, ${ripple.life * 0.5 * brightness})`
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(ripple.x * width, ripple.y * height, radius, 0, Math.PI * 2)
    ctx.stroke()
  }

  if (!options.reducedMotion) {
    const y1 = ((options.time * 0.04) % 1) * height
    const y2 = ((options.time * 0.04 + 0.5) % 1) * height
    ctx.fillStyle = `hsla(190, 80%, 70%, ${0.03 * brightness})`
    ctx.fillRect(0, y1, width, 1)
    ctx.fillRect(0, y2, width, 1)
  }

  ctx.restore()
}

function drawFish(ctx: CanvasRenderingContext2D, fish: Fish, width: number, height: number, brightness: number): void {
  const size = fish.size * Math.min(width, height)
  const px = fish.x * width
  const py = fish.y * height
  const angle = Math.atan2(fish.vy, fish.vx === 0 && fish.vy === 0 ? 1 : fish.vx)
  const bodyLength = size
  const bodyHeight = size * 0.42
  const glow = `hsla(${fish.hue}, 95%, 65%, ${(0.55 + fish.satiety * 0.25) * brightness})`

  ctx.save()
  ctx.translate(px, py)
  ctx.rotate(angle)

  ctx.beginPath()
  ctx.ellipse(0, 0, bodyLength, bodyHeight, 0, 0, Math.PI * 2)
  ctx.fillStyle = `hsla(${fish.hue}, 85%, 55%, ${0.22 * brightness})`
  ctx.fill()
  ctx.strokeStyle = glow
  ctx.lineWidth = 1.2
  ctx.stroke()

  const tailWag = Math.sin(fish.phase) * bodyHeight * 0.6
  ctx.beginPath()
  ctx.moveTo(-bodyLength * 0.95, 0)
  ctx.lineTo(-bodyLength * 1.7, -bodyHeight * 0.55 + tailWag)
  ctx.lineTo(-bodyLength * 1.7, bodyHeight * 0.55 + tailWag)
  ctx.closePath()
  ctx.fillStyle = `hsla(${fish.hue + 10}, 90%, 60%, ${0.22 * brightness})`
  ctx.fill()
  ctx.strokeStyle = `hsla(${fish.hue + 10}, 95%, 65%, ${0.4 * brightness})`
  ctx.lineWidth = 1
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(bodyLength * 0.55, -bodyHeight * 0.15, bodyHeight * 0.16, 0, Math.PI * 2)
  ctx.fillStyle = `hsla(${fish.hue}, 100%, 92%, ${0.85 * brightness})`
  ctx.fill()

  ctx.restore()
}

function drawPellet(ctx: CanvasRenderingContext2D, pellet: Pellet, width: number, height: number, brightness: number): void {
  const x = pellet.x * width
  const y = pellet.y * height
  ctx.beginPath()
  ctx.arc(x, y, 2.2, 0, Math.PI * 2)
  ctx.fillStyle = `hsla(35, 100%, 65%, ${0.85 * brightness})`
  ctx.fill()
  ctx.beginPath()
  ctx.arc(x, y, 4.5, 0, Math.PI * 2)
  ctx.fillStyle = `hsla(35, 100%, 60%, ${0.12 * brightness})`
  ctx.fill()
}

function drawParticle(ctx: CanvasRenderingContext2D, particle: Particle, width: number, height: number, brightness: number): void {
  const alpha = 0.06 + 0.16 * Math.sin(particle.life * Math.PI * 2)
  ctx.beginPath()
  ctx.arc(particle.x * width, particle.y * height, 1.1, 0, Math.PI * 2)
  ctx.fillStyle = `hsla(${particle.hue}, 90%, 75%, ${Math.max(0, alpha) * brightness})`
  ctx.fill()
}

function shade(base: number, brightness: number): string {
  const v = Math.max(0, Math.min(255, Math.round(base * 255 * brightness)))
  return `rgb(${Math.round(v * 0.5)}, ${Math.round(v * 0.85)}, ${v})`
}
