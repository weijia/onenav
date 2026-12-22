/**
 * 圣诞树应用页面：全屏 3D 树 + 输入名字生成祝福链接。
 *
 * 分工
 * - 3D 全部在 `./christmas/tree3d/createTreeScene`（动态 import，只有打开本页才下载 three）；
 * - 背景音乐在 `./christmas/music`（Web Audio 现场合成，无音频文件）；
 * - 名字清洗 / 链接生成在 `@/lib/christmas/greeting-link`（纯函数，有单测）。
 *
 * 本组件只做三件事：挂场景、把名字派发给场景与链接、以及首次手势时启动音乐。
 * 布局上画布与底部面板是**上下分栏**（不是覆盖层）：面板再长也压不到树和礼物。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Check, Copy, Link2, RotateCcw, RotateCw, Volume2, VolumeX } from 'lucide-react'
import {
  MAX_NAME_LENGTH,
  buildGreetingUrl,
  greetingText,
  normalizeName,
  parseGreetingName,
} from '@/lib/christmas/greeting-link'
import type { TreeSceneHandle } from './christmas/tree3d/createTreeScene'
import { createChristmasMusic, type ChristmasMusic } from './christmas/music'

/** 上次输入的名字：只存本机，不接同步（祝福链接是一次性的分享物，没有跨设备同步的必要） */
const STORAGE_KEY = 'onenav:christmas:v1'

function readStoredName(): string {
  try {
    return normalizeName(localStorage.getItem(STORAGE_KEY) ?? '')
  } catch {
    return ''
  }
}

function writeStoredName(name: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, name)
  } catch {
    /* 存不下就只保留在内存里 */
  }
}

/** 名字很长时收一档字号，标题不至于顶到两侧、也不会把树遮住 */
function titleFontSize(name: string): string | undefined {
  if (name.length > 16) return '1.05rem'
  if (name.length > 10) return '1.3rem'
  return undefined
}

export default function ChristmasTreeApp() {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const sceneRef = useRef<TreeSceneHandle | null>(null)
  const linkInputRef = useRef<HTMLInputElement | null>(null)

  // 链接里的名字优先（别人分享过来的），否则回落到本机上次输入的值
  const [name, setName] = useState<string>(() => parseGreetingName(window.location.search) ?? '')
  const [draft, setDraft] = useState<string>(() => parseGreetingName(window.location.search) ?? readStoredName())
  const [link, setLink] = useState<string>('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [autoRotate, setAutoRotate] = useState(true)
  const [musicOn, setMusicOn] = useState(false)

  const musicRef = useRef<ChristmasMusic | null>(null)
  const musicIntentRef = useRef(true)
  const musicPlayingRef = useRef(false)

  const startMusic = useCallback(() => {
    if (musicPlayingRef.current) return
    musicRef.current?.start()
    musicPlayingRef.current = true
    musicIntentRef.current = true
    setMusicOn(true)
  }, [])

  const startMusicRef = useRef(startMusic)
  startMusicRef.current = startMusic

  // 音乐实例：AudioContext 要到 start() 里才真正创建，挂载时不碰音频设备
  useEffect(() => {
    const music = createChristmasMusic()
    musicRef.current = music
    return () => {
      music.dispose()
      musicRef.current = null
      musicPlayingRef.current = false
    }
  }, [])

  // 自动播放策略：浏览器不许页面自己出声，所以等**第一次真实手势**再把音乐接上
  useEffect(() => {
    const kick = () => {
      if (!musicIntentRef.current || musicPlayingRef.current) return
      startMusicRef.current()
    }
    window.addEventListener('pointerdown', kick)
    window.addEventListener('keydown', kick)
    return () => {
      window.removeEventListener('pointerdown', kick)
      window.removeEventListener('keydown', kick)
    }
  }, [])

  // 3D 场景（three 动态 import，主 bundle 与其它应用不受影响）
  const greetingRef = useRef(greetingText(name))
  greetingRef.current = greetingText(name)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    let handle: TreeSceneHandle | null = null

    void import('./christmas/tree3d/createTreeScene')
      .then(({ createTreeScene }) => {
        if (disposed) return
        handle = createTreeScene(host, {
          greeting: greetingRef.current,
          autoRotate: true,
          onFirstInteract: () => startMusicRef.current(),
        })
        sceneRef.current = handle
        setReady(true)
      })
      .catch((err: unknown) => {
        console.error('[christmas-tree] 3D 场景初始化失败', err)
        if (!disposed) setFailed(true)
      })

    return () => {
      disposed = true
      handle?.dispose()
      sceneRef.current = null
    }
  }, [])

  useEffect(() => {
    if (ready) sceneRef.current?.setGreeting(greetingText(name))
  }, [name, ready])

  useEffect(() => {
    sceneRef.current?.setAutoRotate(autoRotate)
  }, [autoRotate])

  const handleGenerate = (event: FormEvent) => {
    event.preventDefault()
    const clean = normalizeName(draft)
    if (!clean) {
      setError('先输入一个名字，比如「张三」')
      return
    }
    setError(null)
    setName(clean)
    writeStoredName(clean)
    const url = buildGreetingUrl(window.location.href, clean)
    setLink(url)
    // 地址栏同步成带名字的链接：刷新、收藏、直接复制地址栏都能复现同一棵祝福树
    window.history.replaceState(null, '', url)
  }

  const handleCopy = async () => {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link)
    } catch {
      // 非 https / 老浏览器没有 clipboard API：退化成选中 + execCommand
      linkInputRef.current?.select()
      document.execCommand('copy')
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  const toggleMusic = () => {
    if (musicPlayingRef.current) {
      musicRef.current?.stop()
      musicPlayingRef.current = false
      musicIntentRef.current = false
      setMusicOn(false)
    } else {
      startMusic()
    }
  }

  const title = greetingText(name)

  return (
    <div className="relative flex h-full min-h-[560px] flex-col overflow-hidden bg-[radial-gradient(125%_100%_at_50%_0%,#0d2740_0%,#071726_46%,#020509_100%)]">
      {/* 画布区：3D 场景 + 顶部文案；底部面板在流式布局里，永远不会盖住树 */}
      <div className="relative min-h-0 flex-1">
        <div ref={hostRef} className="absolute inset-0" />

        <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center px-4 pt-3 text-center">
          <p className="text-[10px] tracking-[0.5em] text-emerald-200/45">MERRY CHRISTMAS</p>
          <h1
            style={{ fontSize: titleFontSize(name) }}
            className="mt-1.5 max-w-full break-words bg-gradient-to-b from-white via-amber-100 to-amber-400 bg-clip-text text-2xl font-semibold leading-tight text-transparent drop-shadow-[0_0_26px_rgba(255,196,92,0.4)] sm:text-3xl"
          >
            {title}
          </h1>
          <p className="mt-1.5 max-w-sm text-[11px] leading-relaxed text-white/40">
            {link ? '把链接发给 TA，打开就能看到自己的名字挂在树上' : '输入一个名字，生成一条专属圣诞祝福链接'}
          </p>
        </div>

        {!ready && !failed && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <p className="text-xs text-white/45">正在点亮圣诞树…</p>
          </div>
        )}
        {failed && (
          <div className="absolute inset-0 grid place-items-center px-8 text-center">
            <p className="text-xs leading-relaxed text-white/55">
              当前浏览器没能创建 WebGL 上下文，3D 圣诞树无法显示；下面的祝福链接仍可正常生成与复制。
            </p>
          </div>
        )}
      </div>

      {/* 底部面板（流式，不覆盖画布） */}
      <div className="relative z-10 shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto w-full max-w-xl rounded-2xl border border-white/10 bg-slate-950/60 p-3 shadow-[0_18px_50px_rgba(0,0,0,0.5)] backdrop-blur-md">
          <div className="mb-2 flex items-center gap-1.5">
            <p className="mr-auto truncate text-[10px] text-white/30">拖动旋转 · 滚轮缩放 · 双击复位</p>
            <button
              type="button"
              onClick={toggleMusic}
              title={musicOn ? '关闭背景音乐' : '开启背景音乐'}
              className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 text-[10px] text-white/70 transition-colors hover:bg-white/10 hover:text-white"
            >
              {musicOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
              {musicOn ? '音乐开' : '音乐'}
            </button>
            <button
              type="button"
              onClick={() => setAutoRotate((on) => !on)}
              title={autoRotate ? '暂停自动旋转' : '恢复自动旋转'}
              className={`flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[10px] transition-colors ${
                autoRotate
                  ? 'border-emerald-300/25 bg-emerald-400/10 text-emerald-100/80 hover:bg-emerald-400/15'
                  : 'border-white/10 bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
              }`}
            >
              <RotateCw className="h-3.5 w-3.5" />
              {autoRotate ? '自转中' : '已暂停'}
            </button>
            <button
              type="button"
              onClick={() => sceneRef.current?.resetView()}
              title="回到初始视角"
              className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 text-[10px] text-white/60 transition-colors hover:bg-white/10 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              复位
            </button>
          </div>

          <form onSubmit={handleGenerate} className="flex gap-2">
            <input
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                if (error) setError(null)
              }}
              maxLength={MAX_NAME_LENGTH}
              placeholder="输入名字，如 张三"
              aria-label="祝福对象的名字"
              className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-white/30 focus:border-emerald-300/40 focus:outline-none"
            />
            <button
              type="submit"
              className="shrink-0 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-emerald-900/40 transition-transform active:scale-95"
            >
              生成链接
            </button>
          </form>

          {error && <p className="mt-1.5 text-[11px] text-rose-300/90">{error}</p>}

          {link && (
            <div className="mt-2 flex items-center gap-2">
              <Link2 className="h-4 w-4 shrink-0 text-emerald-300/70" />
              <input
                ref={linkInputRef}
                readOnly
                value={link}
                onFocus={(event) => event.currentTarget.select()}
                aria-label="生成的祝福链接"
                className="min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 text-[11px] text-white/70 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCopy}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] text-white/75 transition-colors hover:bg-white/10 hover:text-white"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
