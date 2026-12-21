import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronDown,
  Download,
  Image as ImageIcon,
  LogOut,
  MessageCircle,
  Mic,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  Square,
  Trash2,
  UserRound,
  Video,
  X,
} from 'lucide-react'
import {
  ChatApiError,
  type ChatIdentity,
  type ChatMessage,
  type ChatRoomSummary,
  type ChatSession,
} from '@/lib/chat/types'
import { resolveChatBackend, listChatBackends } from '@/lib/chat/registry'
import { copyToClipboard, messageCopyText } from '@/lib/chat/clipboard'
import {
  DEFAULT_CHAT_CONFIG,
  getVisitorId,
  readChatConfig,
  readSession,
  resetChatAuthState,
  writeChatConfig,
  writeSession,
  type ChatConfig,
} from '@/lib/chat/storage'

type Phase = 'loading' | 'login' | 'chat' | 'error'

function errorText(err: unknown): string {
  if (err instanceof ChatApiError) {
    if (err.code === 'NETWORK') return '连不上服务器，检查网络或后端地址'
    if (err.code === 'NOT_ROOM_MEMBER') return '你不在这个房间里'
    if (err.code === 'ROOM_LOCKED') return '房间已锁定，只能查看历史'
    if (err.code === 'NOT_FOUND') return '邀请码无效，或房间不存在'
    if (err.code === 'AUTH_REQUIRED') return '登录已失效，请重新登录，或凭邀请码进入'
    return `${err.message}（${err.code}）`
  }
  return err instanceof Error ? err.message : String(err)
}

/** 回调地址就是本页自身：去掉 query/hash，避免把 code 带进下一次授权 */
function currentRedirectUri(): string {
  const url = new URL(window.location.href)
  url.search = ''
  url.hash = ''
  return url.toString()
}

export default function ChatApp() {
  const [config, setConfig] = useState<ChatConfig>(() => readChatConfig())
  const [session, setSession] = useState<ChatSession | null>(() => readSession())
  const [rooms, setRooms] = useState<ChatRoomSummary[]>([])
  const [roomId, setRoomId] = useState<string | null>(null)
  // 房间多时的选择方式：搜索式下拉浮层，而不是一排横向 pill
  const [roomsOpen, setRoomsOpen] = useState(false)
  const [roomFilter, setRoomFilter] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ChatRoomSummary | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [lockBusy, setLockBusy] = useState(false)
  const [identity, setIdentity] = useState<ChatIdentity | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showConfig, setShowConfig] = useState(false)
  const [inviteCode, setInviteCode] = useState('')
  const [nickname, setNickname] = useState('')
  const [newRoomName, setNewRoomName] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  // 单条消息的复制反馈：{id, text}，1.6 秒后自动收回
  const [copyTip, setCopyTip] = useState<{ id: string; text: string } | null>(null)
  const copyTipTimerRef = useRef<number | null>(null)
  const [uploading, setUploading] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportFrom, setExportFrom] = useState('')
  const [exportTo, setExportTo] = useState('')
  const [exporting, setExporting] = useState(false)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const videoInputRef = useRef<HTMLInputElement | null>(null)
  const audioInputRef = useRef<HTMLInputElement | null>(null)
  // 网页内录音（MediaRecorder）：点麦克风开录，再点方块结束并发送
  const [recording, setRecording] = useState(false)
  const [recordSecs, setRecordSecs] = useState(0)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordChunksRef = useRef<Blob[]>([])
  const recordStreamRef = useRef<MediaStream | null>(null)
  const recordTimerRef = useRef<number | null>(null)
  const recordIntentRef = useRef<'send' | 'cancel'>('send')
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const backend = useMemo(() => resolveChatBackend(config.backendId), [config.backendId])
  const capabilities = backend.capabilities()

  const needsBaseUrl = capabilities.requiresBaseUrl && !config.baseUrl.trim()

  /** 登录成功后的统一入口：写 session、拉房间、进聊天 */
  const enterChat = useCallback(
    async (next: ChatSession) => {
      writeSession(next)
      setSession(next)
      setIdentity(next.identity)
      const list = await backend.listRooms(next)
      setRooms(list)
      // 管理员的列表里可能混着已下线的房间，默认别落在那种房间里
      const initial =
        next.identity.kind === 'guest'
          ? next.identity.roomId
          : list.find((r) => r.isActive !== false)?.id ?? list[0]?.id ?? null
      setRoomId(initial)
      setPhase('chat')
    },
    [backend],
  )

  // 启动：① 回调里的 code 先换 token ② 有 session 就验一次 /me ③ 否则去登录页
  useEffect(() => {
    let cancelled = false
    const boot = async () => {
      if (needsBaseUrl) {
        setPhase('login')
        return
      }
      const params = new URLSearchParams(window.location.search)
      try {
        if (params.get('code') || params.get('error')) {
          const next = await backend.completeLogin(config.baseUrl, config.clientId, currentRedirectUri(), params)
          window.history.replaceState(null, '', currentRedirectUri())
          if (!cancelled) await enterChat(next)
          return
        }
        const stored = readSession()
        if (stored) {
          try {
            const me = await backend.me(stored)
            if (!cancelled) await enterChat({ ...stored, identity: me })
            return
          } catch (err) {
            if (err instanceof ChatApiError && err.code === 'AUTH_REQUIRED') resetChatAuthState()
            throw err
          }
        }
        if (!cancelled) setPhase('login')
      } catch (err) {
        if (!cancelled) {
          setError(errorText(err))
          setPhase('login')
        }
      }
    }
    void boot()
    return () => {
      cancelled = true
    }
    // 只随 baseUrl / clientId 变化重跑，避免刷新会话时反复换 token
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.baseUrl, config.clientId, config.backendId])

  // 进房就拉第一页 + 订阅增量；切房或换 session 时重置
  useEffect(() => {
    if (phase !== 'chat' || !session || !roomId) return
    let cancelled = false
    let unsubscribe: (() => void) | null = null
    setMessages([])

    const load = async () => {
      try {
        const page = await backend.listMessages(session, { roomId, limit: 50 })
        if (cancelled) return
        setMessages(page.messages)
        if (backend.subscribe) {
          unsubscribe = backend.subscribe(session, { roomId, after: page.nextCursor, intervalMs: 4000 }, (delta) => {
            setMessages((prev) => mergeMessages(prev, delta.messages))
          })
        }
      } catch (err) {
        if (!cancelled) setError(errorText(err))
      }
    }
    void load()
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [phase, session, roomId, backend])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length])

  const handleStartLogin = async () => {
    setBusy(true)
    setError(null)
    try {
      const redirectUri = currentRedirectUri()
      const { authorizeUrl } = await backend.beginLogin(config.baseUrl, config.clientId, redirectUri)
      window.location.href = authorizeUrl
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  const handleGuestJoin = async () => {
    setBusy(true)
    setError(null)
    try {
      const visitorId = getVisitorId()
      const next = await backend.guestLogin(config.baseUrl, config.clientId, {
        inviteCode,
        nickname: nickname.trim() || '访客',
        visitorId,
      })
      await enterChat(next)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  /** 匿名建房：先建再立刻以访客身份进房，不需要任何账号 */
  const handleCreateRoom = async () => {
    if (!backend.createRoom) return
    setBusy(true)
    setError(null)
    try {
      const room = await backend.createRoom(config.baseUrl, newRoomName.trim())
      if (!room.inviteCode) throw new ChatApiError('INTERNAL_ERROR', '服务端没有返回邀请码')
      setInviteCode(room.inviteCode)
      const next = await backend.guestLogin(config.baseUrl, config.clientId, {
        inviteCode: room.inviteCode,
        nickname: nickname.trim() || '访客',
        visitorId: getVisitorId(),
      })
      setNewRoomName('')
      await enterChat(next)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSend = async () => {
    const content = draft.trim()
    const room = rooms.find((r) => r.id === roomId)
    // 锁房时前端也拦一层；真正的判定在服务端（ROOM_LOCKED 403）
    if (!session || !roomId || !content || sending || room?.status === 'locked') return
    setSending(true)
    setError(null)
    setDraft('')
    try {
      const message = await backend.sendText(session, roomId, content)
      setMessages((prev) => mergeMessages(prev, [message]))
    } catch (err) {
      setDraft(content)
      setError(errorText(err))
      // 别人刚锁的房：把本地状态同步成 locked，避免继续白试
      if (err instanceof ChatApiError && err.code === 'ROOM_LOCKED') {
        setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, status: 'locked' } : r)))
      }
    } finally {
      setSending(false)
    }
  }

  /** 复制单条消息的文本（媒体消息没有文字时退回它的链接） */
  const handleCopyMessage = useCallback(async (m: ChatMessage) => {
    const text = messageCopyText(m)
    if (!text) return
    const ok = await copyToClipboard(text)
    setCopyTip({ id: m.id, text: ok ? '已复制' : '复制失败' })
    if (copyTipTimerRef.current !== null) window.clearTimeout(copyTipTimerRef.current)
    copyTipTimerRef.current = window.setTimeout(() => {
      setCopyTip(null)
      copyTipTimerRef.current = null
    }, 1600)
  }, [])

  useEffect(() => {
    return () => {
      if (copyTipTimerRef.current !== null) window.clearTimeout(copyTipTimerRef.current)
    }
  }, [])

  /** 图片/视频/语音：选中文件后直接上传 + 发送，草稿里已输入的文字作为说明 */
  const handlePickMedia = async (file: File | null) => {
    if (!file || !session || !roomId || !backend.sendMedia || uploading) return
    const room = rooms.find((r) => r.id === roomId)
    if (room?.status === 'locked') return
    setUploading(true)
    setError(null)
    try {
      const message = await backend.sendMedia(session, roomId, file, draft.trim())
      setDraft('')
      setMessages((prev) => mergeMessages(prev, [message]))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setUploading(false)
    }
  }

  /** 录音收尾：释放麦克风、清计时器、复位状态 */
  const cleanupRecording = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current)
      recordTimerRef.current = null
    }
    recordStreamRef.current?.getTracks().forEach((t) => t.stop())
    recordStreamRef.current = null
    recorderRef.current = null
    recordChunksRef.current = []
    setRecording(false)
    setRecordSecs(0)
  }, [])

  /** 录音点开始；浏览器不支持就直接退回"选文件上传" */
  const startRecording = async () => {
    if (!session || !roomId || !backend.sendMedia || uploading || recording) return
    const room = rooms.find((r) => r.id === roomId)
    if (room?.status === 'locked') return
    const supported =
      typeof MediaRecorder !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function'
    if (!supported) {
      audioInputRef.current?.click()
      return
    }
    setError(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      recordStreamRef.current = stream
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) =>
        MediaRecorder.isTypeSupported(t),
      )
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      recorderRef.current = rec
      recordChunksRef.current = []
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) recordChunksRef.current.push(e.data)
      }
      rec.onstop = () => {
        const intent = recordIntentRef.current
        const type = (rec.mimeType || 'audio/webm').split(';')[0]
        const blob = new Blob(recordChunksRef.current, { type })
        cleanupRecording()
        if (intent === 'cancel' || blob.size === 0) return
        const ext = type.includes('mp4')
          ? 'm4a'
          : type.includes('ogg')
            ? 'ogg'
            : type.includes('wav')
              ? 'wav'
              : 'webm'
        const file = new File([blob], `voice-${Date.now()}.${ext}`, { type })
        void handlePickMedia(file)
      }
      rec.start(1000)
      setRecording(true)
      setRecordSecs(0)
      const startedAt = Date.now()
      recordTimerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAt) / 1000)
        setRecordSecs(secs)
        // 单条语音最长 5 分钟，到点自动结束并发送
        if (secs >= 300 && recorderRef.current?.state === 'recording') {
          recordIntentRef.current = 'send'
          recorderRef.current.stop()
        }
      }, 500)
    } catch (err) {
      cleanupRecording()
      const name = (err as { name?: string } | null)?.name
      setError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? '麦克风权限被拒绝，可在浏览器地址栏的权限设置里允许后重试，或改用上传音频文件'
          : name === 'NotFoundError'
            ? '没有检测到可用的麦克风设备'
            : '启动录音失败，可改用上传音频文件',
      )
    }
  }

  /** 结束录音：send=true 结束并发送，false 丢弃 */
  const stopRecording = (send: boolean) => {
    const rec = recorderRef.current
    if (!rec) {
      cleanupRecording()
      return
    }
    recordIntentRef.current = send ? 'send' : 'cancel'
    if (rec.state !== 'inactive') rec.stop()
    else cleanupRecording()
  }

  // 卸载/切房时别留着麦克风在录音
  useEffect(() => () => cleanupRecording(), [cleanupRecording])

  /** 导出：默认导出全部，也可只导某个时间区间（和后端 export 接口对齐） */
  const handleExport = async () => {
    if (!session || !roomId || !backend.exportRoom || exporting) return
    setExporting(true)
    setError(null)
    try {
      const start = exportFrom ? new Date(exportFrom) : undefined
      const end = exportTo ? new Date(exportTo) : undefined
      const blob = await backend.exportRoom(session, roomId, start, end)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `chat-${(activeRoom?.name ?? 'room').replace(/[\\/:*?"<>|]/g, '_')}-${new Date()
        .toISOString()
        .slice(0, 10)}.html`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
      setExportOpen(false)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setExporting(false)
    }
  }

  const activeRoom = rooms.find((r) => r.id === roomId) ?? null
  const roomLocked = activeRoom?.status === 'locked'
  const canLock = Boolean(identity?.kind === 'user' && backend.capabilities().canLock && backend.setRoomLock)
  /** 管理员：后端会返回全部房间，并允许在任意房间发言 */
  const isAdmin = identity?.kind === 'user' && (identity.isAdmin === true || identity.role === 'admin')
  /** 删除房间入口：目前只给管理员（后端还允许房间创建者，但线上房间 creator 都是空的） */
  const canDeleteRoom = Boolean(isAdmin && capabilities.canDeleteRoom && backend.deleteRoom)

  /** 搜索过滤后的房间列表（房间多了靠它找） */
  const filteredRooms = useMemo(() => {
    const q = roomFilter.trim().toLowerCase()
    if (!q) return rooms
    return rooms.filter(
      (r) => r.name.toLowerCase().includes(q) || (r.inviteCode ?? '').toLowerCase().includes(q),
    )
  }, [rooms, roomFilter])

  const inactiveRoomCount = rooms.filter((r) => r.isActive === false).length

  /** 删完当前房间后挑一个还能进的房间 */
  const fallbackRoomId = (removedId: string) =>
    rooms.find((r) => r.id !== removedId && r.isActive !== false)?.id ?? null

  const handleDeleteRoom = async (room: ChatRoomSummary, purge: boolean) => {
    if (!session || !backend.deleteRoom) return
    setDeleteBusy(true)
    setError(null)
    try {
      await backend.deleteRoom(session, room.id, { purge })
      if (purge) {
        setRooms((prev) => prev.filter((r) => r.id !== room.id))
      } else {
        setRooms((prev) => prev.map((r) => (r.id === room.id ? { ...r, isActive: false } : r)))
      }
      if (roomId === room.id) setRoomId(fallbackRoomId(room.id))
      setDeleteTarget(null)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setDeleteBusy(false)
    }
  }

  const handleRestoreRoom = async (room: ChatRoomSummary) => {
    if (!session || !backend.restoreRoom) return
    setError(null)
    try {
      const updated = await backend.restoreRoom(session, room.id)
      setRooms((prev) => prev.map((r) => (r.id === room.id ? { ...r, ...updated, isActive: true } : r)))
    } catch (err) {
      setError(errorText(err))
    }
  }

  const handleToggleLock = async () => {
    if (!session || !roomId || !backend.setRoomLock) return
    setLockBusy(true)
    setError(null)
    try {
      const updated = await backend.setRoomLock(session, roomId, !roomLocked)
      setRooms((prev) => prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLockBusy(false)
    }
  }

  const handleLogout = async () => {
    if (session) await backend.logout(session, config.clientId)
    resetChatAuthState()
    setSession(null)
    setIdentity(null)
    setMessages([])
    setRooms([])
    setRoomId(null)
    setPhase('login')
  }

  return (
    <div className="h-full flex flex-col bg-[#0b1020] text-white/90">
      <div className="flex items-center gap-2 px-4 py-2 text-xs text-white/50 border-b border-white/10">
        <MessageCircle className="w-4 h-4" />
        <span>聊天</span>
        {identity && (
          <span className="ml-1 px-1.5 py-0.5 rounded bg-white/10 text-white/70">
            {identity.kind === 'guest' ? `访客 · ${identity.nickname}` : identity.username}
          </span>
        )}
        {isAdmin && (
          <span className="px-1.5 py-0.5 rounded bg-violet-500/25 text-violet-200/90" title="管理员：可见全部房间，可在任意房间发言">
            管理员
          </span>
        )}
        {phase === 'chat' && roomLocked && (
          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200/90">已锁定</span>
        )}
        <span className="ml-auto flex items-center gap-1">
          {phase === 'chat' && capabilities.canExport && backend.exportRoom && (
            <button
              onClick={() => setExportOpen((v) => !v)}
              className="px-2 py-1 rounded hover:bg-white/10"
              title="导出聊天记录（图片/视频/语音带链接）"
            >
              <Download className="w-4 h-4" />
            </button>
          )}
          {phase === 'chat' && canLock && (
            <button
              onClick={() => void handleToggleLock()}
              disabled={lockBusy}
              className="px-2 py-1 rounded hover:bg-white/10 disabled:opacity-40"
              title={roomLocked ? '解锁房间（恢复收发）' : '锁定房间（停止收发，历史可读）'}
            >
              {lockBusy ? '…' : roomLocked ? '解锁' : '锁定'}
            </button>
          )}
          <button onClick={() => setShowConfig((v) => !v)} className="px-2 py-1 rounded hover:bg-white/10" title="后端设置">
            <Settings2 className="w-4 h-4" />
          </button>
          {phase === 'chat' && (
            <button onClick={() => void handleLogout()} className="px-2 py-1 rounded hover:bg-white/10" title="退出">
              <LogOut className="w-4 h-4" />
            </button>
          )}
        </span>
      </div>

      {showConfig && (
        <ConfigPanel
          config={config}
          onChange={(next) => {
            setConfig(next)
            writeChatConfig(next)
            resetChatAuthState()
            setSession(null)
            setPhase('login')
          }}
          onClose={() => setShowConfig(false)}
        />
      )}

      {exportOpen && (
        <div className="mx-4 mt-3 rounded-xl bg-white/5 p-3 space-y-2 text-xs shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-white/50">导出聊天记录</span>
            <button onClick={() => setExportOpen(false)} className="ml-auto px-2 py-1 rounded hover:bg-white/10 text-white/50">
              收起
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1">
              <span className="text-white/50">起</span>
              <input
                type="datetime-local"
                value={exportFrom}
                onChange={(e) => setExportFrom(e.target.value)}
                className="bg-white/10 rounded px-2 py-1 outline-none"
              />
            </label>
            <label className="flex items-center gap-1">
              <span className="text-white/50">止</span>
              <input
                type="datetime-local"
                value={exportTo}
                onChange={(e) => setExportTo(e.target.value)}
                className="bg-white/10 rounded px-2 py-1 outline-none"
              />
            </label>
            <button
              onClick={() => void handleExport()}
              disabled={exporting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 disabled:opacity-40"
            >
              {exporting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              导出 HTML
            </button>
          </div>
          <p className="text-white/35 leading-relaxed">
            不填时间就是全部记录；导出的 HTML 里图片/视频/语音用服务器链接，直接在浏览器打开即可查看。
          </p>
        </div>
      )}

      {error && (
        <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-rose-500/15 text-rose-200 text-xs break-words">{error}</div>
      )}

      {phase === 'loading' && <div className="flex-1 flex items-center justify-center text-white/40 text-sm">正在连接…</div>}

      {phase === 'login' && (
        <div className="flex-1 overflow-y-auto px-4 py-6 space-y-4">
          {needsBaseUrl ? (
            <p className="text-sm text-white/60">先在设置里填后端地址（例如 https://chat.example.com），再登录或作为访客进房。</p>
          ) : (
            <>
              {capabilities.login && (
                <section className="space-y-2">
                  <h3 className="text-sm text-white/50">账号登录</h3>
                  <p className="text-xs text-white/40 leading-relaxed">
                    跳到后端授权页登录，成功后自动带回本页。浏览器只保存 access / refresh token。
                  </p>
                  <button
                    onClick={() => void handleStartLogin()}
                    disabled={busy}
                    className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-gradient-to-br from-sky-500 to-indigo-600 text-sm disabled:opacity-50"
                  >
                    去登录 <ArrowRight className="w-4 h-4" />
                  </button>
                </section>
              )}

              {capabilities.guestJoin && (
                <section className="space-y-2 pt-4 border-t border-white/10">
                  <h3 className="text-sm text-white/50">访客进房（不需要账号）</h3>
                  <div className="flex flex-wrap gap-2">
                    <input
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      placeholder="邀请码"
                      className="px-3 py-2 rounded-lg bg-white/10 text-sm w-40 outline-none placeholder:text-white/30"
                    />
                    <input
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                      placeholder="昵称（可留空）"
                      maxLength={24}
                      className="px-3 py-2 rounded-lg bg-white/10 text-sm w-40 outline-none placeholder:text-white/30"
                    />
                    <button
                      onClick={() => void handleGuestJoin()}
                      disabled={busy || !inviteCode.trim()}
                      className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-white/10 text-sm hover:bg-white/15 disabled:opacity-40"
                    >
                      <UserRound className="w-4 h-4" /> 进入
                    </button>
                  </div>
                  <p className="text-xs text-white/35">凭邀请码即可进入，不需要密码；换房请重新输入该房邀请码。</p>
                </section>
              )}

              {capabilities.canCreateRoom && backend.createRoom && (
                <section className="space-y-2 pt-4 border-t border-white/10">
                  <h3 className="text-sm text-white/50">没有邀请码？新建一个房间</h3>
                  <div className="flex flex-wrap gap-2">
                    <input
                      value={newRoomName}
                      onChange={(e) => setNewRoomName(e.target.value)}
                      placeholder="房间名（1-40 字）"
                      maxLength={40}
                      className="px-3 py-2 rounded-lg bg-white/10 text-sm w-56 outline-none placeholder:text-white/30"
                    />
                    <button
                      onClick={() => void handleCreateRoom()}
                      disabled={busy || !newRoomName.trim()}
                      className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-gradient-to-br from-emerald-500 to-teal-600 text-sm disabled:opacity-40"
                    >
                      <Plus className="w-4 h-4" /> 创建并进入
                    </button>
                  </div>
                  <p className="text-xs text-white/35">
                    创建后自动进房，并把邀请码填在上面的输入框；把邀请码发给别人即可一起聊，全程不需要账号。
                  </p>
                </section>
              )}
            </>
          )}
        </div>
      )}

      {phase === 'chat' && (
        <>
          {(rooms.length > 1 || isAdmin) && (
            <div className="px-3 py-2 border-b border-white/10 shrink-0">
              <button
                onClick={() => setRoomsOpen((v) => !v)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/10 text-xs"
                title="切换房间"
              >
                <MessageCircle className="w-3.5 h-3.5 opacity-60 shrink-0" />
                <span className="truncate text-white/85">{activeRoom?.name ?? '选择房间'}</span>
                {activeRoom?.isActive === false && (
                  <span className="px-1 rounded bg-rose-500/20 text-rose-200/80 text-[10px]">已删除</span>
                )}
                <span className="ml-auto text-white/40 whitespace-nowrap">
                  {rooms.length} 间{inactiveRoomCount > 0 ? `（${inactiveRoomCount} 已删）` : ''}
                </span>
                <ChevronDown className={`w-3.5 h-3.5 opacity-60 shrink-0 transition-transform ${roomsOpen ? 'rotate-180' : ''}`} />
              </button>

              {roomsOpen && (
                <div className="mt-2 rounded-xl bg-white/5 border border-white/10 overflow-hidden">
                  <div className="flex items-center gap-2 px-2 py-2 border-b border-white/10">
                    <Search className="w-3.5 h-3.5 text-white/35 shrink-0" />
                    <input
                      value={roomFilter}
                      onChange={(e) => setRoomFilter(e.target.value)}
                      placeholder="搜索房间名 / 邀请码"
                      className="flex-1 min-w-0 bg-transparent text-xs outline-none placeholder:text-white/25"
                    />
                    {roomFilter && (
                      <button onClick={() => setRoomFilter('')} className="text-white/35 hover:text-white/70">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="max-h-[46vh] overflow-y-auto divide-y divide-white/5">
                    {filteredRooms.length === 0 && (
                      <div className="py-6 text-center text-xs text-white/30">没有匹配的房间</div>
                    )}
                    {filteredRooms.map((room) => {
                      const deleted = room.isActive === false
                      return (
                        <div
                          key={room.id}
                          className={`flex items-center gap-1 px-2 py-1.5 ${
                            room.id === roomId ? 'bg-sky-500/15' : 'hover:bg-white/5'
                          } ${deleted ? 'opacity-55' : ''}`}
                        >
                          <button
                            onClick={() => {
                              setRoomId(room.id)
                              setRoomsOpen(false)
                            }}
                            className="flex-1 min-w-0 text-left"
                          >
                            <div className="text-xs text-white/85 truncate">{room.name}</div>
                            <div className="text-[10px] text-white/35 truncate">
                              {deleted ? '已删除（可恢复）' : formatTime(room.lastMessageAt ?? '')}
                              {room.inviteCode ? ` · ${room.inviteCode}` : ''}
                            </div>
                          </button>
                          {deleted ? (
                            canDeleteRoom && (
                              <button
                                onClick={() => void handleRestoreRoom(room)}
                                className="p-1.5 rounded hover:bg-white/10 text-white/45 hover:text-emerald-300"
                                title="恢复房间"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )
                          ) : (
                            canDeleteRoom && (
                              <button
                                onClick={() => setDeleteTarget(room)}
                                className="p-1.5 rounded hover:bg-white/10 text-white/45 hover:text-rose-300"
                                title="删除房间"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )
                          )}
                        </div>
                      )
                    })}
                  </div>
                  <div className="px-2 py-1.5 text-[10px] text-white/25 border-t border-white/10">
                    {isAdmin ? '管理员可见全部房间，可在任意房间发言' : '只显示你参与过的房间'}
                  </div>
                </div>
              )}
            </div>
          )}

          {deleteTarget && (
            <div className="mx-3 mt-2 rounded-xl bg-rose-500/10 border border-rose-400/25 p-3 text-xs shrink-0">
              <div className="text-rose-200/90">
                删除房间「{deleteTarget.name}」？
              </div>
              <div className="mt-1 text-white/45">
                移出列表后可以恢复；彻底删除会把房间、全部消息和上传的图片/视频/语音一起清掉，无法找回。
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  disabled={deleteBusy}
                  onClick={() => void handleDeleteRoom(deleteTarget, false)}
                  className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 disabled:opacity-40"
                >
                  移出列表（可恢复）
                </button>
                <button
                  disabled={deleteBusy}
                  onClick={() => void handleDeleteRoom(deleteTarget, true)}
                  className="px-2.5 py-1 rounded bg-rose-500/25 hover:bg-rose-500/35 text-rose-100 disabled:opacity-40"
                >
                  彻底删除
                </button>
                <button
                  disabled={deleteBusy}
                  onClick={() => setDeleteTarget(null)}
                  className="px-2.5 py-1 rounded hover:bg-white/10 text-white/50"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
            {messages.length === 0 && <div className="text-center text-white/30 text-sm py-10">还没有消息，说点什么吧</div>}
            {messages.map((m) => {
              const mine = identity
                ? identity.kind === 'guest'
                  ? m.sender.id === identity.participantId
                  : m.sender.id === identity.id
                : false
              return (
                <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[78%] rounded-2xl px-3 py-2 text-sm leading-relaxed ${mine ? 'bg-sky-500/25' : 'bg-white/8'}`}>
                    {!mine && <div className="text-[11px] text-white/45 mb-0.5">{m.sender.name}</div>}
                    {m.messageType === 'image' && m.mediaUrl && (
                      <a href={m.mediaUrl} target="_blank" rel="noreferrer">
                        <img src={m.mediaUrl} alt={m.content || '图片'} loading="lazy" className="max-w-full rounded-xl mb-1" />
                      </a>
                    )}
                    {m.messageType === 'video' && m.mediaUrl && (
                      <video controls preload="metadata" className="max-w-full rounded-xl mb-1">
                        <source src={m.mediaUrl} />
                      </video>
                    )}
                    {m.messageType === 'audio' && m.mediaUrl && (
                      <audio controls preload="metadata" className="w-full mb-1">
                        <source src={m.mediaUrl} />
                      </audio>
                    )}
                    {m.content && <div className="whitespace-pre-wrap break-words">{m.content}</div>}
                    <div className="flex items-center gap-2 mt-1">
                      {messageCopyText(m) !== '' && (
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(m)}
                          title="复制这条消息"
                          className={`text-[10px] leading-none transition px-1.5 py-1 -ml-1 rounded hover:bg-white/5 ${
                            copyTip?.id === m.id
                              ? copyTip.text === '已复制'
                                ? 'text-emerald-300/80'
                                : 'text-rose-300/80'
                              : 'text-white/25 hover:text-white/70 active:text-white/85'
                          }`}
                        >
                          {copyTip?.id === m.id ? copyTip.text : '复制'}
                        </button>
                      )}
                      <span className="text-[10px] text-white/30 ml-auto">{formatTime(m.createdAt)}</span>
                    </div>
                  </div>
                </div>
              )
            })}
            <div ref={bottomRef} />
          </div>

          {roomLocked && (
            <div className="shrink-0 px-4 py-2 text-xs text-amber-200/80 bg-amber-500/10 border-t border-amber-400/15">
              房间已锁定，暂停收发新消息；历史仍可读
            </div>
          )}

          {recording && (
            <div className="shrink-0 px-3 pt-2 flex items-center gap-2 text-xs text-rose-200">
              <span className="w-2 h-2 rounded-full bg-rose-400 animate-pulse" />
              <span>
                录音中 {Math.floor(recordSecs / 60)}:{String(recordSecs % 60).padStart(2, '0')}
              </span>
              <span className="text-white/35 hidden sm:inline">再点方块结束并发送</span>
              <button
                onClick={() => audioInputRef.current?.click()}
                className="ml-auto px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-white/60"
              >
                上传音频
              </button>
              <button
                onClick={() => stopRecording(false)}
                className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white/80"
              >
                取消
              </button>
            </div>
          )}

          <div className="shrink-0 px-3 py-3 border-t border-white/10 flex items-end gap-2">
            {capabilities.media && backend.sendMedia && (
              <>
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    void handlePickMedia(e.target.files?.[0] ?? null)
                    e.target.value = ''
                  }}
                />
                <input
                  ref={videoInputRef}
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm"
                  className="hidden"
                  onChange={(e) => {
                    void handlePickMedia(e.target.files?.[0] ?? null)
                    e.target.value = ''
                  }}
                />
                <input
                  ref={audioInputRef}
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={(e) => {
                    void handlePickMedia(e.target.files?.[0] ?? null)
                    e.target.value = ''
                  }}
                />
                <div className="flex flex-col gap-1">
                  {[
                    { ref: imageInputRef, icon: <ImageIcon className="w-4 h-4" />, title: '发送图片（≤8MB）' },
                    { ref: videoInputRef, icon: <Video className="w-4 h-4" />, title: '发送视频（≤80MB）' },
                  ].map((item, idx) => (
                    <button
                      key={idx}
                      onClick={() => item.ref.current?.click()}
                      disabled={roomLocked || uploading}
                      className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 flex items-center justify-center disabled:opacity-40"
                      title={item.title}
                    >
                      {item.icon}
                    </button>
                  ))}
                  <button
                    onClick={() => (recording ? stopRecording(true) : void startRecording())}
                    disabled={roomLocked || uploading}
                    className={`w-7 h-7 rounded-lg flex items-center justify-center disabled:opacity-40 ${
                      recording
                        ? 'bg-rose-500/80 hover:bg-rose-500 ring-2 ring-rose-400/40'
                        : 'bg-white/5 hover:bg-white/10'
                    }`}
                    title={recording ? '结束并发送语音' : '点按录音发语音，再点方块结束发送'}
                  >
                    {recording ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-4 h-4" />}
                  </button>
                  {recording && (
                    <button
                      onClick={() => stopRecording(false)}
                      className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 flex items-center justify-center"
                      title="取消录音"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </>
            )}
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={roomLocked}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleSend()
                }
              }}
              rows={1}
              maxLength={4000}
              placeholder={roomLocked ? '房间已锁定，暂时不能发言' : '输入消息，Enter 发送'}
              className="flex-1 max-h-32 resize-none px-3 py-2 rounded-xl bg-white/10 text-sm outline-none placeholder:text-white/30 disabled:opacity-50"
            />
            <button
              onClick={() => void handleSend()}
              disabled={sending || roomLocked || !draft.trim()}
              className="w-9 h-9 rounded-xl bg-sky-500/80 hover:bg-sky-500 flex items-center justify-center disabled:opacity-40"
              title="发送"
            >
              {sending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function ConfigPanel({
  config,
  onChange,
  onClose,
}: {
  config: ChatConfig
  onChange: (next: ChatConfig) => void
  onClose: () => void
}) {
  return (
    <div className="mx-4 mt-3 rounded-xl bg-white/5 p-3 space-y-2 text-xs shrink-0">
      <div className="flex items-center gap-2">
        <span className="text-white/50">后端</span>
        <select
          value={config.backendId}
          onChange={(e) => onChange({ ...config, backendId: e.target.value })}
          className="bg-white/10 rounded px-2 py-1 outline-none"
        >
          {listChatBackends().map((b) => (
            <option key={b.id} value={b.id} className="bg-[#0b1020]">
              {b.label}
            </option>
          ))}
        </select>
        <button onClick={onClose} className="ml-auto px-2 py-1 rounded hover:bg-white/10 text-white/50">
          收起
        </button>
      </div>
      <label className="flex items-center gap-2">
        <span className="text-white/50 w-14 shrink-0">地址</span>
        <input
          value={config.baseUrl}
          onChange={(e) => onChange({ ...config, baseUrl: e.target.value.trim() })}
          placeholder="https://chat.example.com"
          className="flex-1 bg-white/10 rounded px-2 py-1 outline-none placeholder:text-white/30"
        />
      </label>
      <label className="flex items-center gap-2">
        <span className="text-white/50 w-14 shrink-0">client_id</span>
        <input
          value={config.clientId}
          onChange={(e) => onChange({ ...config, clientId: e.target.value.trim() })}
          placeholder={DEFAULT_CHAT_CONFIG.clientId}
          className="flex-1 bg-white/10 rounded px-2 py-1 outline-none placeholder:text-white/30"
        />
      </label>
      <p className="text-white/35 leading-relaxed">换后端只会清掉本机会话与 PKCE 草稿，不会动书签与布局。</p>
    </div>
  )
}

/** 按 id 去重并保持时间顺序：轮询返回的增量可能和本地刚发出的那条重叠 */
function mergeMessages(prev: ChatMessage[], next: ChatMessage[]): ChatMessage[] {
  if (next.length === 0) return prev
  const seen = new Set(prev.map((m) => m.id))
  const merged = [...prev]
  for (const m of next) {
    if (seen.has(m.id)) continue
    seen.add(m.id)
    merged.push(m)
  }
  merged.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  return merged
}

function formatTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

