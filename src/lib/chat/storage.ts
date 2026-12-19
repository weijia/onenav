/**
 * 聊天页的本地存储（只放 localStorage，不碰 PouchDB / 不随配置同步）。
 *
 * 键与 agent-todo `onenav-chat-backend.md` §3 对齐；切换后端只清 `session` 与 `pkce`。
 */

import type { ChatIdentity, ChatSession } from './types'
import { randomUuid } from './pkce'

export const CHAT_STORAGE_KEYS = {
  config: 'onenav-chat:config',
  session: 'onenav-chat:session',
  pkce: 'onenav-chat:pkce',
  visitorId: 'onenav-chat:visitorId',
} as const

export interface ChatConfig {
  backendId: string
  baseUrl: string
  clientId: string
}

export interface PkceDraft {
  state: string
  verifier: string
  redirectUri: string
  createdAt: number
}

/** 自建 Go 后端的线上地址：已部署在服务器 Docker 上，由 Caddy 自动签发 Let's Encrypt 证书 */
export const CHAT_PRODUCTION_BASE_URL = 'https://tencent-225.weijia.net.eu.org'

/**
 * 默认后端地址：本地跑 `vite dev`（localhost/127.0.0.1）时指向本机 8080，
 * 其余情况（GitHub Pages 等线上环境）直接连已部署的服务，用户打开就能登录，无需手工填地址。
 */
function defaultBaseUrl(): string {
  return isLocalHost() ? 'http://localhost:8080' : CHAT_PRODUCTION_BASE_URL
}

export const DEFAULT_CHAT_CONFIG: ChatConfig = {
  backendId: 'guest-chat-oidc',
  baseUrl: defaultBaseUrl(),
  clientId: 'onenav-chat',
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 存不下就算了，页面会退回「未登录」态 */
  }
}

/** 当前页面是否在本机开发环境（vite dev / 本地预览）打开 */
function isLocalHost(): boolean {
  try {
    const host = window.location.hostname
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0'
  } catch {
    return false
  }
}

const LOCAL_BASE_URLS = ['http://localhost:8080', 'http://127.0.0.1:8080']

export function readChatConfig(): ChatConfig {
  const stored = readJson<Partial<ChatConfig>>(CHAT_STORAGE_KEYS.config)
  const merged = { ...DEFAULT_CHAT_CONFIG, ...(stored ?? {}) }
  // 旧版本把默认地址写成 localhost:8080，线上打开时会一直连不上：
  // 线上环境（非本机）遇到本机地址就换成线上地址，本机开发则保留用户自己填的值。
  if (!isLocalHost() && LOCAL_BASE_URLS.includes(merged.baseUrl.trim())) {
    return { ...merged, baseUrl: CHAT_PRODUCTION_BASE_URL }
  }
  return merged
}

export function writeChatConfig(config: ChatConfig): void {
  writeJson(CHAT_STORAGE_KEYS.config, config)
}

export function readSession(): ChatSession | null {
  const stored = readJson<ChatSession>(CHAT_STORAGE_KEYS.session)
  if (!stored || typeof stored.accessToken !== 'string' || !stored.identity) return null
  return stored
}

export function writeSession(session: ChatSession): void {
  writeJson(CHAT_STORAGE_KEYS.session, session)
}

export function clearSession(): void {
  try {
    localStorage.removeItem(CHAT_STORAGE_KEYS.session)
  } catch {
    /* ignore */
  }
}

export function readPkceDraft(): PkceDraft | null {
  return readJson<PkceDraft>(CHAT_STORAGE_KEYS.pkce)
}

export function writePkceDraft(draft: PkceDraft): void {
  writeJson(CHAT_STORAGE_KEYS.pkce, draft)
}

export function clearPkceDraft(): void {
  try {
    localStorage.removeItem(CHAT_STORAGE_KEYS.pkce)
  } catch {
    /* ignore */
  }
}

/** 访客 UUID：首次生成后长期保留（与原站 visitorId 语义一致，但键名独立） */
export function getVisitorId(): string {
  try {
    const existing = localStorage.getItem(CHAT_STORAGE_KEYS.visitorId)
    if (existing) return existing
    const id = randomUuid()
    localStorage.setItem(CHAT_STORAGE_KEYS.visitorId, id)
    return id
  } catch {
    return randomUuid()
  }
}

/** 切换后端：只清会话与 PKCE 草稿，保留 config（含用户填的 baseUrl）与 visitorId */
export function resetChatAuthState(): void {
  clearSession()
  clearPkceDraft()
}

/** 访客身份是否属于当前房间（访客 token 换房间时提示重新进） */
export function guestRoomOf(identity: ChatIdentity): string | null {
  return identity.kind === 'guest' ? identity.roomId : null
}
