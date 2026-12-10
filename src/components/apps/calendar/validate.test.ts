import { describe, it, expect } from 'vitest'
import { hasDraftErrors, MAX_TITLE_LENGTH, validateEventDraft } from './validate'

describe('validateEventDraft', () => {
  it('合法草稿没有任何错误', () => {
    expect(validateEventDraft({ date: '2026-12-10', title: '项目周会' })).toEqual({})
    expect(hasDraftErrors(validateEventDraft({ date: '2026-12-10', title: '项目周会' }))).toBe(false)
  })

  it('空标题报错', () => {
    const errors = validateEventDraft({ date: '2026-12-10', title: '' })
    expect(errors.title).toBe('请填写标题')
    expect(errors.date).toBeUndefined()
  })

  it('纯空格标题按空处理', () => {
    expect(validateEventDraft({ date: '2026-12-10', title: '   \t ' }).title).toBe('请填写标题')
  })

  it('标题前后空格不影响长度判定', () => {
    const title = `  ${'字'.repeat(MAX_TITLE_LENGTH)}  `
    expect(validateEventDraft({ date: '2026-12-10', title })).toEqual({})
  })

  it('标题超长给出字数提示而不是静默截断', () => {
    const errors = validateEventDraft({ date: '2026-12-10', title: '字'.repeat(MAX_TITLE_LENGTH + 1) })
    expect(errors.title).toBe(`标题最多 ${MAX_TITLE_LENGTH} 字，当前 ${MAX_TITLE_LENGTH + 1} 字`)
  })

  it('空日期报错', () => {
    expect(validateEventDraft({ date: '', title: '周会' }).date).toBe('请填写有效日期（YYYY-MM-DD）')
  })

  it('不存在的日期（2 月 30 日）报错', () => {
    expect(validateEventDraft({ date: '2026-02-30', title: '周会' }).date).toBe('请填写有效日期（YYYY-MM-DD）')
  })

  it('格式不对的日期报错', () => {
    expect(validateEventDraft({ date: '2026/12/10', title: '周会' }).date).toBe('请填写有效日期（YYYY-MM-DD）')
  })

  it('日期与标题同时为空时两条错误都给', () => {
    const errors = validateEventDraft({ date: '', title: ' ' })
    expect(errors.date).toBeTruthy()
    expect(errors.title).toBe('请填写标题')
    expect(hasDraftErrors(errors)).toBe(true)
  })
})