/**
 * 第二个后端适配器：guest-chat-platform 的「直连 RPC」接口。
 *
 * 契约来源：guest-chat-platform 的 `supabase/manual/2026-12-18_step4*.sql`
 *   - enter_room(p_code, p_nickname, p_visitor_id, p_create)
 *   - list_messages(p_code, p_before, p_after, p_limit, p_asc)
 *   - post_message(p_code, p_participant_id, p_content, p_message_type, p_media_url, p_thumbnail_url, p_id)
 *
 * 这张表对 anon 已全部撤权，访客只能通过上面这些 security definer 函数读写；
 * 所以浏览器里带的是公开的 anon key，不带任何身份 —— 邀请码就是门票。
 *
 * 与旧 `guest-chat-oidc` 的差别：不打 `/oauth/*` 与 `/api/v1/*`（那条 Express 线上没部署），
 * 也不做真实推送（Supabase Realtime 的 broadcast 需要额外依赖），先用 4 秒轮询。
 */

import {
  ChatApiError,
  type ChatBackend,
  type ChatCapabilities,
  type ChatIdentity,
  type ChatMessage,
  type ChatMessagePage,
  type ChatRoomSummary,
  type ChatSession,
  type GuestJoinInput,
  type ListMessagesQuery,
  type SubscribeOptions,
} from '../types'

export const GUEST_CHAT_RPC_BACKEND_ID = 'guest-chat-rpc'

/** Supabase 项目地址；用户仍可在设置里改（换项目时用） */
export const DEFAULT_SUPABASE_URL = 'https://liyvthvewaqxmsbmgupb.supabase.co'

/** 公开的 anon key（角色 anon、ref 同项目）；表权限已撤销，它只能调 RPC 与 storage */
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxpeXZ0aHZld2FxeG1zYm1ndXBiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjYzOTI5MDgsImV4cCI6MjA4MTk2ODkwOH0.ZQghO2zSMsIH8W1S7Rlvrqqkzo7wRGDkzdkENh0Iiw8'

const CAPABILITIES: ChatCapabilities = {
  login: false,
  guestJoin: true,
  requiresBaseUrl: true,
  realtime: 'poll',
  media: false,
  deleteMessage: false,
  canLock: false,
}

interface EnterRoomResult {
  room_id: string
  room_name: string
  status: 'active' | 'locked'
  participant_id: string | null
  participant_name: string | null
  topic: string
}

interface RawMessageRow {
  id: string
  content: string | null
  message_type: string | null
  media_url: string | null
  thumbnail_url?: string | null
  created_at: string
  deleted_at: string | null
  sender_id: string
  sender_name: string | null
  chat_room_id: string
}

interface ListMessagesResult {
  messages: RawMessageRow[]
  next_before: string | null
  topic: string
}

interface PostMessageResult {
  message: RawMessageRow
}

function normalizeBase(baseUrl: string): string {
  return (baseUrl || DEFAULT_SUPABASE_URL).replace(/\/+$/, '')
}

/** RPC 的业务错误是 HTTP 200 + {"error":"CODE"}，必须自己判 */
function rpcError(code: string, status = 200): ChatApiError {
  switch (code) {
    case 'NOT_FOUND':
      return new ChatApiError('NOT_FOUND', '邀请码无效，或房间不存在', status)
    case 'ROOM_LOCKED':
      return new ChatApiError('ROOM_LOCKED', '房间已锁定，只能查看历史', status)
    case 'FORBIDDEN':
      return new ChatApiError('NOT_ROOM_MEMBER', '你的访客身份不属于这个房间', status)
    case 'BAD_TYPE':
    case 'EMPTY_CONTENT':
      return new ChatApiError('VALIDATION_ERROR', '消息内容不合法', status)
    default:
      return new ChatApiError('INTERNAL_ERROR', code || '未知错误', status)
  }
}

function httpError(status: number, message: string): ChatApiError {
  if (status === 401 || status === 403) return new ChatApiError('UNAUTHORIZED', message, status)
  if (status === 404) return new ChatApiError('NOT_FOUND', message, status)
  if (status === 429) return new ChatApiError('RATE_LIMIT_EXCEEDED', message, status)
  return new ChatApiError('INTERNAL_ERROR', message, status)
}

function requireGuest(session: ChatSession) {
  if (session.identity.kind !== 'guest') {
    throw new ChatApiError('AUTH_REQUIRED', '当前后端只支持访客凭邀请码进入', 401)
  }
  const code = session.inviteCode?.trim()
  if (!code) throw new ChatApiError('AUTH_REQUIRED', '缺少邀请码，请重新进入房间', 401)
  return { identity: session.identity, code }
}

function toChatMessage(row: RawMessageRow, fallbackRoomId: string): ChatMessage {
  const type = row.message_type === 'image' || row.message_type === 'video' ? row.message_type : 'text'
  return {
    id: row.id,
    // list_messages 的返回里没有 chat_room_id，用房间 id 兜底
    roomId: row.chat_room_id || fallbackRoomId,
    sender: {
      id: row.sender_id,
      name: row.sender_name?.trim() || '成员',
      kind: 'guest',
    },
    content: row.content ?? '',
    messageType: type,
    mediaUrl: row.media_url ?? null,
    createdAt: row.created_at,
  }
}

export function createGuestChatRpcBackend(): ChatBackend {
  async function rpc<T>(baseUrl: string, fn: string, body: Record<string, unknown>): Promise<T> {
    const url = `${normalizeBase(baseUrl)}/rest/v1/rpc/${fn}`
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    } catch {
      throw new ChatApiError('NETWORK', '连不上 Supabase，检查网络或项目地址')
    }

    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      const problem = payload as { message?: string; hint?: string } | null
      const message = problem?.message ?? problem?.hint ?? `HTTP ${response.status}`
      throw httpError(response.status, message)
    }
    if (payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string') {
      throw rpcError((payload as { error: string }).error)
    }
    return payload as T
  }

  function makeSession(baseUrl: string, clientId: string, input: GuestJoinInput, room: EnterRoomResult, nickname: string): ChatSession {
    return {
      backendId: GUEST_CHAT_RPC_BACKEND_ID,
      baseUrl: normalizeBase(baseUrl),
      identity: {
        kind: 'guest',
        visitorId: input.visitorId,
        roomId: room.room_id,
        participantId: room.participant_id ?? '',
        nickname: room.participant_name?.trim() || nickname,
      },
      // 这里没有真正的 token，放的是公开 anon key，只为满足会话结构
      accessToken: SUPABASE_ANON_KEY,
      expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000,
      scopes: [],
      inviteCode: input.inviteCode.trim(),
      clientId,
    }
  }

  const backend: ChatBackend = {
    id: GUEST_CHAT_RPC_BACKEND_ID,
    label: 'guest-chat-platform（直连 RPC）',

    capabilities: () => CAPABILITIES,

    async beginLogin(): Promise<never> {
      throw new ChatApiError('AUTH_REQUIRED', '当前后端只支持访客凭邀请码进入', 401)
    },

    async completeLogin(): Promise<never> {
      throw new ChatApiError('AUTH_REQUIRED', '当前后端只支持访客凭邀请码进入', 401)
    },

    async guestLogin(baseUrl, clientId, input: GuestJoinInput): Promise<ChatSession> {
      const code = input.inviteCode.trim()
      const nickname = (input.nickname || '').trim() || '访客'
      if (!code) throw new ChatApiError('VALIDATION_ERROR', '请填写邀请码', 400)

      const room = await rpc<EnterRoomResult>(baseUrl, 'enter_room', {
        p_code: code,
        p_nickname: nickname,
        p_visitor_id: input.visitorId,
        p_create: true,
      })
      if (!room?.participant_id) throw new ChatApiError('INTERNAL_ERROR', '进房失败：服务端没有返回访客身份')

      return makeSession(baseUrl, clientId, input, room, nickname)
    },

    async refresh(session: ChatSession): Promise<ChatSession> {
      return { ...session, expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000 }
    },

    async logout(): Promise<void> {
      // 没有服务端会话可撤销：进房时建的 participant 是历史记录，不随登出删除
    },

    async me(session): Promise<ChatIdentity> {
      return session.identity
    },

    async listRooms(session): Promise<ChatRoomSummary[]> {
      const { identity, code } = requireGuest(session)
      // 用 p_create=false 预检：不新建 participant，同时拿到最新的房间名与锁定态
      const peek = await rpc<EnterRoomResult>(session.baseUrl, 'enter_room', {
        p_code: code,
        p_nickname: identity.nickname,
        p_visitor_id: identity.visitorId,
        p_create: false,
      })
      return [{ id: peek.room_id, name: peek.room_name, status: peek.status }]
    },

    async listMessages(session, query: ListMessagesQuery): Promise<ChatMessagePage> {
      const { code } = requireGuest(session)
      const limit = Math.min(Math.max(query.limit ?? 50, 1), 200)
      const after = query.after?.trim() || null

      const result = await rpc<ListMessagesResult>(session.baseUrl, 'list_messages', {
        p_code: code,
        p_before: null,
        p_after: after,
        p_limit: limit,
        p_asc: Boolean(after),
      })

      const rows = (result?.messages ?? []).filter(row => !row.deleted_at)
      // RPC 内部固定按 created_at desc 聚合，界面要正序，统一自己排
      const roomId = query.roomId || (session.identity.kind === 'guest' ? session.identity.roomId : '')
      const ordered = rows
        .map(row => toChatMessage(row, roomId))
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))

      const rawCount = result?.messages?.length ?? 0
      return {
        messages: ordered,
        nextCursor: ordered.length > 0 ? ordered[ordered.length - 1].createdAt : after,
        hasMore: rawCount === limit,
      }
    },

    async sendText(session, roomId, content): Promise<ChatMessage> {
      const { identity, code } = requireGuest(session)
      const text = content.trim()
      if (!text) throw new ChatApiError('VALIDATION_ERROR', '消息不能为空', 400)

      const result = await rpc<PostMessageResult>(session.baseUrl, 'post_message', {
        p_code: code,
        p_participant_id: identity.participantId,
        p_content: text,
        p_message_type: 'text',
        p_media_url: null,
        p_thumbnail_url: null,
      })
      if (!result?.message) throw new ChatApiError('INTERNAL_ERROR', '发送失败：服务端没有返回消息')
      return toChatMessage(result.message, roomId || identity.roomId)
    },

    subscribe(session, options: SubscribeOptions, onPage): () => void {
      const intervalMs = options.intervalMs ?? 4000
      let cursor = options.after ?? null
      let inFlight = false
      let stopped = false

      const pull = async (): Promise<void> => {
        if (stopped || inFlight || document.hidden) return
        inFlight = true
        try {
          const page = await backend.listMessages(session, { roomId: options.roomId, after: cursor, limit: 50 })
          if (page.messages.length > 0) {
            cursor = page.nextCursor ?? cursor
            onPage(page)
          }
        } catch (err) {
          if (err instanceof ChatApiError && (err.code === 'AUTH_REQUIRED' || err.code === 'NOT_FOUND')) {
            stopped = true
          }
        } finally {
          inFlight = false
        }
      }

      const timer = window.setInterval(() => void pull(), intervalMs)
      const onVisible = (): void => {
        if (!document.hidden) void pull()
      }
      document.addEventListener('visibilitychange', onVisible)
      return () => {
        stopped = true
        window.clearInterval(timer)
        document.removeEventListener('visibilitychange', onVisible)
      }
    },
  }

  return backend
}

export const guestChatRpcBackend = createGuestChatRpcBackend()
