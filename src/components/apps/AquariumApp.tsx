import { useCallback, useEffect, useRef, useState } from 'react'
import { Fish, Maximize2, Minimize2, Utensils, Sparkles } from 'lucide-react'
import {
  createAquariumState,
  createQualityTracker,
  feed,
  hungryFishCount,
  observeFrame,
  qualityOptions,
  step,
  type AquariumState,
} from '@/lib/aquarium/sim'
import {
  createBurnInState,
  hudPresentation,
  noteInteraction,
  speedScaleFor,
  tickBurnIn,
  type BurnInState,
  type HudPresentation,
} from '@/lib/aquarium/burn-in'
import { drawScene } from '@/lib/aquarium/render'
import { createWakeLock, wakeLockLabel, type WakeLockStatus } from '@/lib/aquarium/wake-lock'

/** 喂食计数：只存本机，不接同步（换设备各自计数） */
const STORAGE_KEY = 'onenav:aquarium:v1'

interface FeedStats {
  fedCount: number
  lastFedAt: number
}

function readFeedStats(): FeedStats {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { fedCount: 0, lastFedAt: 0 }
    const parsed = JSON.parse(raw) as Partial<FeedStats> | null
    return {
      fedCount: typeof parsed?.fedCount === 'number' ? parsed.fedCount : 0,
      lastFedAt: typeof parsed?.lastFedAt === 'number' ? parsed.lastFedAt : 0,
    }
  } catch {
    return { fedCount: 0, lastFedAt: 0 }
  }
}

function writeFeedStats(stats: FeedStats): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats))
  } catch {
    /* 存不下就只保留内存里的计数 */
  }
}

export default function AquariumApp() {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const hudRef = useRef<HTMLDivElement | null>(null)
  const hudAppliedRef = useRef<HudPresentation | null>(null)
  const stateRef = useRef<AquariumState>(createAquariumState())
  const burnRef = useRef<BurnInState | null>(null)
  const qualityRef = useRef(createQualityTracker())
  const sizeRef = useRef({ width: 0, height: 0 })
  const lastFrameRef = useRef(0)
  const rafRef = useRef(0)
  const lastFeedAtRef = useRef(0)
  const wakeRef = useRef<ReturnType<typeof createWakeLock> | null>(null)

  const [stats, setStats] = useState<FeedStats>(() => readFeedStats())
  const [fullscreen, setFullscreen] = useState(false)
  const [immersive, setImmersive] = useState(false)
  const [wakeStatus, setWakeStatus] = useState<WakeLockStatus>('idle')
  const [tier, setTier] = useState(0)
  const [screensaver, setScreensaver] = useState(false)
  const [hungry, setHungry] = useState(0)
  const [canvasBroken, setCanvasBroken] = useState(false)

  const reducedMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const markInteraction = useCallback((at: number) => {
    burnRef.current = noteInteraction(burnRef.current ?? createBurnInState(at), at)
  }, [])

  // ---------- 画布尺寸：ResizeObserver + 旋屏都走这里，DPR 按档位封顶 ----------
  const resizeCanvas = useCallback(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return
    const width = container.clientWidth
    const height = container.clientHeight
    if (width === 0 || height === 0) return
    const dprCap = qualityOptions(qualityRef.current.tier).dprCap
    const dpr = Math.min(window.devicePixelRatio || 1, dprCap)
    sizeRef.current = { width, height }
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      setCanvasBroken(true)
      return
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }, [])

  useEffect(() => {
    const container = containerRef.current
    resizeCanvas()
    let observer: ResizeObserver | null = null
    if (container && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => resizeCanvas())
      observer.observe(container)
    }
    const onOrientation = () => {
      // 旋屏只改尺寸，鱼的位置是归一化坐标，不会跳
      window.setTimeout(resizeCanvas, 120)
      markInteraction(performance.now())
    }
    window.addEventListener('orientationchange', onOrientation)
    window.addEventListener('resize', onOrientation)
    return () => {
      observer?.disconnect()
      window.removeEventListener('orientationchange', onOrientation)
      window.removeEventListener('resize', onOrientation)
    }
  }, [markInteraction, resizeCanvas])

  // ---------- 主循环：单 rAF，页面隐藏时停掉 ----------
  useEffect(() => {
    if (canvasBroken) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      setCanvasBroken(true)
      return
    }

    const loop = (now: number) => {
      rafRef.current = requestAnimationFrame(loop)
      const last = lastFrameRef.current || now
      const frameMs = now - last
      lastFrameRef.current = now
      if (frameMs > 250) return // 刚从后台回来，丢掉这一帧，别让鱼瞬移

      const nextQuality = observeFrame(qualityRef.current, frameMs)
      if (nextQuality.tier !== qualityRef.current.tier) {
        qualityRef.current = nextQuality
        setTier(nextQuality.tier)
        resizeCanvas()
      } else {
        qualityRef.current = nextQuality
      }

      const burnState = burnRef.current ?? createBurnInState(now)
      const burn = tickBurnIn(
        burnState,
        now,
        Math.random,
        {},
        reducedMotion,
      )
      burnRef.current = burn.state
      if (burn.screensaver !== screensaver) setScreensaver(burn.screensaver)

      const quality = qualityOptions(qualityRef.current.tier)
      stateRef.current = step(stateRef.current, frameMs / 1000, {
        particleScale: quality.particleScale,
        speedScale: quality.speedScale * speedScaleFor(burn.screensaver),
      })

      const { width, height } = sizeRef.current
      if (width > 0 && height > 0) {
        drawScene(ctx, stateRef.current, width, height, {
          brightness: burn.brightness,
          offsetX: burn.offsetX,
          offsetY: burn.offsetY,
          time: now / 1000,
          reducedMotion,
        })
      }

      // HUD 是 DOM 覆盖层，不在画布里：单独套同一套位移与呼吸，否则这块文字
      // 才是整个页面唯一钉死在同一像素上的高对比亮块（OLED 最容易留影）。
      const hud = hudRef.current
      if (hud) {
        const next = hudPresentation(burn)
        if (next.transform !== hudAppliedRef.current?.transform) hud.style.transform = next.transform
        if (next.opacity !== hudAppliedRef.current?.opacity) hud.style.opacity = String(next.opacity)
        hudAppliedRef.current = next
      }
    }

    rafRef.current = requestAnimationFrame(loop)
    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(rafRef.current)
        return
      }
      lastFrameRef.current = 0
      rafRef.current = requestAnimationFrame(loop)
      // 回到前台重新申请常亮（系统在切后台时会把锁释放掉）
      void wakeRef.current?.acquire().then((status) => setWakeStatus(status))
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelAnimationFrame(rafRef.current)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [canvasBroken, reducedMotion, resizeCanvas, screensaver])

  // 饱腹度提示：低频刷新，别每帧 setState
  useEffect(() => {
    const timer = window.setInterval(() => setHungry(hungryFishCount(stateRef.current)), 2000)
    return () => window.clearInterval(timer)
  }, [])

  // ---------- 屏幕常亮 ----------
  useEffect(() => {
    const lock = createWakeLock(navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<{ released: boolean; release(): Promise<void> }> } }, {
      isSecureContext: window.isSecureContext,
    })
    wakeRef.current = lock
    const off = lock.onChange((status) => setWakeStatus(status))
    void lock.acquire().then((status) => setWakeStatus(status))
    return () => {
      off()
      void lock.release()
      wakeRef.current = null
    }
  }, [])

  // ---------- 全屏 / 沉浸 ----------
  useEffect(() => {
    const onChange = () => {
      const active = !!document.fullscreenElement || !!(document as Document & { webkitFullscreenElement?: Element }).webkitFullscreenElement
      setFullscreen(active)
      if (!active) {
        // 退出系统全屏后回到普通页面，沉浸模式也一并关掉
        setImmersive(false)
      }
    }
    document.addEventListener('fullscreenchange', onChange)
    document.addEventListener('webkitfullscreenchange', onChange as EventListener)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      document.removeEventListener('webkitfullscreenchange', onChange as EventListener)
    }
  }, [])

  const toggleFullscreen = useCallback(async () => {
    const container = containerRef.current
    if (!container) return
    const doc = document as Document & {
      webkitFullscreenElement?: Element
      webkitExitFullscreen?: () => Promise<void>
    }
    const el = container as HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }
    try {
      if (doc.fullscreenElement || doc.webkitFullscreenElement) {
        if (doc.exitFullscreen) await doc.exitFullscreen()
        else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen()
        setFullscreen(false)
        return
      }
      if (el.requestFullscreen) await el.requestFullscreen()
      else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen()
      else {
        // iPhone Safari 没有元素级全屏：退化成视觉沉浸（吃满视口 + 隐藏栏）
        setImmersive((value) => !value)
      }
      burnRef.current = noteInteraction(burnRef.current ?? createBurnInState(performance.now()), performance.now())
    } catch {
      setImmersive((value) => !value)
    }
  }, [])

  // ---------- 喂食 ----------
  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const container = containerRef.current
    if (!container) return
    const now = performance.now()
    if (now - lastFeedAtRef.current < 120) return // 连点节流
    lastFeedAtRef.current = now
    const rect = container.getBoundingClientRect()
    const x = (event.clientX - rect.left) / Math.max(rect.width, 1)
    const y = (event.clientY - rect.top) / Math.max(rect.height, 1)
    stateRef.current = feed(stateRef.current, x, y)
    markInteraction(now)
    const next = { fedCount: stats.fedCount + 1, lastFedAt: Date.now() }
    setStats(next)
    writeFeedStats(next)
  }, [markInteraction, stats.fedCount])

  const immersiveActive = fullscreen || immersive

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      className={`relative w-full overflow-hidden bg-[#04121a] select-none ${
        immersiveActive ? 'fixed inset-0 z-40 h-[100dvh]' : 'h-[calc(100dvh-110px)] min-h-[420px]'
      }`}
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 block" />

      {canvasBroken && (
        <div className="absolute inset-0 flex items-center justify-center text-white/60 text-sm px-6 text-center">
          这个浏览器的 Canvas 2D 不可用，鱼缸没法渲染。
        </div>
      )}

      {/* HUD：跟画面共用同一套像素位移与明暗呼吸（由主循环写 transform/opacity），
          屏保态压到全透明——它不在 canvas 里，靠 ctx.translate 是带不动的 */}
      <div
        ref={hudRef}
        className={`absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-3 transition-opacity duration-700 will-change-transform ${
          screensaver ? 'pointer-events-none' : ''
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="px-2.5 py-1 rounded-full bg-black/45 backdrop-blur text-[11px] text-cyan-100/90 border border-cyan-300/20 flex items-center gap-1.5">
            <Utensils className="w-3 h-3" />
            累计喂食 {stats.fedCount} 次
          </span>
          <span className="px-2.5 py-1 rounded-full bg-black/45 backdrop-blur text-[11px] text-cyan-100/70 border border-cyan-300/10 flex items-center gap-1.5">
            <Fish className="w-3 h-3" />
            {hungry > 0 ? `${hungry} 条饿了` : '都吃饱了'}
          </span>
          <span className="px-2.5 py-1 rounded-full bg-black/45 backdrop-blur text-[11px] text-cyan-100/60 border border-cyan-300/10">
            {wakeLockLabel(wakeStatus)}
          </span>
          {tier > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-black/45 backdrop-blur text-[11px] text-amber-200/70 border border-amber-300/20 flex items-center gap-1.5">
              <Sparkles className="w-3 h-3" />
              省电档 {tier}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {stats.lastFedAt > 0 && (
            <span className="hidden sm:inline px-2.5 py-1 rounded-full bg-black/45 backdrop-blur text-[11px] text-cyan-100/50 border border-cyan-300/10">
              上次喂食 {new Date(stats.lastFedAt).toLocaleString()}
            </span>
          )}
          <button
            onClick={toggleFullscreen}
            className="px-3 py-1.5 rounded-full bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-100 text-[11px] border border-cyan-300/30 flex items-center gap-1.5"
            title={fullscreen ? '退出全屏' : '全屏观赏'}
          >
            {fullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            {fullscreen ? '退出全屏' : '全屏'}
          </button>
        </div>
      </div>

      {/* 屏保态提示：3 秒后自己隐掉，不在屏保期间留一条固定淡字 */}
      {screensaver && <ScreensaverHint />}

      {/* 首次进入的引导，几秒后自己消失 */}
      <IntroHint />
    </div>
  )
}

function IntroHint() {
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 3600)
    return () => window.clearTimeout(timer)
  }, [])
  if (!visible) return null
  return (
    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
      <p className="px-4 py-2 rounded-2xl bg-black/40 backdrop-blur text-cyan-100/80 text-sm border border-cyan-300/20">
        点任意位置喂鱼 · 右上角可全屏
      </p>
    </div>
  )
}

/** 屏保提示：只在刚进入屏保的头 3 秒出现，之后淡出——屏保可能持续几小时，不能留固定字 */
function ScreensaverHint() {
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 3000)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <div
      className={`absolute inset-x-0 bottom-4 text-center text-[11px] text-cyan-100/20 pointer-events-none transition-opacity duration-1000 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      屏保模式 · 轻触屏幕唤醒
    </div>
  )
}
