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

export const DEFAULT_CHAT_CONFIG: ChatConfig = {
  backendId: 'guest-chat-oidc',
  // 自建 Go 后端地址（本地默认；部署后改成自己的域名，例如 https://chat.example.com）
  baseUrl: 'http://localhost:8080',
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

export function readChatConfig(): ChatConfig {
  const stored = readJson<Partial<ChatConfig>>(CHAT_STORAGE_KEYS.config)
  return { ...DEFAULT_CHAT_CONFIG, ...(stored ?? {}) }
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
