/**
 * onenav 聊天应用的后端适配接口。
 *
 * 这一层是**故意**和具体服务解耦的：页面只认 `ChatBackend` 与这些类型，
 * 换后端（guest-chat-platform / 自建 / 别的服务）只加一个适配器，页面组件一行不改。
 * 契约文档见 agent-todo `tasks/2026/12/task-019/onenav-chat-backend.md`。
 */

export type ChatKind = 'user' | 'guest'

export interface ChatUserIdentity {
  kind: 'user'
  id: string
  username: string
  /** 服务端角色；admin 可看到并进入所有房间 */
  role?: string
  /** 是否管理员（后端算好的便捷标记） */
  isAdmin?: boolean
}

export interface ChatGuestIdentity {
  kind: 'guest'
  visitorId: string
  roomId: string
  participantId: string
  nickname: string
}

export type ChatIdentity = ChatUserIdentity | ChatGuestIdentity

export interface ChatRoomSummary {
  id: string
  name: string
  inviteCode?: string
  createdAt?: string
  lastMessageAt?: string
  isActive?: boolean
  /** 锁房：locked 时只能读历史，发消息会被服务端拒绝（ROOM_LOCKED） */
  status?: 'active' | 'locked'
  /** 锁定时间（ISO）；未锁定时为空 */
  lockedAt?: string | null
}

export interface ChatMessageSender {
  /** 服务端给出的 participant id */
  id: string
  /** 已剥掉 `访客_<visitorId>_` 前缀的展示名 */
  name: string
  kind: ChatKind
}

export interface ChatMessage {
  id: string
  roomId: string
  sender: ChatMessageSender
  content: string
  messageType: 'text' | 'image' | 'video' | 'audio'
  mediaUrl?: string | null
  createdAt: string
}

/** 媒体上传成功后的引用（后端 /media 接口返回） */
export interface ChatMediaRef {
  mediaUrl: string
  messageType: 'image' | 'video' | 'audio'
  size?: number
  contentType?: string
}

export interface ChatMessagePage {
  messages: ChatMessage[]
  nextCursor: string | null
  hasMore: boolean
}

export interface ChatSession {
  backendId: string
  baseUrl: string
  identity: ChatIdentity
  /** 访客 token 也有 */
  accessToken: string
  refreshToken?: string
  /** epoch ms */
  expiresAt: number
  scopes: string[]
  /**
   * 访客专用：进房用的邀请码。
   * 访客没有 refresh_token，续期只能用「同 visitorId + 同邀请码」重新换 token，
   * 所以它必须跟着 session 一起留在本机（不是秘密，房间也能看到）。
   */
  inviteCode?: string
  /** 签发这条 session 的 client_id，续期/撤销时要用（页面不必再传） */
  clientId?: string
}

export interface ChatCapabilities {
  /** 是否支持账号登录（授权码 + PKCE） */
  login: boolean
  /** 是否支持匿名访客凭邀请码进入 */
  guestJoin: boolean
  /** 是否需要用户手动填 API base */
  requiresBaseUrl: boolean
  realtime: 'none' | 'poll' | 'sse'
  media: boolean
  deleteMessage: boolean
  /** 是否支持房主/管理员锁房（后端有 /rooms/:id/lock|unlock 才置 true） */
  canLock: boolean
  /** 是否支持匿名创建房间（后端有匿名 POST /api/v1/rooms 才置 true） */
  canCreateRoom?: boolean
  /** 是否支持导出聊天记录（后端有 GET /rooms/:id/export 才置 true） */
  canExport?: boolean
  /** 是否支持删除房间（后端有 DELETE /rooms/:id 才置 true） */
  canDeleteRoom?: boolean
}

export interface GuestJoinInput {
  inviteCode: string
  nickname: string
  visitorId: string
}

export interface BeginLoginResult {
  authorizeUrl: string
  state: string
}

export interface ListMessagesQuery {
  roomId: string
  after?: string | null
  limit?: number
}

export interface SubscribeOptions {
  roomId: string
  after?: string | null
  intervalMs?: number
}

export interface ChatBackend {
  readonly id: string
  readonly label: string
  capabilities(): ChatCapabilities

  beginLogin(baseUrl: string, clientId: string, redirectUri: string): Promise<BeginLoginResult>
  completeLogin(baseUrl: string, clientId: string, redirectUri: string, params: URLSearchParams): Promise<ChatSession>
  guestLogin(baseUrl: string, clientId: string, input: GuestJoinInput): Promise<ChatSession>

  refresh(session: ChatSession, clientId: string): Promise<ChatSession>
  logout(session: ChatSession, clientId: string): Promise<void>

  me(session: ChatSession): Promise<ChatIdentity>
  listRooms(session: ChatSession): Promise<ChatRoomSummary[]>
  listMessages(session: ChatSession, query: ListMessagesQuery): Promise<ChatMessagePage>
  sendText(session: ChatSession, roomId: string, content: string): Promise<ChatMessage>

  /** 锁房 / 解锁；后端不支持时不要实现（`capabilities().canLock === false`） */
  setRoomLock?(session: ChatSession, roomId: string, locked: boolean): Promise<ChatRoomSummary>

  /**
   * 删除房间。默认只下线（可恢复）；`purge: true` 是彻底删除（房间 + 消息 + 媒体）。
   * 后端不支持时不要实现（`capabilities().canDeleteRoom` 为假）。
   */
  deleteRoom?(session: ChatSession, roomId: string, opts?: { purge?: boolean }): Promise<void>

  /** 恢复被下线的房间（管理员/创建者）。 */
  restoreRoom?(session: ChatSession, roomId: string): Promise<ChatRoomSummary>

  /**
   * 匿名建房：不需要 session / 登录，只要房间名，返回带邀请码的房间。
   * 后端不支持时不要实现（`capabilities().canCreateRoom === false`）。
   */
  createRoom?(baseUrl: string, name: string): Promise<ChatRoomSummary>

  /**
   * 发图片/视频/语音：内部先上传再落消息，页面只给 File。
   * 后端不支持时不要实现（`capabilities().media === false`）。
   */
  sendMedia?(session: ChatSession, roomId: string, file: File, caption?: string): Promise<ChatMessage>

  /**
   * 导出聊天记录：返回可直接下载的 HTML Blob（时间区间为空表示不限）。
   * 后端不支持时不要实现（`capabilities().canExport === false`）。
   */
  exportRoom?(session: ChatSession, roomId: string, start?: Date, end?: Date): Promise<Blob>

  subscribe?(session: ChatSession, options: SubscribeOptions, onPage: (page: ChatMessagePage) => void): () => void
}

/** 页面只认 `code`，不认文案 */
export type ChatErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_INVITE'
  | 'NICKNAME_INVALID'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'TOKEN_EXPIRED'
  | 'INVALID_TOKEN'
  | 'ROOM_LOCKED'
  | 'NOT_ROOM_MEMBER'
  | 'INSUFFICIENT_SCOPE'
  | 'NOT_FOUND'
  | 'RATE_LIMIT_EXCEEDED'
  | 'AUTH_REQUIRED'
  | 'NETWORK'
  | 'INTERNAL_ERROR'

export class ChatApiError extends Error {
  readonly code: ChatErrorCode
  readonly status: number

  constructor(code: ChatErrorCode, message: string, status = 0) {
    super(message)
    this.name = 'ChatApiError'
    this.code = code
    this.status = status
  }
}

export function isChatApiError(error: unknown, code?: ChatErrorCode): error is ChatApiError {
  return error instanceof ChatApiError && (!code || error.code === code)
}
