// 地图 JSON 校验。返回 { ok, errors[], warnings[], data }。
import { ENEMY_TYPES, TOWER_TYPES, DEFAULTS } from './config.js';

const VALID_VERSION = '1.0';
const MAX_DIM = 200;

function isInt(n) {
  return Number.isInteger(n);
}
function inRange(v, lo, hi) {
  return Number.isFinite(v) && v >= lo && v < hi;
}

export function validateMap(raw) {
  const errors = [];
  const warnings = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push('地图根节点必须是 JSON 对象');
    return { ok: false, errors, warnings: [], data: null };
  }

  if (raw.version !== VALID_VERSION) {
    errors.push(`version 必须是 "${VALID_VERSION}"，当前为 ${JSON.stringify(raw.version)}`);
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    errors.push('name 必须是非空字符串');
  }
  if (!isInt(raw.tileSize) || raw.tileSize <= 0) {
    errors.push('tileSize 必须是正整数');
  }
  if (!isInt(raw.cols) || raw.cols <= 0 || raw.cols > MAX_DIM) {
    errors.push(`cols 必须是 1~${MAX_DIM} 的整数`);
  }
  if (!isInt(raw.rows) || raw.rows <= 0 || raw.rows > MAX_DIM) {
    errors.push(`rows 必须是 1~${MAX_DIM} 的整数`);
  }

  const cols = raw.cols, rows = raw.rows;
  const validPoint = (p) => Array.isArray(p) && p.length === 2 && isInt(p[0]) && isInt(p[1])
    && inRange(p[0], 0, cols) && inRange(p[1], 0, rows);

  // path
  if (!Array.isArray(raw.path) || raw.path.length < 2) {
    errors.push('path 必须是至少 2 个点的数组');
  } else {
    raw.path.forEach((p, i) => {
      if (!validPoint(p)) errors.push(`path[${i}] 坐标 ${JSON.stringify(p)} 不合法或超出网格`);
    });
  }

  // blocked
  const blockedSet = new Set();
  if (raw.blocked !== undefined) {
    if (!Array.isArray(raw.blocked)) errors.push('blocked 必须是数组');
    else raw.blocked.forEach((p, i) => {
      if (!validPoint(p)) errors.push(`blocked[${i}] 坐标 ${JSON.stringify(p)} 不合法`);
      else blockedSet.add(`${p[0]},${p[1]}`);
    });
  }

  // buildable
  if (raw.buildable !== undefined && !Array.isArray(raw.buildable)) {
    errors.push('buildable 必须是数组');
  }

  // waves
  if (raw.waves !== undefined) {
    if (!Array.isArray(raw.waves)) errors.push('waves 必须是数组');
    else raw.waves.forEach((w, wi) => {
      if (!Array.isArray(w.enemies)) { errors.push(`waves[${wi}].enemies 必须是数组`); return; }
      w.enemies.forEach((g, gi) => {
        if (!ENEMY_TYPES[g.type]) errors.push(`waves[${wi}].enemies[${gi}].type "${g.type}" 不是合法敌人类型`);
        if (!isInt(g.count) || g.count < 0) errors.push(`waves[${wi}].enemies[${gi}].count 必须是非负整数`);
        if (!(Number.isFinite(g.interval) && g.interval >= 0)) errors.push(`waves[${wi}].enemies[${gi}].interval 必须是非负数`);
      });
    });
  }

  // towerTypes
  if (raw.towerTypes !== undefined) {
    if (!Array.isArray(raw.towerTypes)) errors.push('towerTypes 必须是数组');
    else raw.towerTypes.forEach((t, i) => {
      if (!TOWER_TYPES[t]) errors.push(`towerTypes[${i}] "${t}" 不是合法塔类型`);
    });
  }

  if (errors.length) return { ok: false, errors, warnings, data: null };

  // 构造标准化 data
  const data = {
    version: raw.version,
    name: raw.name,
    description: raw.description || '',
    tileSize: raw.tileSize,
    cols,
    rows,
    path: raw.path.map((p) => [p[0], p[1]]),
    buildable: Array.isArray(raw.buildable) ? raw.buildable.map((p) => [p[0], p[1]]) : null,
    blocked: [...blockedSet].map((s) => s.split(',').map(Number)),
    background: typeof raw.background === 'string' ? raw.background : DEFAULTS.background,
    startMoney: isInt(raw.startMoney) && raw.startMoney >= 0 ? raw.startMoney : DEFAULTS.startMoney,
    startLives: isInt(raw.startLives) && raw.startLives > 0 ? raw.startLives : DEFAULTS.startLives,
    waves: Array.isArray(raw.waves) && raw.waves.length ? raw.waves : null,
    towerTypes: Array.isArray(raw.towerTypes) && raw.towerTypes.length ? raw.towerTypes : null,
  };

  // 检查路径是否穿过 blocked（用线段栅格化，在 map.js 做更精确；此处先粗查端点）
  data.path.forEach((p) => {
    if (blockedSet.has(`${p[0]},${p[1]}`)) warnings.push(`path 折点 [${p[0]},${p[1]}] 落在 blocked 格子上`);
  });

  return { ok: true, errors: [], warnings, data };
}
