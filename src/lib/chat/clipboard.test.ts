import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyToClipboard, messageCopyText } from './clipboard'

describe('messageCopyText', () => {
  it('优先返回正文', () => {
    expect(messageCopyText({ content: '明天九点开会', mediaUrl: '/media/a.png' })).toBe('明天九点开会')
  })

  it('正文为空时退回媒体链接', () => {
    expect(messageCopyText({ content: '   ', mediaUrl: ' https://x.test/a.png ' })).toBe('https://x.test/a.png')
  })

  it('两者都没有时返回空串', () => {
    expect(messageCopyText({ content: '', mediaUrl: undefined })).toBe('')
  })

  it('去掉正文首尾空白但保留内部换行', () => {
    expect(messageCopyText({ content: '  第一行\n第二行  ' })).toBe('第一行\n第二行')
  })
})

describe('copyToClipboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('空文本直接返回 false', async () => {
    expect(await copyToClipboard('')).toBe(false)
  })

  it('安全上下文下走 Clipboard API', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    expect(await copyToClipboard('你好')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('你好')
  })

  it('Clipboard API 抛错时退回 textarea + execCommand', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    const ta = {
      value: '',
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
    }
    const execCommand = vi.fn().mockReturnValue(true)
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    vi.stubGlobal('document', {
      createElement: () => ta,
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      execCommand,
    })

    expect(await copyToClipboard('兜底')).toBe(true)
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(ta.value).toBe('兜底')
  })

  it('两种方式都不可用时返回 false', async () => {
    vi.stubGlobal('window', { isSecureContext: false })
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('document', {
      createElement: () => {
        throw new Error('no dom')
      },
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      execCommand: vi.fn(),
    })
    expect(await copyToClipboard('x')).toBe(false)
  })
})
