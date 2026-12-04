import { describe, it, expect } from 'vitest'
import { buildTimelineGroups, formatEventGap, searchCalendarEvents, type CalendarEvent } from './calendar-model'

function event(partial: Partial<CalendarEvent> & Pick<CalendarEvent, 'id' | 'date' | 'title'>): CalendarEvent {
  return {
    body: '',
    allDay: true,
    startTime: '',
    endTime: '',
    category: 'note',
    color: '#fbbf24',
    createdAt: 1,
    updatedAt: 1,
    ...partial,
  }
}

const EVENTS: CalendarEvent[] = [
  event({ id: 'a', date: '2026-11-25', title: '周会', body: '讨论日历搜索功能', category: 'work' }),
  event({ id: 'b', date: '2026-11-26', title: '买菜', body: '晚上做番茄牛腩', category: 'life', allDay: false, startTime: '18:30', endTime: '19:00' }),
  event({ id: 'c', date: '2026-12-01', title: '读书笔记', body: '《设计数据密集型应用》', category: 'note' }),
]

describe('searchCalendarEvents', () => {
  it('空关键词不返回结果', () => {
    expect(searchCalendarEvents(EVENTS, '')).toEqual([])
    expect(searchCalendarEvents(EVENTS, '   ')).toEqual([])
  })

  it('标题与正文均大小写不敏感匹配', () => {
    expect(searchCalendarEvents(EVENTS, '日历').map((e) => e.id)).toEqual(['a'])
    expect(searchCalendarEvents(EVENTS, '番茄').map((e) => e.id)).toEqual(['b'])
  })

  it('多个关键词需全部命中', () => {
    expect(searchCalendarEvents(EVENTS, '讨论 日历').map((e) => e.id)).toEqual(['a'])
    expect(searchCalendarEvents(EVENTS, '讨论 番茄')).toEqual([])
  })

  it('可按日期、分类或时间搜索', () => {
    expect(searchCalendarEvents(EVENTS, '2026-12').map((e) => e.id)).toEqual(['c'])
    expect(searchCalendarEvents(EVENTS, '生活').map((e) => e.id)).toEqual(['b'])
    expect(searchCalendarEvents(EVENTS, '18:30').map((e) => e.id)).toEqual(['b'])
  })

  it('结果按日期/时间排序', () => {
    const shuffled = [EVENTS[2], EVENTS[0], EVENTS[1]]
    expect(searchCalendarEvents(shuffled, '2026').map((e) => e.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('formatEventGap', () => {
  const at = (date: string, startTime = '', allDay = false) => event({ id: `gap-${date}-${startTime}`, date, title: 'x', startTime, allDay })

  it('同日按分钟/小时显示间隔', () => {
    expect(formatEventGap(at('2026-11-25', '09:00'), at('2026-11-25', '09:45'))).toBe('相隔 45 分钟')
    expect(formatEventGap(at('2026-11-25', '09:00'), at('2026-11-25', '11:30'))).toBe('相隔 2 小时 30 分钟')
  })

  it('跨日按天显示，并保留不足一天的小时', () => {
    expect(formatEventGap(at('2026-11-25', '09:00'), at('2026-11-26', '09:00'))).toBe('相隔 1 天')
    expect(formatEventGap(at('2026-11-25', '09:00'), at('2026-11-27', '10:30'))).toBe('相隔 2 天 1 小时')
  })

  it('全天/同一时刻的显示', () => {
    expect(formatEventGap(at('2026-11-25', '', true), at('2026-11-25', '', true))).toBe('同一天')
  })
})

describe('buildTimelineGroups', () => {
  const today = '2026-11-26'

  it('按日期分组，标记今天/过去，并给出组间间隔', () => {
    const groups = buildTimelineGroups(EVENTS, { today })
    expect(groups.map((g) => g.date)).toEqual(['2026-11-25', '2026-11-26', '2026-12-01'])
    expect(groups[0].isPast).toBe(true)
    expect(groups[1].isToday).toBe(true)
    expect(groups[2].isToday).toBe(false)
    expect(groups[1].gapFromPrevious).toContain('相隔')
    expect(groups[0].gapFromPrevious).toBeUndefined()
  })

  it('范围筛选与倒序', () => {
    expect(buildTimelineGroups(EVENTS, { today, range: 'upcoming' }).map((g) => g.date)).toEqual(['2026-11-26', '2026-12-01'])
    expect(buildTimelineGroups(EVENTS, { today, range: 'past' }).map((g) => g.date)).toEqual(['2026-11-25'])
    expect(buildTimelineGroups(EVENTS, { today, order: 'desc' }).map((g) => g.date)).toEqual(['2026-12-01', '2026-11-26', '2026-11-25'])
    expect(buildTimelineGroups(EVENTS, { today, order: 'desc' })[0].gapFromPrevious).toBeUndefined()
  })

  it('组内按时间排序，搜索词复用 AND 过滤', () => {
    const sameDay = [
      event({ id: 'late', date: '2026-11-25', title: '晚间散步', allDay: false, startTime: '20:00' }),
      event({ id: 'early', date: '2026-11-25', title: '早会', allDay: false, startTime: '08:00' }),
    ]
    expect(buildTimelineGroups(sameDay, { today })[0].events.map((e) => e.title)).toEqual(['早会', '晚间散步'])
    expect(buildTimelineGroups(EVENTS, { today, query: '番茄' })).toHaveLength(1)
    expect(buildTimelineGroups(EVENTS, { today, query: '讨论 番茄' })).toHaveLength(0)
  })
})
