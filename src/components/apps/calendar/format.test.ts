import { describe, it, expect } from 'vitest'
import { todayKey } from '@/lib/calendar-date'
import {
  asCategory,
  asClock,
  asDateKey,
  CALENDAR_AI_PROMPT,
  eventFingerprint,
  normalizeImportedEvent,
  parseImportText,
  SAMPLE_IMPORT_TEXT,
  splitClockRange,
} from './format'

describe('parseImportText', () => {
  it('接受对象、数组与 { events: [...] } 包装', () => {
    expect(parseImportText('{"date":"2026-12-05","title":"周会"}')).toHaveLength(1)
    expect(parseImportText('[{"title":"A"},{"title":"B"}]')).toHaveLength(2)
    expect(parseImportText('{"events":[{"title":"A"},{"title":"B"}]}')).toHaveLength(2)
    expect(parseImportText('')).toEqual([])
  })

  it('去掉 Markdown 代码围栏与前后说明文字', () => {
    const fenced = '好的，这是整理结果：\n```json\n[{"date":"2026-12-05","title":"周会"}]\n```\n希望有帮助'
    expect(parseImportText(fenced)).toHaveLength(1)
  })

  it('接受 NDJSON（每行一个 JSON）', () => {
    const ndjson = '{"date":"2026-12-05","title":"A"}\n{"date":"2026-12-06","title":"B"}'
    expect(parseImportText(ndjson)).toHaveLength(2)
  })

  it('接受「日期 | 时间 | 标题 | 分类 | 内容」文本行', () => {
    const text = '2026-12-05 | 09:30-10:30 | 项目周会 | 工作 | 确认验收标准\n2026-12-06 | 全天 | 体检 | 生活 |'
    const rows = parseImportText(text) as Record<string, unknown>[]
    expect(rows).toHaveLength(2)
    expect(rows[0].startTime).toBe('09:30')
    expect(rows[0].endTime).toBe('10:30')
    expect(rows[1].allDay).toBe(true)
    expect(normalizeImportedEvent(rows[0]).ok).toBe(true)
  })

  it('无法解析时抛出可读错误', () => {
    expect(() => parseImportText('随便一段话，不是事件')).toThrow(/无法解析/)
  })
})

describe('日期 / 时间 / 分类归一化', () => {
  it('接受中文与斜杠日期，拒绝不存在的日期', () => {
    expect(asDateKey('2026/12/5')).toBe('2026-12-05')
    expect(asDateKey('2026年12月5日')).toBe('2026-12-05')
    expect(asDateKey('2026-12-05T09:30:00+08:00')).toBe('2026-12-05')
    expect(asDateKey('2026-02-30')).toBeNull()
    expect(asDateKey('不是日期')).toBeNull()
  })

  it('时间支持 H:MM、上午/下午、ISO datetime 与范围拆分', () => {
    expect(asClock('9:05')).toBe('09:05')
    expect(asClock('下午 3:00')).toBe('15:00')
    expect(asClock('上午 12:00')).toBe('00:00')
    expect(asClock('2026-12-05T09:30:00+08:00')).toBe('09:30')
    expect(asClock('25:00')).toBeNull()
    expect(splitClockRange('09:30-10:30')).toEqual({ start: '09:30', end: '10:30' })
  })

  it('分类接受中文 label 与常见同义词，未知分类归为记录', () => {
    expect(asCategory('工作').id).toBe('work')
    expect(asCategory('会议').id).toBe('work')
    expect(asCategory('个人').id).toBe('life')
    expect(asCategory('随便什么')).toEqual({ id: 'note', warning: expect.stringContaining('记录') })
  })
})

describe('normalizeImportedEvent', () => {
  it('标准字段归一化，颜色按分类色板生成', () => {
    const r = normalizeImportedEvent({
      date: '2026-12-05',
      title: '项目周会',
      startTime: '09:30',
      endTime: '10:30',
      category: 'work',
      body: '确认验收标准',
      color: '#000000', // 导入方给的颜色一律忽略
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.event).toMatchObject({
      date: '2026-12-05',
      title: '项目周会',
      allDay: false,
      startTime: '09:30',
      endTime: '10:30',
      category: 'work',
      color: '#38bdf8',
      body: '确认验收标准',
    })
    expect(r.warnings).toEqual([])
    expect('id' in r.event).toBe(false)
  })

  it('别名、中文日期、上午/下午与描述字段', () => {
    const r = normalizeImportedEvent({
      日期: '2026年12月5日',
      标题: '复盘会',
      开始时间: '下午 3:00',
      结束时间: '16:00',
      描述: '季度复盘',
      分类: '工作',
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.event.date).toBe('2026-12-05')
    expect(r.event.startTime).toBe('15:00')
    expect(r.event.endTime).toBe('16:00')
    expect(r.event.body).toBe('季度复盘')
  })

  it('全天事件不保留起止时间；date 缺失用今天并给出提示', () => {
    const r = normalizeImportedEvent({ title: '体检', allDay: true, startTime: '08:00', endTime: '09:00' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.event.date).toBe(todayKey())
    expect(r.event.startTime).toBe('')
    expect(r.event.endTime).toBe('')
    expect(r.warnings.join('')).toContain('今天')
  })

  it('startTime 是 ISO datetime 且没有 date 时从中取日期', () => {
    const r = normalizeImportedEvent({ title: '航班', startTime: '2026-12-08T21:15:00+08:00' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.event.date).toBe('2026-12-08')
    expect(r.event.startTime).toBe('21:15')
  })

  it('缺标题 / 非法日期直接报错，不静默编造', () => {
    expect(normalizeImportedEvent({ date: '2026-12-05' })).toMatchObject({ ok: false })
    expect(normalizeImportedEvent({ title: 'x', date: '2026-02-30' })).toMatchObject({ ok: false })
    expect(normalizeImportedEvent('不是对象')).toMatchObject({ ok: false })
  })

  it('结束时间早于开始时间、未知分类只给提示不阻断导入', () => {
    const r = normalizeImportedEvent({
      date: '2026-12-05',
      title: '跨天值班',
      startTime: '23:00',
      endTime: '01:00',
      category: '值班',
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.event.endTime).toBe('01:00')
    expect(r.event.category).toBe('note')
    expect(r.warnings).toHaveLength(2)
  })
})

describe('eventFingerprint', () => {
  const base = { date: '2026-12-05', title: '周会', allDay: false, startTime: '09:30', body: '议程' }
  it('同日期+标题+起时+正文视为重复，内容不同则不重复', () => {
    expect(eventFingerprint(base)).toBe(eventFingerprint({ ...base, body: ' 议程 ' }))
    expect(eventFingerprint(base)).not.toBe(eventFingerprint({ ...base, body: '另一份议程' }))
    expect(eventFingerprint(base)).not.toBe(eventFingerprint({ ...base, startTime: '10:30' }))
    expect(eventFingerprint(base)).not.toBe(eventFingerprint({ ...base, allDay: true }))
  })
})

describe('Agent 提示词与示例', () => {
  it('提示词包含关键约束与今天的日期', () => {
    expect(CALENDAR_AI_PROMPT).toContain('只输出 JSON')
    expect(CALENDAR_AI_PROMPT).toContain('绝不编造')
    expect(CALENDAR_AI_PROMPT).toContain('24 小时制')
    expect(CALENDAR_AI_PROMPT).toContain('不支持重复规则')
    expect(CALENDAR_AI_PROMPT).toContain(todayKey())
    expect(CALENDAR_AI_PROMPT).toContain('work')
  })

  it('示例数据可被解析器直接消费且全部可导入', () => {
    const rows = parseImportText(SAMPLE_IMPORT_TEXT)
    expect(rows).toHaveLength(3)
    expect(rows.every((row) => normalizeImportedEvent(row).ok)).toBe(true)
  })
})
