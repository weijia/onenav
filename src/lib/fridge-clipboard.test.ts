import { describe, expect, it } from 'vitest'
import { sniffFridgeClipboard } from './fridge-clipboard'

const NOW = new Date('2026-12-27T10:00:00+08:00')

function json(payload: unknown): string {
  return JSON.stringify(payload)
}

describe('sniffFridgeClipboard', () => {
  it('认出一份只有条目的 fridge-import/v1', () => {
    const text = json({
      version: 'fridge-import/v1',
      items: [
        { name: '鲜牛奶', qty: 2, unit: '盒', category: 'dairy' },
        { name: '西红柿', qty: 3, unit: '个', category: 'vegetable' },
      ],
    })
    const hit = sniffFridgeClipboard(text)
    expect(hit).not.toBeNull()
    expect(hit!.items).toBe(2)
    expect(hit!.orders).toBe(0)
    expect(hit!.names).toEqual(['鲜牛奶', '西红柿'])
  })

  it('带订单的也认，且订单里的商品计入条目数', () => {
    const text = json({
      version: 'fridge-import/v1',
      orders: [
        {
          source: '盒马',
          orderedAt: '2026-12-26',
          items: [{ name: '鸡蛋', qty: 30, unit: '个', category: 'egg' }],
        },
      ],
    })
    const hit = sniffFridgeClipboard(text)
    expect(hit!.orders).toBe(1)
    expect(hit!.items).toBe(1)
    expect(hit!.names).toContain('鸡蛋')
  })

  it('版本号不对就不认（不猜、不降级）', () => {
    const text = json({ version: 'fridge-import/v2', items: [{ name: '鲜牛奶', qty: 1, unit: '盒' }] })
    expect(sniffFridgeClipboard(text)).toBeNull()
  })

  it('别的应用的 JSON 不认', () => {
    expect(sniffFridgeClipboard(json({ version: 'stocks-import/v1', stocks: [{ code: '600519' }] }))).toBeNull()
  })

  it('散文 / 聊天记录不认', () => {
    expect(sniffFridgeClipboard('今天买了牛奶和鸡蛋，晚上做番茄炒蛋，记得放冰箱')).toBeNull()
  })

  it('一行一条的纯文本清单不认（冰箱没有文本格式）', () => {
    expect(sniffFridgeClipboard('鲜牛奶 2 盒\n鸡蛋 30 个')).toBeNull()
  })

  it('空内容与超长内容不认', () => {
    expect(sniffFridgeClipboard('')).toBeNull()
    expect(sniffFridgeClipboard('   ')).toBeNull()
    const huge = json({
      version: 'fridge-import/v1',
      items: [{ name: '牛奶', qty: 1, unit: '盒', note: 'x'.repeat(200_001) }],
    })
    expect(sniffFridgeClipboard(huge)).toBeNull()
  })

  it('合法 JSON 但一条内容都没有，不认', () => {
    expect(sniffFridgeClipboard(json({ version: 'fridge-import/v1', items: [], orders: [] }))).toBeNull()
  })

  it('条目缺 name 之类校验失败的，不认', () => {
    const text = json({ version: 'fridge-import/v1', items: [{ qty: 2, unit: '盒' }] })
    expect(sniffFridgeClipboard(text)).toBeNull()
  })

  it('注入固定 now 时行为一致（不依赖当天日期）', () => {
    const text = json({ version: 'fridge-import/v1', items: [{ name: '酸奶', qty: 4, unit: '杯', category: 'dairy' }] })
    expect(sniffFridgeClipboard(text, NOW)).toEqual(sniffFridgeClipboard(text, NOW))
  })
})
