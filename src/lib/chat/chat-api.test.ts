/**
 * `guest-chat-oidc` 适配器的契约测试：不是测「服务端对不对」，
 * 而是测「页面依赖的那一层接口行为」是否符合 api-spec.md。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { createGuestChatOidcBackend } from './backends/guest-chat-oidc'
import type { PkceDraft } from './storage'
import type { ChatSession } from './types'
import { createPkcePair, isValidVerifier, sha256Base64Url } from './pkce'

interface Call {
  url: string
  init?: RequestInit
}

function makeHarness(options: { tokenStatuses?: number[] } = {}) {
  const calls: Call[] = []
  let session: ChatSession | null = null
  let draft: PkceDraft | null = null
  let tokenCalls = 0
  const tokenStatuses = options.tokenStatuses ?? []

  const routes: { match: (url: string) => boolean; handle: (call: Call) => Response }[] = []

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    for (const route of routes) {
      if (route.match(url)) return route.handle({ url, init })
    }
    return new Response(JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'no route' } }), { status: 404 })
  }) as unknown as typeof fetch

  const backend = createGuestChatOidcBackend({
    fetchImpl,
    now: () => 1_000_000,
    createPkce: async () => {
      const pair = await createPkcePair()
      return pair
    },
    storage: {
      readSession: () => session,
      writeSession: (next) => {
        session = next
      },
      readPkceDraft: () => draft,
      writePkceDraft: (next) => {
        draft = next
      },
      clearPkceDraft: () => {
        draft = null
      },
      getVisitorId: () => 'visitor-fixed',
    },
  })

  return {
    backend,
    calls,
    routes,
    getSession: () => session,
    setSession: (next: ChatSession | null) => {
      session = next
    },
    getDraft: () => draft,
    setDraft: (next: PkceDraft | null) => {
      draft = next
    },
    nextTokenStatus: () => tokenStatuses[tokenCalls++] ?? 200,
  }
}

const BASE = 'https://chat.example.com'

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ success: true, data, timestamp: '2026-12-16T04:00:00.000Z' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function tokenBody(overrides: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      access_token: 'access-1',
      token_type: 'Bearer',
      expires_in: 900,
      refresh_token: 'refresh-1',
      scope: 'chat.read chat.write',
      ...overrides,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

describe('chat/pkce', () => {
  it('verifier 43–128 字符且 challenge = base64url(sha256(verifier))', async () => {
    const pair = await createPkcePair()
    expect(isValidVerifier(pair.verifier)).toBe(true)
    expect(pair.challenge).toBe(await sha256Base64Url(pair.verifier))
    expect(pair.challenge).not.toContain('=')
    expect(pair.state.length).toBeGreaterThan(10)
  })

  it('拒绝非法 verifier（太短 / 非法字符）', () => {
    expect(isValidVerifier('short')).toBe(false)
    expect(isValidVerifier('a'.repeat(42))).toBe(false)
    expect(isValidVerifier(`${'a'.repeat(42)}!`)).toBe(false)
    expect(isValidVerifier('a'.repeat(43))).toBe(true)
  })
})

describe('guest-chat-oidc 适配器', () => {
  let h: ReturnType<typeof makeHarness>

  beforeEach(() => {
    h = makeHarness()
  })

  it('beginLogin 生成的授权链接带齐 PKCE 参数，verifier 落在本地草稿里', async () => {
    const result = await h.backend.beginLogin(BASE, 'onenav-chat', 'https://nav.example/apps/chat/index.html')
    const url = new URL(result.authorizeUrl)
    expect(url.origin + url.pathname).toBe(`${BASE}/oauth/authorize`)
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe('onenav-chat')
    expect(url.searchParams.get('redirect_uri')).toBe('https://nav.example/apps/chat/index.html')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('state')).toBe(result.state)
    const draft = h.getDraft()!
    expect(isValidVerifier(draft.verifier)).toBe(true)
    expect(url.searchParams.get('code_challenge')).toBe(await sha256Base64Url(draft.verifier))
  })

  it('completeLogin 的 state 与草稿不符时直接拒绝，不发 token 请求', async () => {
    const { state } = await h.backend.beginLogin(BASE, 'onenav-chat', 'https://nav.example/apps/chat/index.html')
    const params = new URLSearchParams({ code: 'code-1', state: `${state}-tampered` })
    await expect(
      h.backend.completeLogin(BASE, 'onenav-chat', 'https://nav.example/apps/chat/index.html', params),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(h.calls).toHaveLength(0)
  })

  it('completeLogin 成功：用 verifier 换 token，再拿 /api/v1/me 补身份，草稿被清掉', async () => {
    h.routes.push({ match: (u) => u.endsWith('/oauth/token'), handle: () => tokenBody() })
    h.routes.push({ match: (u) => u.endsWith('/api/v1/me'), handle: () => json({ kind: 'user', id: 'u-1', username: 'alice' }) })
    const { state } = await h.backend.beginLogin(BASE, 'onenav-chat', 'https://nav.example/apps/chat/index.html')
    const verifier = h.getDraft()!.verifier
    const session = await h.backend.completeLogin(
      BASE,
      'onenav-chat',
      'https://nav.example/apps/chat/index.html',
      new URLSearchParams({ code: 'code-1', state }),
    )
    expect(session.identity).toMatchObject({ kind: 'user', username: 'alice' })
    expect(session.accessToken).toBe('access-1')
    expect(session.expiresAt).toBe(1_000_000 + 900_000)
    const form = String(h.calls[0].init?.body)
    expect(form).toContain(`code_verifier=${verifier}`)
    expect(form).toContain('grant_type=authorization_code')
    expect(h.getDraft()).toBeNull()
  })

  it('401 时自动 refresh 一次并重试成功', async () => {
    let attempts = 0
    h.routes.push({
      match: (u) => u.endsWith('/api/v1/rooms?limit=500'),
      handle: () => {
        attempts += 1
        return attempts === 1
          ? new Response(JSON.stringify({ success: false, error: { code: 'TOKEN_EXPIRED', message: 'exp' } }), { status: 401 })
          : json([{ id: 'r1', name: 'room 1' }])
      },
    })
    h.routes.push({ match: (u) => u.endsWith('/oauth/token'), handle: () => tokenBody({ access_token: 'access-2' }) })
    const session: ChatSession = {
      backendId: 'guest-chat-oidc',
      baseUrl: BASE,
      clientId: 'onenav-chat',
      identity: { kind: 'user', id: 'u-1', username: 'alice' },
      accessToken: 'access-old',
      refreshToken: 'refresh-1',
      expiresAt: 0,
      scopes: ['chat.read', 'chat.write'],
    }
    const rooms = await h.backend.listRooms(session)
    expect(rooms).toEqual([{ id: 'r1', name: 'room 1' }])
    // 刷新后的 session 写回存储
    expect(h.getSession()?.accessToken).toBe('access-2')
  })

  it('refresh 也失败时抛 AUTH_REQUIRED（页面据此清 session 回登录页）', async () => {
    h.routes.push({
      match: (u) => u.endsWith('/api/v1/rooms?limit=500'),
      handle: () => new Response(JSON.stringify({ success: false, error: { code: 'INVALID_TOKEN', message: 'bad' } }), { status: 401 }),
    })
    h.routes.push({
      match: (u) => u.endsWith('/oauth/token'),
      handle: () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }),
    })
    const session: ChatSession = {
      backendId: 'guest-chat-oidc',
      baseUrl: BASE,
      clientId: 'onenav-chat',
      identity: { kind: 'user', id: 'u-1', username: 'alice' },
      accessToken: 'access-old',
      refreshToken: 'rotated-away',
      expiresAt: 0,
      scopes: ['chat.read'],
    }
    await expect(h.backend.listRooms(session)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
  })

  it('访客 guestLogin 不走 refresh_token：用 visitor_id + 邀请码换 token，身份从 /me 读', async () => {
    h.routes.push({ match: (u) => u.endsWith('/oauth/token'), handle: () => tokenBody({ refresh_token: undefined, expires_in: 43200, scope: 'chat.guest chat.read chat.write' }) })
    h.routes.push({
      match: (u) => u.endsWith('/api/v1/me'),
      handle: () => json({ kind: 'guest', visitorId: 'v-1', roomId: 'room-1', participantId: 'p-1', nickname: '小明' }),
    })
    const session = await h.backend.guestLogin(BASE, 'onenav-chat', {
      inviteCode: 'ABC123',
      nickname: '小明',
      visitorId: 'v-1',
    })
    const form = String(h.calls[0].init?.body)
    expect(form).toContain('grant_type=urn%3Aguest-chat%3Ainvite')
    expect(form).toContain('invite_code=ABC123')
    expect(form).toContain('visitor_id=v-1')
    expect(session.refreshToken).toBeUndefined()
    expect(session.inviteCode).toBe('ABC123')
    expect(session.identity).toMatchObject({ kind: 'guest', nickname: '小明' })
    expect(session.expiresAt).toBe(1_000_000 + 43_200_000)
  })

  it('sendText 只发 content（不带 sender_id），返回服务端给的消息形状', async () => {
    h.routes.push({
      match: (u) => u.includes('/messages') && (h.calls.at(-1)?.init?.method ?? 'GET') === 'POST',
      handle: () =>
        json({
          id: 'm-1',
          roomId: 'room-1',
          sender: { id: 'p-1', name: '小明', kind: 'guest' },
          content: 'hi',
          messageType: 'text',
          mediaUrl: null,
          createdAt: '2026-12-16T04:00:00.000Z',
        }),
    })
    const session: ChatSession = {
      backendId: 'guest-chat-oidc',
      baseUrl: BASE,
      clientId: 'onenav-chat',
      identity: { kind: 'guest', visitorId: 'v-1', roomId: 'room-1', participantId: 'p-1', nickname: '小明' },
      accessToken: 'guest-token',
      expiresAt: 9_000_000,
      scopes: ['chat.guest'],
    }
    const message = await h.backend.sendText(session, 'room-1', 'hi')
    expect(message).toMatchObject({ id: 'm-1', content: 'hi', messageType: 'text' })
    expect(message.sender).toMatchObject({ kind: 'guest' })
    const body = JSON.parse(String(h.calls[0].init?.body))
    expect(body).toEqual({ content: 'hi' })
  })

  it('deleteRoom 走 DELETE /api/v1/rooms/{id}，purge 时带 ?purge=1', async () => {
    h.routes.push({
      match: (u) => u.includes('/api/v1/rooms/room-1'),
      handle: () => json({ ok: true, roomId: 'room-1', purged: false }),
    })
    const session: ChatSession = {
      backendId: 'guest-chat-oidc',
      baseUrl: BASE,
      clientId: 'onenav-chat',
      identity: { kind: 'user', id: 'u-1', username: 'rich', role: 'admin', isAdmin: true },
      accessToken: 'access-admin',
      refreshToken: 'refresh-1',
      expiresAt: 0,
      scopes: ['chat.read', 'chat.write'],
    }
    await h.backend.deleteRoom!(session, 'room-1')
    expect(h.calls.at(-1)?.url).toContain('/api/v1/rooms/room-1')
    expect(h.calls.at(-1)?.url).not.toContain('purge')
    expect(h.calls.at(-1)?.init?.method).toBe('DELETE')

    await h.backend.deleteRoom!(session, 'room-1', { purge: true })
    expect(h.calls.at(-1)?.url).toContain('?purge=1')
  })

  it('游标推进：两页拼起来不漏不重，nextCursor 原样回传给服务端', async () => {    let page = 0
    h.routes.push({
      match: (u) => u.includes('/messages'),
      handle: () => {
        page += 1
        if (page === 1) {
          return json({
            messages: [
              { id: 'm-1', roomId: 'r', sender: { id: 'p', name: 'a', kind: 'guest' }, content: 'one', messageType: 'text', createdAt: '2026-12-16T04:00:00.000Z' },
              { id: 'm-2', roomId: 'r', sender: { id: 'p', name: 'a', kind: 'guest' }, content: 'two', messageType: 'text', createdAt: '2026-12-16T04:00:00.000Z' },
            ],
            nextCursor: 'cursor-1',
            hasMore: true,
          })
        }
        return json({ messages: [], nextCursor: 'cursor-1', hasMore: false })
      },
    })
    const session = {
      backendId: 'guest-chat-oidc',
      baseUrl: BASE,
      clientId: 'onenav-chat',
      identity: { kind: 'guest', visitorId: 'v', roomId: 'r', participantId: 'p', nickname: 'a' },
      accessToken: 't',
      expiresAt: 9_000_000,
      scopes: ['chat.read'],
    } satisfies ChatSession
    const first = await h.backend.listMessages(session, { roomId: 'r' })
    const second = await h.backend.listMessages(session, { roomId: 'r', after: first.nextCursor })
    expect(first.messages.map((m) => m.id)).toEqual(['m-1', 'm-2'])
    expect(second.messages).toEqual([])
    expect(h.calls[1].url).toContain('after=cursor-1')
  })

  it('契约兜底：任何后端都应满足的基本形状（能力位与列表返回类型）', () => {
    expect(h.backend.capabilities()).toMatchObject({ login: true, guestJoin: true, realtime: 'poll' })
    expect(typeof h.backend.me).toBe('function')
    expect(typeof h.backend.sendText).toBe('function')
  })
})
