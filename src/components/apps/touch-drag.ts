// 触屏拖拽：HTML5 DnD 在手机上根本不触发，这里用 Pointer Events 实现等价交互。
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

import type { PointerEvent as ReactPointerEvent } from 'react'
import type { DragPayload } from './drag'

export type TouchDropTarget =
  | { kind: 'group'; groupId: string; index?: number }
  | { kind: 'loose' }

export type TouchDropHandler = (target: TouchDropTarget, payload: DragPayload) => void

export const TOUCH_DROP_ATTR = 'data-onenav-drop'
export const TOUCH_DROP_INDEX_ATTR = 'data-onenav-drop-index'

const HOLD_MS = 250
const CANCEL_PX = 8
const EDGE_SCROLL_PX = 72
const EDGE_SCROLL_STEP = 14
const GROUP_PREFIX = 'group:'

let dropHandler: TouchDropHandler | null = null
let dragging = false
let holdTimer: number | null = null

/**
 * 按住期间就要屏蔽浏览器原生手势。
 *
 * 系统长按菜单（Android 的「打开链接/复制」、iOS 的 callout）在 300~500ms 就弹，
 * 比我们 250ms 的抬起判定更早或同时发生；只在 startDrag 之后才拦 contextmenu 已经晚了，
 * 用户看到的就是「按住不放 → 弹出一个右键菜单」。所以 pointerdown 时就挂上拦截。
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
 * 所以普通点击（pointerup 之后才 dispatch click）仍然能正常跳转。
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
 * 在 pointerdown 时调用。鼠标指针直接返回（桌面继续走原生 HTML5 拖拽）。
 */
export function beginTouchDrag(
  event: ReactPointerEvent<HTMLElement>,
  payload: DragPayload,
  dragEl: HTMLElement,
  options?: { holdMs?: number },
): void {
  if (event.pointerType === 'mouse') return
  if (dragging || holdTimer !== null) return

  const pointerId = event.pointerId
  const startX = event.clientX
  const startY = event.clientY
  const holdMs = options?.holdMs ?? HOLD_MS

  installPressGuards()
  stashAnchorHrefs(dragEl)

  // 整理模式：按下即拖。少一次「按住不动」，就不给系统长按菜单任何机会
  if (holdMs <= 0) {
    startDrag(payload, dragEl, startX, startY, pointerId)
    return
  }

  // 手指按下时总会有一点点抖动：滑动判定只用来取消「长按抬起」，
  // 拦截不能跟着撤——否则用户手指稍微动 9px，系统菜单就在第 400ms 弹出来了。
  // 拦截要一直守到这次触摸结束（pointerup / pointercancel）。
  const clearHold = () => {
    if (holdTimer !== null) {
      window.clearTimeout(holdTimer)
      holdTimer = null
    }
    window.removeEventListener('pointermove', onEarlyMove, true)
  }

  function onEarlyMove(e: PointerEvent) {
    if (e.pointerId !== pointerId) return
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > CANCEL_PX) clearHold()
  }

  function onEarlyUp(e: PointerEvent) {
    if (e.pointerId !== pointerId) return
    clearHold()
    window.removeEventListener('pointerup', onEarlyUp, true)
    window.removeEventListener('pointercancel', onEarlyUp, true)
    // 没有进入拖拽（只是点了/滚了）：抬手时才把原生手势拦截撤掉，链接也恢复
    if (!dragging) {
      restoreAnchorHrefs(dragEl)
      removePressGuards()
    }
  }

  holdTimer = window.setTimeout(() => {
    holdTimer = null
    window.removeEventListener('pointermove', onEarlyMove, true)
    window.removeEventListener('pointerup', onEarlyUp, true)
    window.removeEventListener('pointercancel', onEarlyUp, true)
    startDrag(payload, dragEl, startX, startY, pointerId)
  }, holdMs)

  window.addEventListener('pointermove', onEarlyMove, true)
  window.addEventListener('pointerup', onEarlyUp, true)
  window.addEventListener('pointercancel', onEarlyUp, true)
}

function startDrag(
  payload: DragPayload,
  dragEl: HTMLElement,
  startX: number,
  startY: number,
  pointerId: number,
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

  const setZone = (node: HTMLElement | null) => {
    if (zoneEl && zoneEl !== node) zoneEl.removeAttribute('data-dragover')
    zoneEl = node
    if (zoneEl) zoneEl.setAttribute('data-dragover', 'true')
  }

  const moveGhost = (clientX: number, clientY: number) => {
    ghost.style.transform = `translate3d(${clientX - startX}px, ${clientY - startY}px, 0) scale(1.06)`
    const hit = hitTest(clientX, clientY)
    setZone(hit.zone)
    if (clientY < EDGE_SCROLL_PX) window.scrollBy(0, -EDGE_SCROLL_STEP)
    else if (clientY > window.innerHeight - EDGE_SCROLL_PX) window.scrollBy(0, EDGE_SCROLL_STEP)
  }

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onCancel, true)
    document.removeEventListener('touchmove', onTouchMove, false)
    restoreAnchorHrefs(dragEl)
    removePressGuards()
    setZone(null)
    dragging = false
    document.body.classList.remove('onenav-touch-dragging')
    ghost.remove()
  }

  function onMove(e: PointerEvent) {
    if (e.pointerId !== pointerId) return
    moved = true
    moveGhost(e.clientX, e.clientY)
  }

  function onUp(e: PointerEvent) {
    if (e.pointerId !== pointerId) return
    const hit = moved ? hitTest(e.clientX, e.clientY) : { zone: null, target: null }
    cleanup()
    blockNextClick()
    if (hit.target && dropHandler) dropHandler(hit.target, payload)
  }

  function onCancel(e: PointerEvent) {
    if (e.pointerId !== pointerId) return
    cleanup()
    blockNextClick()
  }

  // 触屏拖拽期间必须掐掉页面滚动和下拉刷新，否则幽灵卡和页面会一起动
  function onTouchMove(e: TouchEvent) {
    e.preventDefault()
  }

  window.addEventListener('pointermove', onMove, true)
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', onCancel, true)
  document.addEventListener('touchmove', onTouchMove, { passive: false })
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
