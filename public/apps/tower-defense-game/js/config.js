// 游戏数值配置：塔、敌人、默认波次。本文件是类型 id 的唯一事实源。

export const TOWER_TYPES = {
  cannon: {
    id: 'cannon',
    name: '加农炮',
    cost: 50,
    range: 3, // 单位：格
    damage: 25,
    fireRate: 1.0, // 每秒射击次数
    projectileSpeed: 360, // px/s
    color: '#d84315',
    desc: '平衡型单体塔，中等射程与伤害',
  },
  frost: {
    id: 'frost',
    name: '冰霜塔',
    cost: 75,
    range: 2.5,
    damage: 8,
    fireRate: 0.8,
    projectileSpeed: 300,
    color: '#1976d2',
    slow: 0.5, // 减速到 50%
    slowDuration: 2.0, // 秒
    desc: '减速敌人并造成少量伤害',
  },
  sniper: {
    id: 'sniper',
    name: '狙击塔',
    cost: 120,
    range: 6,
    damage: 80,
    fireRate: 0.4,
    projectileSpeed: 700,
    color: '#6a1b9a',
    desc: '超远射程高爆发，射速慢',
  },
  splash: {
    id: 'splash',
    name: '火箭炮',
    cost: 100,
    range: 2.8,
    damage: 35,
    fireRate: 0.6,
    projectileSpeed: 260,
    splashRadius: 1.2, // 格
    color: '#e65100',
    desc: '范围伤害，适合密集敌群',
  },
};

export const ENEMY_TYPES = {
  basic: {
    id: 'basic',
    name: '步兵',
    hp: 80,
    speed: 60, // px/s
    reward: 5,
    color: '#388e3c',
    radius: 12,
  },
  fast: {
    id: 'fast',
    name: '侦察兵',
    hp: 40,
    speed: 115,
    reward: 6,
    color: '#fbc02d',
    radius: 10,
  },
  tank: {
    id: 'tank',
    name: '装甲车',
    hp: 320,
    speed: 36,
    reward: 16,
    color: '#455a64',
    radius: 15,
  },
};

export const DEFAULT_WAVES = [
  { delay: 0, enemies: [{ type: 'basic', count: 8, interval: 1.0 }] },
  { delay: 4, enemies: [{ type: 'basic', count: 10, interval: 0.8 }, { type: 'fast', count: 4, interval: 0.6 }] },
  { delay: 5, enemies: [{ type: 'fast', count: 12, interval: 0.5 }] },
  { delay: 5, enemies: [{ type: 'tank', count: 3, interval: 1.5 }, { type: 'basic', count: 8, interval: 0.7 }] },
  { delay: 6, enemies: [{ type: 'basic', count: 15, interval: 0.5 }, { type: 'fast', count: 8, interval: 0.4 }] },
  { delay: 6, enemies: [{ type: 'tank', count: 5, interval: 1.2 }, { type: 'fast', count: 10, interval: 0.4 }] },
  { delay: 7, enemies: [{ type: 'tank', count: 8, interval: 1.0 }, { type: 'basic', count: 12, interval: 0.5 }] },
];

export const DEFAULTS = {
  startMoney: 200,
  startLives: 20,
  tileSize: 48,
  background: '#c8e6c9',
  pathColor: '#a1887f',
  buildableColor: 'rgba(46,125,50,0.18)',
  blockedColor: '#90a4ae',
  gridColor: 'rgba(0,0,0,0.06)',
};
