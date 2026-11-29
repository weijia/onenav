// 内嵌示例地图，保证双击 index.html（file://）也能直接开局。
// 内容与 maps/sample-map.json 保持一致，便于用户查看与导入。
export const SAMPLE_MAP = {
  version: '1.0',
  name: '环城干道（示例）',
  description: '根据一条曲折的城市主干路设计的示例关卡，路径从左侧进入、右侧离开。',
  tileSize: 48,
  cols: 25,
  rows: 15,
  path: [
    [0, 3],
    [6, 3],
    [6, 11],
    [14, 11],
    [14, 4],
    [24, 4],
  ],
  blocked: [
    [2, 0], [3, 0], [2, 1],
    [20, 13], [21, 13], [21, 14], [20, 14],
  ],
  background: '#c8e6c9',
  startMoney: 220,
  startLives: 20,
  towerTypes: ['cannon', 'frost', 'sniper', 'splash'],
};

// 第二个示例关卡：盘山河谷。内容与 maps/mountain-valley.json 保持一致。
// S 形路径贯穿画布，中央水塘（blocked）无法建塔但不阻挡弹道，迫使玩家在两侧台地布防。
export const MAP_MOUNTAIN_VALLEY = {
  version: '1.0',
  name: '盘山河谷',
  description: '山路蜿蜒穿越河谷，中央水塘阻挡直穿，两侧台地适合布防。',
  tileSize: 48,
  cols: 25,
  rows: 15,
  path: [
    [0, 2],
    [8, 2],
    [8, 12],
    [16, 12],
    [16, 3],
    [24, 3],
  ],
  blocked: [
    [2, 0], [3, 0], [2, 1],
    [21, 13], [22, 13], [22, 14], [21, 14],
    [12, 6], [13, 6], [12, 7], [13, 7],
  ],
  background: '#c8e6c9',
  startMoney: 240,
  startLives: 20,
  towerTypes: ['cannon', 'frost', 'sniper', 'splash'],
};
