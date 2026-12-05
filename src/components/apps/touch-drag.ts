// 触屏拖拽：HTML5 DnD 在手机上根本不触发，这里用 Touch Events 实现等价交互。
//
// 为什么用 Touch Events 而不是 Pointer Events：不少安卓 App 内置 WebView、
// 旧版系统浏览器的 PointerEvent 支持不完整（甚至没有），pointerdown 不触发时
// 后面所有拦截与拖拽都不会发生——表现就是「按住不放弹出原生右键/链接菜单」。
// Touch Events 是所有触屏环境都有的，所以起点、移动、结束全部走 touch。
//
// 手势约定（和桌面拖拽保持一致的结果，不抢页面滚动）：
//   1. 手指按住卡片约 250ms，卡片「抬起」成一枚跟随手指的幽灵卡；
//   2. 按住后若先滑动超过 8px，说明用户其实想滚页面，直接放弃这次拖拽；
//   3. 松手时用 elementFromPoint 找放置区，命中就回调，未命中就当取消。
//
// 放置区用属性标记，不依赖 React 树：
//   data-onenav-drop="group:<groupId>"  放进某个分组
//   data-onenav-drop="loose"            放回「可用应用」/书签区（= 移出分组）
// 组内条目额外带 data-onenav-drop-index，用于算插入位置。

import type { TouchEvent as ReactTouchEvent } from 'react'
import type { DragPayload } from './drag'

export type TouchDropTarget =
  | { kind: 'group'; groupId: string; index?: number }
  | { kind: 'loose' }

export type TouchDropHandler = (target: TouchDropTarget, payload: DragPayload) => void

export const TOUCH_DROP_ATTR = 'data-onenav-drop'
export const TOUCH_DROP_INDEX_ATTR = 'data-onenav-drop-index'

const HOLD_MS = 250
const CANCEL_PX = 8
/** 「有意的长按」判据：抬手时按了这么久、又一直没拖动，才算长按 */
const LONG_PRESS_MS = 400
const EDGE_SCROLL_PX = 72
const EDGE_SCROLL_STEP = 14
const GROUP_PREFIX = 'group:'

let dropHandler: TouchDropHandler | null = null
let dragging = false
let holdTimer: number | null = null

/**
 * 兜底：任何「刚接触摸」之后出现的 contextmenu 一律拦掉。
 *
 * 只挂卡片上不够——真的按到的是卡片里的 `<a>`、图标 `<svg>` 或应用名文本，
 * 事件冒泡链上任何一层被 WebView 特殊处理都可能再弹一次。这里按时间窗口判定：
 * 1200ms 内有过 touchstart，就认定这次 contextmenu 是触摸长按来的，直接 preventDefault；
 * 鼠标右键不受影响。
 */
let lastTouchAt = 0

/**
 * 这次 contextmenu 是不是「触摸长按」触发的。
 *
 * `preventDefault` 只挡浏览器自己的菜单，**挡不住 React 的 onContextMenu 处理函数**：
 * 书签卡上就挂着一个「右键 = 打开编辑框」，安卓长按也会走它，于是长按变成改链接、
 * 触摸序列还被系统取消，拖拽根本起不来。卡片上的处理函数要先用这个判断跳过。
 */
export function isTouchContextMenu(): boolean {
  return Date.now() - lastTouchAt < 1200
}

function installGlobalTouchMenuGuard(): void {
  if (typeof document === 'undefined') return
  document.addEventListener(
    'touchstart',
    () => {
      lastTouchAt = Date.now()
    },
    { capture: true, passive: true },
  )
  document.addEventListener(
    'contextmenu',
    (event) => {
      if (Date.now() - lastTouchAt < 1200) event.preventDefault()
    },
    true,
  )
}

installGlobalTouchMenuGuard()

/**
 * 按住期间就要屏蔽浏览器原生手势。
 *
 * 系统长按菜单（Android 的「打开链接/复制」、iOS 的 callout）在 300~500ms 就弹，
 * 比我们 250ms 的抬起判定更早或同时发生；等拖拽真正开始才拦已经晚了，
 * 用户看到的就是「按住不放 → 弹出一个右键菜单」。所以在 touchstart 时就挂上拦截，
 * 并且一直守到这次触摸结束（手指抖动一下不会提前撤掉）。
 */
function blockNativeGesture(event: Event): void {
  event.preventDefault()
}

function installPressGuards(): void {
  document.addEventListener('contextmenu', blockNativeGesture, true)
  document.addEventListener('selectstart', blockNativeGesture, true)
  document.addEventListener('dragstart', blockNativeGesture, true)
}

function removePressGuards(): void {
  document.removeEventListener('contextmenu', blockNativeGesture, true)
  document.removeEventListener('selectstart', blockNativeGesture, true)
  document.removeEventListener('dragstart', blockNativeGesture, true)
}

/**
 * 按压期间把卡片里链接的 href 临时摘掉，等同于「长按到一个非链接元素」。
 *
 * 有的手机浏览器/内置 WebView 不看我们 `contextmenu.preventDefault()` 的结果，
 * 而是由原生 `onLongClick` 对命中的链接弹「打开链接 / 复制链接」菜单；
 * 那一瞬间 href 不存在，原生就没有链接菜单可给。松手或取消时原样恢复，
 * 所以普通点击（手指抬起之后浏览器才补 click）仍然能正常跳转。
 */
function stashAnchorHrefs(root: HTMLElement): void {
  root.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    a.dataset.onenavHref = a.getAttribute('href') ?? ''
    a.removeAttribute('href')
  })
}

function restoreAnchorHrefs(root: HTMLElement): void {
  root.querySelectorAll<HTMLAnchorElement>('a[data-onenav-href]').forEach((a) => {
    const href = a.dataset.onenavHref ?? ''
    if (href) a.setAttribute('href', href)
    delete a.dataset.onenavHref
  })
}

/** MainPage 在这里注册落点处理：把「拖到哪」翻译成布局变更 */
export function setTouchDropHandler(handler: TouchDropHandler | null): void {
  dropHandler = handler
}

/** 供长按菜单等逻辑判断：现在是否正处在拖拽里，避免长按又弹出编辑框 */
export function isTouchDragActive(): boolean {
  return dragging
}

/**
 * 在 touchstart 时调用（每张可拖卡片挂一次）。鼠标不会触发 touch，桌面仍走原生 HTML5 拖拽。
 */
export function beginTouchDrag(
  event: ReactTouchEvent<HTMLElement>,
  payload: DragPayload,
  dragEl: HTMLElement,
  options?: {
    holdMs?: number
    /** 长按后没拖动就松手时回调（书签用它打开编辑框：长按先能拖，拖不动才算长按菜单） */
    onLongPressNoMove?: () => void
  },
): void {
  if (event.touches.length !== 1) return
  if (dragging || holdTimer !== null) return

  const touch = event.touches[0]
  const startX = touch.clientX
  const startY = touch.clientY
  const holdMs = options?.holdMs ?? HOLD_MS
  const pressAt = Date.now()
  const onLongPressNoMove = options?.onLongPressNoMove

  installPressGuards()
  stashAnchorHrefs(dragEl)

  let started = false

  const removeEarlyMove = () => document.removeEventListener('touchmove', onEarlyMove, true)
  const removeEarlyEnd = () => {
    document.removeEventListener('touchend', onEarlyEnd, true)
    document.removeEventListener('touchcancel', onEarlyEnd, true)
  }

  // 整理模式：按下即拖。少一次「按住不动」，就不给系统长按菜单任何机会
  if (holdMs <= 0) {
    started = true
    startDrag(payload, dragEl, startX, startY, { pressAt, startedByHold: false, onLongPressNoMove })
    return
  }

  // 手指按下时总会有一点点抖动：滑动判定只用来取消「长按抬起」，
  // 拦截不能跟着撤——否则用户手指稍微动 9px，系统菜单就在第 400ms 弹出来了。
  function onEarlyMove(e: TouchEvent) {
    const t = e.touches[0]
    if (!t) return
    if (Math.hypot(t.clientX - startX, t.clientY - startY) > CANCEL_PX) {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer)
        holdTimer = null
      }
      removeEarlyMove()
    }
  }

  // 没进入拖拽（只是点了 / 滚了）：抬手时才撤拦截、恢复链接
  function onEarlyEnd() {
    removeEarlyMove()
    removeEarlyEnd()
    if (holdTimer !== null) {
      window.clearTimeout(holdTimer)
      holdTimer = null
    }
    if (!started && !dragging) {
      restoreAnchorHrefs(dragEl)
      removePressGuards()
    }
  }

  holdTimer = window.setTimeout(() => {
    holdTimer = null
    started = true
    removeEarlyMove()
    removeEarlyEnd()
    startDrag(payload, dragEl, startX, startY, { pressAt, startedByHold: true, onLongPressNoMove })
  }, holdMs)

  document.addEventListener('touchmove', onEarlyMove, true)
  document.addEventListener('touchend', onEarlyEnd, true)
  document.addEventListener('touchcancel', onEarlyEnd, true)
}

interface StartDragOptions {
  pressAt: number
  /** true = 由「按住」定时器抬起（正常模式）；false = 整理模式按下即拖 */
  startedByHold: boolean
  onLongPressNoMove?: () => void
}

function startDrag(
  payload: DragPayload,
  dragEl: HTMLElement,
  startX: number,
  startY: number,
  options: StartDragOptions,
): void {
  const rect = dragEl.getBoundingClientRect()
  const ghost = dragEl.cloneNode(true) as HTMLElement
  ghost.classList.add('onenav-touch-ghost')
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: '0',
    padding: '0',
    zIndex: '2147483000',
    pointerEvents: 'none',
    opacity: '0.92',
    transformOrigin: 'center center',
    transition: 'none',
  } as Partial<CSSStyleDeclaration>)
  // 克隆体里的按钮/链接不该再响应任何事件
  ghost.querySelectorAll<HTMLElement>('button, a').forEach((node) => {
    node.style.pointerEvents = 'none'
    node.setAttribute('tabindex', '-1')
  })
  // 幽灵卡里的链接同样不能带 href，否则部分 WebView 会对它弹长按菜单
  ghost.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((node) => node.removeAttribute('href'))
  document.body.appendChild(ghost)
  document.body.classList.add('onenav-touch-dragging')
  try {
    navigator.vibrate?.(12)
  } catch {
    // 不支持的设备忽略
  }

  dragging = true
  let zoneEl: HTMLElement | null = null
  // 没真正移动过就松手 = 只是想点一下（或整理模式下误按），不当作一次「拖动落位」
  let moved = false
  let lastX = startX
  let lastY = startY

  const setZone = (node: HTMLElement | null) => {
    if (zoneEl && zoneEl !== node) zoneEl.removeAttribute('data-dragover')
    zoneEl = node
    if (zoneEl) zoneEl.setAttribute('data-dragover', 'true')
  }

  const moveGhost = (clientX: number, clientY: number) => {
    lastX = clientX
    lastY = clientY
    ghost.style.transform = `translate3d(${clientX - startX}px, ${clientY - startY}px, 0) scale(1.06)`
    const hit = hitTest(clientX, clientY)
    setZone(hit.zone)
    if (clientY < EDGE_SCROLL_PX) window.scrollBy(0, -EDGE_SCROLL_STEP)
    else if (clientY > window.innerHeight - EDGE_SCROLL_PX) window.scrollBy(0, EDGE_SCROLL_STEP)
  }

  const cleanup = () => {
    document.removeEventListener('touchmove', onMove, false)
    document.removeEventListener('touchend', onEnd, true)
    document.removeEventListener('touchcancel', onCancel, true)
    restoreAnchorHrefs(dragEl)
    removePressGuards()
    setZone(null)
    dragging = false
    document.body.classList.remove('onenav-touch-dragging')
    ghost.remove()
  }

  function onMove(e: TouchEvent) {
    // 拖拽期间必须掐掉页面滚动和下拉刷新，否则幽灵卡和页面会一起动
    if (e.cancelable) e.preventDefault()
    const t = e.touches[0]
    if (!t) return
    moved = true
    moveGhost(t.clientX, t.clientY)
  }

  function onEnd(e: TouchEvent) {
    const t = e.changedTouches[0]
    const held = Date.now() - options.pressAt
    const hit = moved ? hitTest(t ? t.clientX : lastX, t ? t.clientY : lastY) : { zone: null, target: null }
    cleanup()

    if (!moved) {
      // 长按之后一直没动，抬手 —— 这不是拖拽，是「长按菜单」：交回给卡片决定（书签=打开编辑框）
      if (options.startedByHold && options.onLongPressNoMove && held >= LONG_PRESS_MS) {
        blockNextClick()
        options.onLongPressNoMove()
        return
      }
      // 只是按久了一点点的轻点：不拦 click，让浏览器照常跳转
      if (held < LONG_PRESS_MS) return
    }

    blockNextClick()
    if (hit.target && dropHandler) dropHandler(hit.target, payload)
  }

  function onCancel() {
    cleanup()
    blockNextClick()
  }

  document.addEventListener('touchmove', onMove, { passive: false })
  document.addEventListener('touchend', onEnd, true)
  document.addEventListener('touchcancel', onCancel, true)
}

interface HitResult {
  zone: HTMLElement | null
  target: TouchDropTarget | null
}

function hitTest(clientX: number, clientY: number): HitResult {
  const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null
  if (!el) return { zone: null, target: null }
  const zone = el.closest(`[${TOUCH_DROP_ATTR}]`) as HTMLElement | null
  if (!zone) return { zone: null, target: null }

  const value = zone.getAttribute(TOUCH_DROP_ATTR) || ''
  if (value === 'loose') return { zone, target: { kind: 'loose' } }
  if (!value.startsWith(GROUP_PREFIX)) return { zone, target: null }

  const groupId = value.slice(GROUP_PREFIX.length)
  if (!groupId) return { zone, target: null }

  let index: number | undefined
  const itemEl = el.closest(`[${TOUCH_DROP_INDEX_ATTR}]`) as HTMLElement | null
  if (itemEl && zone.contains(itemEl)) {
    const raw = Number(itemEl.getAttribute(TOUCH_DROP_INDEX_ATTR))
    if (Number.isFinite(raw)) {
      // 落在卡片右半边就插到它后面
      const r = itemEl.getBoundingClientRect()
      index = clientX > r.left + r.width / 2 ? raw + 1 : raw
    }
  }
  return { zone, target: { kind: 'group', groupId, index } }
}

/** 拖拽结束后浏览器还会补一个 click（可能直接跳转），拦掉它 */
function blockNextClick(): void {
  const block = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  document.addEventListener('click', block, true)
  window.setTimeout(() => document.removeEventListener('click', block, true), 500)
}
