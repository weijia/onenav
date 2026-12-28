// 导入目标路由（ledger / calendar）与幂等的行为验证。
//
// 覆盖：
//  - expense/meal/price/shopping 各落一份文档（bk:tx / bk:dish / bk:price / bk:order）；
//  - 同一条事实重复导入按内容指纹跳过（不产生第二条）；
//  - clientId 优先作为幂等键；同一张票的多条投影各自成文档；
//  - pantry 走单文档 patch：同名同间室 skip，overwrite 时覆盖；
//  - event 只走日历（putEvent），不碰账本库；重复按日历指纹跳过；
//  - 两个目标分别回报结果，一方失败不牵连另一方；
//  - 照片引用按 attachment ref 挂到 doc.photos。

import { afterAll, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  db: null as any,
  fridge: { version: 1, items: [] as any[], orders: [] as any[], updatedAt: '' } as any,
  savedFridge: 0,
  events: [] as any[],
  putCalls: 0,
  syncBookkeeping: 0,
  syncCalendar: 0,
  calendarFail: false,
}))

vi.mock('@/lib/bookkeeping-db', () => ({
  getBookkeepingDb: async () => h.db,
  getBookkeepingPouchDB: async () => h.db,
  BK_PREFIX: 'bk:',
  BK_END: 'bk:\uffff',
  migrateBookkeepingDocsFromMain: async () => undefined,
}))

vi.mock('@/lib/bookkeeping-sync', () => ({
  scheduleBookkeepingSync: () => {
    h.syncBookkeeping++
  },
  BOOKKEEPING_SYNCED_EVENT: 'bookkeeping:synced',
  isBookkeepingGroupReady: () => true,
}))

vi.mock('@/lib/fridge-db', () => ({
  loadFridgeState: async () => JSON.parse(JSON.stringify(h.fridge)),
  saveFridgeState: async (state: any) => {
    h.fridge = state
    h.savedFridge++
  },
  FRIDGE_DOC_ID: 'bk:fridge-state',
}))

vi.mock('@/lib/calendar-store', () => ({
  putEvent: async (input: any) => {
    h.putCalls++
    if (h.calendarFail) throw new Error('日历写入失败')
    const event = { ...input, id: `ev-${h.putCalls}`, createdAt: 1, updatedAt: 1 }
    h.events.push(event)
    return event
  },
  loadEventsByDate: async (date: string) => h.events.filter((e) => e.date === date && !e.deleted),
}))

vi.mock('@/lib/calendar-sync', () => ({
  syncCalendarNow: async () => {
    h.syncCalendar++
    return true
  },
  CALENDAR_SYNCED_EVENT: 'calendar:synced',
  isCalendarGroupReady: () => true,
}))

if (typeof (globalThis as any).self === 'undefined') (globalThis as any).self = globalThis

const PouchDBMod: any = (await import('pouchdb-browser')).default
const memoryAdapter: any = (await import('pouchdb-adapter-memory')).default
PouchDBMod.plugin(memoryAdapter)

const { commitImport, identityOf, previewImport, groupPreview, hash64 } = await import('./import-targets')
const { parseOnenavImport, ONENAV_IMPORT_VERSION } = await import('./import-envelope')

let seq = 0

async function fresh() {
  h.db = new PouchDBMod(`import-targets-${Date.now()}-${seq++}`, { adapter: 'memory' })
  h.fridge = { version: 1, items: [], orders: [], updatedAt: '' }
  h.savedFridge = 0
  h.events = []
  h.putCalls = 0
  h.syncBookkeeping = 0
  h.syncCalendar = 0
  h.calendarFail = false
}

function parse(records: unknown[], attachments?: unknown[]) {
  return parseOnenavImport(JSON.stringify({ version: ONENAV_IMPORT_VERSION, records, attachments }), {
    now: new Date('2026-12-27T10:00:00+08:00'),
  })
}

afterAll(async () => {
  await h.db?.destroy?.().catch(() => undefined)
})

describe('账本目标', () => {
  it('四类记录各写一份文档，重复导入按指纹跳过', async () => {
    await fresh()
    const parsed = parse([
      { kind: 'expense', date: '2026-12-01', amount: 58, category: '餐饮', product: '牛肉面' },
      { kind: 'meal', date: '2026-12-01', restaurant: '老张面馆', items: [{ name: '牛肉面' }], total: 58 },
      { kind: 'price', date: '2026-12-01', priceKind: 'item', product: '牛肉面', unitPrice: 28 },
      { kind: 'shopping', date: '2026-12-01', platform: '盒马', amount: 87.6, items: [{ name: '牛奶', qty: 2, price: 12.9 }] },
    ])
    expect(parsed.errors).toEqual([])

    const first = await commitImport(parsed.records)
    expect(first.ledger).toMatchObject({ added: 4, skipped: 0, failed: 0 })
    expect(first.calendar.added).toBe(0)

    const ids = (await h.db.allDocs({ startkey: 'bk:', endkey: 'bk:\uffff' })).rows.map((r: any) => r.id).sort()
    expect(ids.some((id: string) => id.startsWith('bk:tx:'))).toBe(true)
    expect(ids.some((id: string) => id.startsWith('bk:dish:'))).toBe(true)
    expect(ids.some((id: string) => id.startsWith('bk:price:'))).toBe(true)
    expect(ids.some((id: string) => id.startsWith('bk:order:'))).toBe(true)

    // 同一份内容再导一次：全部跳过
    const again = await commitImport(parse(JSON.parse(JSON.stringify(parsed.records.map((r) => ({ ...r }))))).records)
    expect(again.ledger).toMatchObject({ added: 0, skipped: 4, failed: 0 })
  })

  it('clientId 优先作为幂等键；同一张票的多条投影各成一条', async () => {
    await fresh()
    const parsed = parse([
      { clientId: 'ticket-1', kind: 'shopping', date: '2026-12-01', platform: '盒马', amount: 50 },
      { clientId: 'ticket-1', kind: 'expense', date: '2026-12-01', amount: 50, category: '日用' },
    ])
    const res = await commitImport(parsed.records)
    expect(res.ledger.added).toBe(2)
    const ids = (await h.db.allDocs({ startkey: 'bk:', endkey: 'bk:\uffff' })).rows.map((r: any) => r.id)
    expect(ids).toContain('bk:order:imp-c-ticket-1')
    expect(ids).toContain('bk:tx:imp-c-ticket-1')
  })

  it('食材入库走单文档：同名同间室默认跳过，overwrite 时覆盖', async () => {
    await fresh()
    const rec = () =>
      parse([{ kind: 'pantry', date: '2026-12-01', items: [{ name: '鲜牛奶', qty: 2, unit: '盒' }] }]).records

    const first = await commitImport(rec())
    expect(first.ledger.added).toBe(1)
    expect(h.savedFridge).toBe(1)
    expect(h.fridge.items).toHaveLength(1)

    const skipAgain = await commitImport(rec())
    expect(skipAgain.ledger).toMatchObject({ added: 0, skipped: 1 })

    const overwrite = await commitImport(rec(), { mergeMode: 'overwrite' })
    expect(overwrite.ledger.added).toBe(1)
    expect(h.fridge.items).toHaveLength(1)
  })

  it('照片按 attachment ref 挂到 doc.photos', async () => {
    await fresh()
    const parsed = parse(
      [{ eventId: 'e1', kind: 'expense', date: '2026-12-01', amount: 20 }],
      [{ ref: 'e1', dataUrl: 'data:image/jpeg;base64,AAA' }],
    )
    expect(parsed.records[0].photos).toEqual(['e1'])
    const res = await commitImport(parsed.records, {
      photos: { e1: [{ path: '/photos/2026/12/ab.jpg', mime: 'image/jpeg', bytes: 1234 }] },
    })
    expect(res.ledger.added).toBe(1)
    const row = (await h.db.allDocs({ startkey: 'bk:tx:', endkey: 'bk:tx:\uffff', include_docs: true })).rows[0]
    expect(row.doc.photos).toEqual([{ path: '/photos/2026/12/ab.jpg', mime: 'image/jpeg', bytes: 1234 }])
  })
})

describe('日历目标', () => {
  it('event 只写日历，不碰账本库；重复事件按指纹跳过', async () => {
    await fresh()
    const parsed = parse([{ kind: 'event', date: '2026-12-30', title: '体检', startTime: '09:00' }])
    const first = await commitImport(parsed.records)
    expect(first.calendar.added).toBe(1)
    expect(first.ledger.added).toBe(0)
    expect(h.putCalls).toBe(1)
    expect(h.syncCalendar).toBe(1)
    const ledgerDocs = await h.db.allDocs({ startkey: 'bk:', endkey: 'bk:\uffff' })
    expect(ledgerDocs.rows).toHaveLength(0)

    const again = await commitImport(parsed.records)
    expect(again.calendar).toMatchObject({ added: 0, skipped: 1 })
    expect(h.putCalls).toBe(1)
  })

  it('日历失败不影响账本：两个目标各自回报', async () => {
    await fresh()
    h.calendarFail = true
    const parsed = parse([
      { kind: 'expense', date: '2026-12-01', amount: 10 },
      { kind: 'event', date: '2026-12-30', title: '体检' },
    ])
    const res = await commitImport(parsed.records)
    expect(res.ledger.added).toBe(1)
    expect(res.calendar.failed).toBe(1)
    expect(res.calendar.errors[0]).toContain('日历写入失败')
  })
})

describe('预览与指纹', () => {
  it('预览按 kind 分组报数，与实际记录数同源', async () => {
    const parsed = parse([
      { kind: 'expense', date: '2026-12-01', amount: 10 },
      { kind: 'expense', date: '2026-12-02', amount: 20 },
      { kind: 'pantry', date: '2026-12-01', items: [{ name: '鸡蛋' }] },
      { kind: 'event', date: '2026-12-30', title: '体检' },
    ])
    const items = previewImport(parsed.records)
    expect(items).toHaveLength(parsed.records.length)
    expect(items.every((i) => i.checked)).toBe(true)
    expect(items.find((i) => i.kind === 'event')?.target).toBe('calendar')
    expect(groupPreview(items)).toEqual([
      { kind: 'expense', count: 2, target: 'ledger' },
      { kind: 'pantry', count: 1, target: 'ledger' },
      { kind: 'event', count: 1, target: 'calendar' },
    ])
  })

  it('identityOf 稳定：同内容同 id，不同内容不同 id，附件不影响', () => {
    const [a] = parse([{ kind: 'expense', date: '2026-12-01', amount: 10 }]).records
    const [b] = parse([{ kind: 'expense', date: '2026-12-01', amount: 10 }]).records
    const [c] = parse([{ kind: 'expense', date: '2026-12-01', amount: 11 }]).records
    expect(identityOf(a)).toBe(identityOf(b))
    expect(identityOf(a)).not.toBe(identityOf(c))
    expect(identityOf(a).startsWith('imp-')).toBe(true)
    expect(hash64('abc')).toHaveLength(16)
  })
})
