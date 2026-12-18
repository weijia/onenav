/**
 * 聊天后端注册表：页面只 import 这里，换后端只在这一行加。
 */

import { guestChatOidcBackend } from './backends/guest-chat-oidc'
import { guestChatRpcBackend } from './backends/guest-chat-rpc'
import type { ChatBackend } from './types'

export const CHAT_BACKENDS: Record<string, ChatBackend> = {
  // 默认：自建 Go 后端（仓库 github.com/weijia/onenav-chat），契约见 task-019 api-spec.md
  [guestChatOidcBackend.id]: guestChatOidcBackend,
  // 备选：直连 guest-chat-platform 的 Supabase RPC（保留作回退，切过去要把 baseUrl 改成 Supabase 项目地址）
  [guestChatRpcBackend.id]: guestChatRpcBackend,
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
