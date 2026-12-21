/**
 * 首个后端适配器：guest-chat-platform 的「类 OIDC」接口。
 *
 * 契约：agent-todo `tasks/2026/12/task-019/api-spec.md`。
 * 只依赖 `fetch` 与 Web Crypto（PKCE），不引任何 npm 依赖；
 * `sender_id` 永远不发（服务端决定），`listMessages` 只传 `after` / `limit`。
 */

import {
  ChatApiError,
  type BeginLoginResult,
  type ChatBackend,
  type ChatCapabilities,
  type ChatIdentity,
  type ChatMediaRef,
  type ChatMessage,
  type ChatMessagePage,
  type ChatRoomSummary,
  type ChatSession,
  type GuestJoinInput,
  type ListMessagesQuery,
  type SubscribeOptions,
} from '../types'
import { createPkcePair, type PkcePair } from '../pkce'
import {
  clearPkceDraft,
  readPkceDraft,
  readSession,
  writePkceDraft,
  writeSession,
  getVisitorId,
  type PkceDraft,
} from '../storage'

export interface GuestChatDeps {
  fetchImpl: typeof fetch
  now: () => number
  createPkce: () => Promise<PkcePair>
  storage: {
    readSession(): ChatSession | null
    writeSession(session: ChatSession): void
    readPkceDraft(): PkceDraft | null
    writePkceDraft(draft: PkceDraft): void
    clearPkceDraft(): void
    getVisitorId(): string
  }
}

const DEFAULT_DEPS: GuestChatDeps = {
  fetchImpl: (...args) => fetch(...args),
  now: () => Date.now(),
  createPkce: createPkcePair,
  storage: {
    readSession,
    writeSession,
    readPkceDraft,
    writePkceDraft,
    clearPkceDraft,
    getVisitorId,
  },
}

export const GUEST_CHAT_BACKEND_ID = 'guest-chat-oidc'

const CAPABILITIES: ChatCapabilities = {
  login: true,
  guestJoin: true,
  requiresBaseUrl: true,
  realtime: 'poll',
  media: true,
  deleteMessage: false,
  canLock: true,
  canCreateRoom: true,
  canExport: true,
  canDeleteRoom: true,
}

/** 只按 MIME 前缀判断，交给服务端再做真实类型嗅探 */
function mediaKindOf(mime: string): 'image' | 'video' | 'audio' | null {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return null
}

interface TokenResponse {
  access_token: string
  token_type: string
  expires_in: number
  refresh_token?: string
  scope: string
}

function normalizeBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

function errFromResponse(payload: unknown, status: number): ChatApiError {
  const body = payload as { error?: { code?: string; message?: string } } | null
  const code = (body?.error?.code ?? 'INTERNAL_ERROR') as ChatApiError['code']
  const message = body?.error?.message ?? `HTTP ${status}`
  return new ChatApiError(code, message, status)
}

export function createGuestChatOidcBackend(overrides: Partial<GuestChatDeps> = {}): ChatBackend {
  const deps: GuestChatDeps = {
    ...DEFAULT_DEPS,
    ...overrides,
    storage: { ...DEFAULT_DEPS.storage, ...(overrides.storage ?? {}) },
  }

  /** 带 Bearer 的 JSON 请求；401 时先 refresh 一次再重试，refresh 失败 → AUTH_REQUIRED */
  async function authorized<T>(
    session: ChatSession,
    path: string,
    init: RequestInit = {},
    retried = false,
  ): Promise<T> {
    const response = await deps.fetchImpl(`${normalizeBase(session.baseUrl)}${path}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${session.accessToken}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    })
    const payload = await readJson(response)
    if (response.status === 401) {
      if (retried) throw new ChatApiError('AUTH_REQUIRED', '登录已失效', 401)
      const renewed = await refresh(session, session.clientId ?? '')
      return authorized<T>(renewed, path, init, true)
    }
    if (!response.ok) throw errFromResponse(payload, response.status)
    const envelope = payload as { data?: T } | null
    return (envelope?.data ?? (payload as T)) as T
  }

  async function tokenRequest(baseUrl: string, form: Record<string, string>): Promise<TokenResponse> {
    const body = new URLSearchParams(form).toString()
    const response = await deps.fetchImpl(`${normalizeBase(baseUrl)}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    })
    const payload = await readJson(response)
    if (!response.ok) {
      const err = payload as { error?: string; error_description?: string } | null
      const code = err?.error === 'invalid_grant' ? 'AUTH_REQUIRED' : 'VALIDATION_ERROR'
      throw new ChatApiError(code as ChatApiError['code'], err?.error_description ?? 'token 请求失败', response.status)
    }
    return payload as TokenResponse
  }

  function toSession(
    baseUrl: string,
    clientId: string,
    token: TokenResponse,
    identity: ChatIdentity,
    inviteCode?: string,
  ): ChatSession {
    return {
      backendId: GUEST_CHAT_BACKEND_ID,
      baseUrl: normalizeBase(baseUrl),
      identity,
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
      expiresAt: deps.now() + token.expires_in * 1000,
      scopes: token.scope.split(/\s+/).filter(Boolean),
      ...(inviteCode ? { inviteCode } : {}),
      clientId,
    }
  }

  async function fetchIdentity(session: ChatSession): Promise<ChatIdentity> {
    return authorized<ChatIdentity>(session, '/api/v1/me')
  }

  async function refresh(session: ChatSession, clientId: string): Promise<ChatSession> {
    let token: TokenResponse
    if (session.identity.kind === 'guest') {
      // 访客没有 refresh_token：用同一个 visitorId + 同邀请码重新换 token（服务端会复用 participant）
      if (!session.inviteCode) throw new ChatApiError('AUTH_REQUIRED', '缺少邀请码，请重新进入房间', 401)
      token = await tokenRequest(session.baseUrl, {
        grant_type: 'urn:guest-chat:invite',
        client_id: clientId,
        invite_code: session.inviteCode,
        nickname: session.identity.nickname,
        visitor_id: session.identity.visitorId,
      })
    } else {
      if (!session.refreshToken) throw new ChatApiError('AUTH_REQUIRED', '没有 refresh_token', 401)
      token = await tokenRequest(session.baseUrl, {
        grant_type: 'refresh_token',
        refresh_token: session.refreshToken,
        client_id: clientId,
      })
    }
    const next = toSession(session.baseUrl, clientId, token, session.identity, session.inviteCode)
    deps.storage.writeSession(next)
    return next
  }

  return {
    id: GUEST_CHAT_BACKEND_ID,
    label: '自建后端（OAuth PKCE + /api/v1）',

    capabilities: () => CAPABILITIES,

    async beginLogin(baseUrl, clientId, redirectUri): Promise<BeginLoginResult> {
      const pkce = await deps.createPkce()
      deps.storage.writePkceDraft({
        state: pkce.state,
        verifier: pkce.verifier,
        redirectUri,
        createdAt: deps.now(),
      })
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: 'chat.read chat.write',
        state: pkce.state,
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
      })
      return {
        authorizeUrl: `${normalizeBase(baseUrl)}/oauth/authorize?${params.toString()}`,
        state: pkce.state,
      }
    },

    async completeLogin(baseUrl, clientId, redirectUri, params): Promise<ChatSession> {
      const error = params.get('error')
      if (error) {
        deps.storage.clearPkceDraft()
        throw new ChatApiError('AUTH_REQUIRED', params.get('error_description') ?? error, 400)
      }
      const code = params.get('code')
      const state = params.get('state')
      const draft = deps.storage.readPkceDraft()
      if (!code) throw new ChatApiError('INVALID_REQUEST', '回调缺少 code', 400)
      if (!draft || draft.state !== state || draft.redirectUri !== redirectUri) {
        // state 不匹配 = 可能是 CSRF 或被别的标签页拿走了草稿：绝不拿它换 token
        throw new ChatApiError('INVALID_REQUEST', 'state 不匹配，请重新登录', 400)
      }
      const token = await tokenRequest(baseUrl, {
        grant_type: 'authorization_code',
        code,
        code_verifier: draft.verifier,
        client_id: clientId,
        redirect_uri: redirectUri,
      })
      deps.storage.clearPkceDraft()
      const provisional = toSession(baseUrl, clientId, token, { kind: 'user', id: '', username: '' })
      const identity = await fetchIdentity(provisional)
      const session = { ...provisional, identity }
      deps.storage.writeSession(session)
      return session
    },

    async guestLogin(baseUrl, clientId, input: GuestJoinInput): Promise<ChatSession> {
      const token = await tokenRequest(baseUrl, {
        grant_type: 'urn:guest-chat:invite',
        client_id: clientId,
        invite_code: input.inviteCode.trim(),
        nickname: input.nickname.trim(),
        visitor_id: input.visitorId,
      })
      const provisional = toSession(baseUrl, clientId, token, {
        kind: 'guest',
        visitorId: input.visitorId,
        roomId: '',
        participantId: '',
        nickname: input.nickname.trim(),
      }, input.inviteCode.trim())
      const identity = await fetchIdentity(provisional)
      const session = { ...provisional, identity }
      deps.storage.writeSession(session)
      return session
    },

    async refresh(session, clientId): Promise<ChatSession> {
      return refresh(session, clientId)
    },

    async logout(session, clientId): Promise<void> {
      try {
        if (session.refreshToken) {
          await deps.fetchImpl(`${normalizeBase(session.baseUrl)}/oauth/revoke`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: session.refreshToken, client_id: clientId }).toString(),
          })
        }
      } catch {
        /* 撤销失败不影响本地登出 */
      }
    },

    async me(session): Promise<ChatIdentity> {
      return fetchIdentity(session)
    },

    async listRooms(session): Promise<ChatRoomSummary[]> {
      // 一次多拿点：房间多了之后靠页面本地搜索过滤，避免翻页
      const rooms = await authorized<ChatRoomSummary[]>(session, '/api/v1/rooms?limit=500')
      return Array.isArray(rooms) ? rooms : []
    },

    async listMessages(session, query: ListMessagesQuery): Promise<ChatMessagePage> {
      const params = new URLSearchParams()
      if (query.after) params.set('after', query.after)
      params.set('limit', String(query.limit ?? 50))
      const page = await authorized<ChatMessagePage>(
        session,
        `/api/v1/rooms/${encodeURIComponent(query.roomId)}/messages?${params.toString()}`,
      )
      return {
        messages: page.messages ?? [],
        nextCursor: page.nextCursor ?? null,
        hasMore: page.hasMore ?? false,
      }
    },

    async sendText(session, roomId, content): Promise<ChatMessage> {
      // 只发 content：sender 由服务端按 token 决定，客户端伪造 sender_id 一律无效
      return authorized<ChatMessage>(
        session,
        `/api/v1/rooms/${encodeURIComponent(roomId)}/messages`,
        { method: 'POST', body: JSON.stringify({ content }) },
      )
    },

    /** 图片/视频/语音：先传二进制拿到 mediaUrl，再发一条媒体消息 */
    async sendMedia(session, roomId, file, caption = ''): Promise<ChatMessage> {
      const kind = mediaKindOf(file.type)
      if (!kind) throw new ChatApiError('VALIDATION_ERROR', `不支持的文件类型：${file.type || '未知'}`, 400)

      const form = new FormData()
      form.append('file', file, file.name)
      const uploadResp = await deps.fetchImpl(
        `${normalizeBase(session.baseUrl)}/api/v1/rooms/${encodeURIComponent(roomId)}/media?kind=${kind}`,
        {
          method: 'POST',
          // 不能手动设 Content-Type，浏览器要自己带 multipart boundary
          headers: { Authorization: `Bearer ${session.accessToken}` },
          body: form,
        },
      )
      const uploadPayload = await readJson(uploadResp)
      if (uploadResp.status === 401) throw new ChatApiError('AUTH_REQUIRED', '登录已失效，请重新登录', 401)
      if (!uploadResp.ok) throw errFromResponse(uploadPayload, uploadResp.status)
      const ref = (uploadPayload as { data?: ChatMediaRef } | null)?.data
      if (!ref?.mediaUrl) throw new ChatApiError('INTERNAL_ERROR', '上传成功但没有返回 mediaUrl', uploadResp.status)

      return authorized<ChatMessage>(
        session,
        `/api/v1/rooms/${encodeURIComponent(roomId)}/messages`,
        { method: 'POST', body: JSON.stringify({ content: caption.trim(), messageType: ref.messageType, mediaUrl: ref.mediaUrl }) },
      )
    },

    /** 导出：后端直接返回 HTML，这里只负责拿 Blob 交给页面下载 */
    async exportRoom(session, roomId, start?: Date, end?: Date): Promise<Blob> {
      const params = new URLSearchParams({ format: 'html' })
      if (start) params.set('startTime', start.toISOString())
      if (end) params.set('endTime', end.toISOString())
      const response = await deps.fetchImpl(
        `${normalizeBase(session.baseUrl)}/api/v1/rooms/${encodeURIComponent(roomId)}/export?${params.toString()}`,
        { headers: { Authorization: `Bearer ${session.accessToken}` } },
      )
      if (!response.ok) throw errFromResponse(await readJson(response), response.status)
      return await response.blob()
    },

    async setRoomLock(session, roomId, locked): Promise<ChatRoomSummary> {
      return authorized<ChatRoomSummary>(
        session,
        `/api/v1/rooms/${encodeURIComponent(roomId)}/${locked ? 'lock' : 'unlock'}`,
        { method: 'POST' },
      )
    },

    /** 删除房间：默认下线（可恢复），purge=true 彻底删除（仅管理员） */
    async deleteRoom(session, roomId, opts): Promise<void> {
      const query = opts?.purge ? '?purge=1' : ''
      await authorized<unknown>(session, `/api/v1/rooms/${encodeURIComponent(roomId)}${query}`, {
        method: 'DELETE',
      })
    },

    /** 恢复被下线的房间 */
    async restoreRoom(session, roomId): Promise<ChatRoomSummary> {
      return authorized<ChatRoomSummary>(
        session,
        `/api/v1/rooms/${encodeURIComponent(roomId)}/restore`,
        { method: 'POST' },
      )
    },

    /** 匿名建房：不带 Authorization，只用服务端的 IP 限流兜底 */
    async createRoom(baseUrl, name): Promise<ChatRoomSummary> {
      const response = await deps.fetchImpl(`${normalizeBase(baseUrl)}/api/v1/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      const payload = await readJson(response)
      if (!response.ok) throw errFromResponse(payload, response.status)
      const envelope = payload as { data?: ChatRoomSummary } | null
      const room = envelope?.data
      if (!room?.id) throw new ChatApiError('INTERNAL_ERROR', '服务端没有返回房间信息', response.status)
      return room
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
          const page = await this.listMessages(session, { roomId: options.roomId, after: cursor, limit: 50 })
          if (page.messages.length > 0 || page.hasMore) {
            cursor = page.nextCursor ?? cursor
            onPage(page)
          }
        } catch (err) {
          if (err instanceof ChatApiError && err.code === 'AUTH_REQUIRED') stopped = true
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
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export const guestChatOidcBackend = createGuestChatOidcBackend()
