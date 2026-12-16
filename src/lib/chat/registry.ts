/**
 * 聊天后端注册表：页面只 import 这里，换后端只在这一行加。
 */

import { guestChatOidcBackend } from './backends/guest-chat-oidc'
import type { ChatBackend } from './types'

export const CHAT_BACKENDS: Record<string, ChatBackend> = {
  [guestChatOidcBackend.id]: guestChatOidcBackend,
  // 以后换后端只加一行：matrixBackend / selfHostedBackend …
}

export const DEFAULT_CHAT_BACKEND_ID = guestChatOidcBackend.id

export function getChatBackend(id: string): ChatBackend | undefined {
  return CHAT_BACKENDS[id]
}

export function listChatBackends(): ChatBackend[] {
  return Object.values(CHAT_BACKENDS)
}

/** 页面用这个拿后端：找不到就退回默认，避免配置里存了旧 id 时整页崩掉 */
export function resolveChatBackend(id?: string | null): ChatBackend {
  return (id && CHAT_BACKENDS[id]) || CHAT_BACKENDS[DEFAULT_CHAT_BACKEND_ID]
}
