// Canvas 渲染：地图、塔、敌人、弹道、放置预览。
import { DEFAULTS, TOWER_TYPES } from './config.js';

export function render(ctx, game, map, hover) {
  const { width, height, tileSize, data } = map;
  ctx.clearRect(0, 0, width, height);

  // 背景
  ctx.fillStyle = data.background || DEFAULTS.background;
  ctx.fillRect(0, 0, width, height);

  // 网格
  ctx.strokeStyle = DEFAULTS.gridColor;
  ctx.lineWidth = 1;
  for (let c = 0; c <= map.cols; c++) {
    ctx.beginPath(); ctx.moveTo(c * tileSize, 0); ctx.lineTo(c * tileSize, height); ctx.stroke();
  }
  for (let r = 0; r <= map.rows; r++) {
    ctx.beginPath(); ctx.moveTo(0, r * tileSize); ctx.lineTo(width, r * tileSize); ctx.stroke();
  }

  // blocked
  ctx.fillStyle = DEFAULTS.blockedColor;
  for (const k of map.blockedSet) {
    const [c, r] = k.split(',').map(Number);
    ctx.fillRect(c * tileSize, r * tileSize, tileSize, tileSize);
  }

  // path 格子
  ctx.fillStyle = map.pathColor;
  for (const k of map.pathTileSet) {
    const [c, r] = k.split(',').map(Number);
    ctx.fillRect(c * tileSize + 1, r * tileSize + 1, tileSize - 2, tileSize - 2);
  }

  // 路径中心线
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  map.pathPixels.forEach((p, i) => {
    if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
  });
  ctx.stroke();

  // 起点 / 终点标记
  const s = map.pathPixels[0], e = map.pathPixels[map.pathPixels.length - 1];
  drawMarker(ctx, s.x, s.y, '#2e7d32', '起');
  drawMarker(ctx, e.x, e.y, '#c62828', '终');

  // 可建造高亮（仅在选塔且悬停时显示整层太乱，这里画悬停格）
  // 塔
  for (const tw of game.towers) {
    drawTower(ctx, tw, tileSize);
  }

  // 敌人
  for (const en of game.enemies) {
    drawEnemy(ctx, en);
  }

  // 弹道
  for (const pr of game.projectiles) {
    ctx.fillStyle = pr.color;
    ctx.beginPath(); ctx.arc(pr.x, pr.y, 4, 0, Math.PI * 2); ctx.fill();
  }

  // 放置预览
  if (hover && hover.c >= 0 && hover.r >= 0) {
    const tpl = TOWER_TYPES[game.selectedTowerType];
    const canBuild = map.canBuildAt(hover.c, hover.r)
      && !game.towers.some((t) => t.col === hover.c && t.row === hover.r);
    const c = map.tileCenter(hover.c, hover.r);
    ctx.fillStyle = canBuild ? 'rgba(46,125,50,0.35)' : 'rgba(198,40,40,0.35)';
    ctx.fillRect(hover.c * tileSize, hover.r * tileSize, tileSize, tileSize);
    if (tpl) {
      ctx.strokeStyle = canBuild ? 'rgba(46,125,50,0.6)' : 'rgba(198,40,40,0.6)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(c.x, c.y, tpl.range * tileSize, 0, Math.PI * 2); ctx.stroke();
    }
  }
}

function drawMarker(ctx, x, y, color, text) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 1);
}

function drawTower(ctx, tw, tileSize) {
  const r = tileSize * 0.36;
  ctx.fillStyle = '#37474f';
  ctx.beginPath(); ctx.arc(tw.x, tw.y, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = tw.tpl.color;
  ctx.beginPath(); ctx.arc(tw.x, tw.y, r * 0.62, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(tw.tpl.name[0], tw.x, tw.y + 1);
}

function drawEnemy(ctx, en) {
  const r = en.tpl.radius;
  ctx.fillStyle = en.slowTimer > 0 ? '#4fc3f7' : en.tpl.color;
  ctx.beginPath(); ctx.arc(en.x, en.y, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 1; ctx.stroke();
  // 血条
  const w = r * 2;
  const hpPct = Math.max(0, en.hp / en.maxHp);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(en.x - w / 2, en.y - r - 8, w, 4);
  ctx.fillStyle = hpPct > 0.5 ? '#66bb6a' : hpPct > 0.25 ? '#ffa726' : '#ef5350';
  ctx.fillRect(en.x - w / 2, en.y - r - 8, w * hpPct, 4);
}
