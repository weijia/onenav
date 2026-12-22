// 圣诞树祝福链接纯函数层的行为验证。
//
// 覆盖：
//  - 名字清洗：折叠空白、去控制字符与尖括号、按上限截断
//  - `?to=` 解析：缺失 / 空串 / URL 编码中文 / 脏输入
//  - 链接生成：保留部署路径与其它参数、替换旧名字、清掉 hash
//  - 问候语：有名字与无名字两种形态

import { describe, it, expect } from 'vitest'
import {
  MAX_NAME_LENGTH,
  buildGreetingUrl,
  greetingText,
  normalizeName,
  parseGreetingName,
} from './greeting-link'

describe('normalizeName', () => {
  it('折叠连续空白并去掉首尾空白', () => {
    expect(normalizeName('  张   三  ')).toBe('张 三')
    expect(normalizeName('\n李\t四\r')).toBe('李 四')
  })

  it('把控制字符与尖括号换成空格，避免被当成 HTML', () => {
    expect(normalizeName('<b>小明</b>')).toBe('b 小明 /b')
    expect(normalizeName('a\u0000b\u007fc')).toBe('a b c')
  })

  it('超长名字按上限截断，且不留尾部空白', () => {
    const long = '圣'.repeat(MAX_NAME_LENGTH + 8)
    expect(normalizeName(long)).toHaveLength(MAX_NAME_LENGTH)
    expect(normalizeName(`${'圣'.repeat(MAX_NAME_LENGTH)} 后面还有`)).toBe('圣'.repeat(MAX_NAME_LENGTH))
  })

  it('空输入返回空串', () => {
    expect(normalizeName('')).toBe('')
    expect(normalizeName('   ')).toBe('')
  })
})

describe('parseGreetingName', () => {
  it('读出 URL 编码的中文名字', () => {
    expect(parseGreetingName('?to=%E5%BC%A0%E4%B8%89')).toBe('张三')
  })

  it('没有该参数、或值为空，返回 null', () => {
    expect(parseGreetingName('')).toBeNull()
    expect(parseGreetingName('?from=x')).toBeNull()
    expect(parseGreetingName('?to=')).toBeNull()
    expect(parseGreetingName('?to=%20%20')).toBeNull()
  })

  it('容忍不带问号的 search 字符串', () => {
    expect(parseGreetingName('to=%E6%9D%8E%E5%9B%9B')).toBe('李四')
  })

  it('脏输入同样走清洗', () => {
    expect(parseGreetingName('?to=<i>%20%E5%B0%8F%E7%BA%A2')).toBe('i 小红')
  })
})

describe('buildGreetingUrl', () => {
  const page = 'https://nav.example.com/sub/apps/christmas-tree/index.html'

  it('保留部署路径，只加 to 参数', () => {
    const url = new URL(buildGreetingUrl(page, '张三'))
    expect(url.origin).toBe('https://nav.example.com')
    expect(url.pathname).toBe('/sub/apps/christmas-tree/index.html')
    expect(url.searchParams.get('to')).toBe('张三')
  })

  it('替换已有名字、保留其它参数、清掉 hash', () => {
    const url = new URL(buildGreetingUrl(`${page}?to=旧名字&from=onenav#top`, '新名字'))
    expect(url.searchParams.get('to')).toBe('新名字')
    expect(url.searchParams.get('from')).toBe('onenav')
    expect(url.hash).toBe('')
  })

  it('名字为空时删掉 to 参数', () => {
    const url = new URL(buildGreetingUrl(`${page}?to=张三`, '   '))
    expect(url.searchParams.has('to')).toBe(false)
  })

  it('生成的链接能被 parseGreetingName 读回（往返一致）', () => {
    const link = buildGreetingUrl(page, '  圣诞  老人 ')
    expect(parseGreetingName(new URL(link).search)).toBe('圣诞 老人')
  })
})

describe('greetingText', () => {
  it('有名字时是「名字 + 圣诞快乐」', () => {
    expect(greetingText('张三')).toBe('张三 圣诞快乐')
    expect(greetingText('  张三  ')).toBe('张三 圣诞快乐')
  })

  it('没名字时只写圣诞快乐', () => {
    expect(greetingText('')).toBe('圣诞快乐')
    expect(greetingText('   ')).toBe('圣诞快乐')
  })
})
