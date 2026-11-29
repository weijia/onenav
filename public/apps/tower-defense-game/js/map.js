// 地图几何：路径栅格化、可建造集合、路径上的位置采样。
import { DEFAULTS } from './config.js';

function bresenham(c0, r0, c1, r1) {
  const tiles = [];
  let dc = Math.abs(c1 - c0), dr = Math.abs(r1 - r0);
  let sc = c0 < c1 ? 1 : -1, sr = r0 < r1 ? 1 : -1;
  let err = dc - dr;
  let c = c0, r = r0;
  const guard = dc + dr + 5;
  let n = 0;
  while (n++ < guard) {
    tiles.push(`${c},${r}`);
    if (c === c1 && r === r1) break;
    const e2 = 2 * err;
    if (e2 > -dr) { err -= dr; c += sc; }
    if (e2 < dc) { err += dc; r += sr; }
  }
  return tiles;
}

export function buildMap(data) {
  const { cols, rows, tileSize } = data;
  const pathPixels = data.path.map(([c, r]) => ({
    x: c * tileSize + tileSize / 2,
    y: r * tileSize + tileSize / 2,
  }));

  // 路径格子集合
  const pathTileSet = new Set();
  for (let i = 0; i < data.path.length - 1; i++) {
    const [c0, r0] = data.path[i];
    const [c1, r1] = data.path[i + 1];
    for (const t of bresenham(c0, r0, c1, r1)) pathTileSet.add(t);
  }

  const blockedSet = new Set(data.blocked.map(([c, r]) => `${c},${r}`));

  // 可建造集合
  let buildableSet;
  if (data.buildable) {
    buildableSet = new Set();
    for (const [c, r] of data.buildable) {
      const k = `${c},${r}`;
      if (!pathTileSet.has(k) && !blockedSet.has(k)) buildableSet.add(k);
    }
  } else {
    buildableSet = new Set();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const k = `${c},${r}`;
        if (!pathTileSet.has(k) && !blockedSet.has(k)) buildableSet.add(k);
      }
    }
  }

  // 路径长度表（用于敌人按距离采样）
  const segLens = [];
  let total = 0;
  for (let i = 0; i < pathPixels.length - 1; i++) {
    const dx = pathPixels[i + 1].x - pathPixels[i].x;
    const dy = pathPixels[i + 1].y - pathPixels[i].y;
    const len = Math.hypot(dx, dy);
    segLens.push(len);
    total += len;
  }

  function positionAtDistance(d) {
    if (d <= 0) return { x: pathPixels[0].x, y: pathPixels[0].y, done: false };
    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
      const L = segLens[i];
      if (d <= acc + L) {
        const t = (d - acc) / L;
        const a = pathPixels[i], b = pathPixels[i + 1];
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, done: false };
      }
      acc += L;
    }
    const last = pathPixels[pathPixels.length - 1];
    return { x: last.x, y: last.y, done: true };
  }

  return {
    data,
    cols,
    rows,
    tileSize,
    width: cols * tileSize,
    height: rows * tileSize,
    pathPixels,
    pathTileSet,
    blockedSet,
    buildableSet,
    pathLength: total,
    positionAtDistance,
    tileCenter(c, r) {
      return { x: c * tileSize + tileSize / 2, y: r * tileSize + tileSize / 2 };
    },
    tileFromPixel(x, y) {
      return { c: Math.floor(x / tileSize), r: Math.floor(y / tileSize) };
    },
    canBuildAt(c, r) {
      if (c < 0 || r < 0 || c >= cols || r >= rows) return false;
      return buildableSet.has(`${c},${r}`);
    },
    pathColor: DEFAULTS.pathColor,
  };
}
