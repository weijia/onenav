// 入口：UI 接线、游戏循环、地图导入。
import { validateMap } from './schema.js';
import { buildMap } from './map.js';
import { Game } from './game.js';
import { render } from './render.js';
import { TOWER_TYPES, ENEMY_TYPES } from './config.js';
import { SAMPLE_MAP, MAP_MOUNTAIN_VALLEY } from './sample-map.js';

const $ = (id) => document.getElementById(id);

const canvas = $('game');
const ctx = canvas.getContext('2d');

let game = null;
let mapRuntime = null;
let hover = null;
let rafId = 0;
let lastTs = 0;
let speedBtnCycle = [1, 2, 3];

// ---------- 加载地图 ----------
function loadMap(raw) {
  const v = validateMap(raw);
  if (!v.ok) {
    showImportErrors(v.errors);
    return false;
  }
  mapRuntime = buildMap(v.data);
  game = new Game(mapRuntime);
  canvas.width = mapRuntime.width;
  canvas.height = mapRuntime.height;
  setupTowerButtons();
  $('mapName').textContent = v.data.name + (v.data.description ? ` — ${v.data.description}` : '');
  $('mapInfo').textContent = `${v.data.cols}×${v.data.rows} @ ${v.data.tileSize}px | 路径 ${v.data.path.length} 折点 | ${v.data.blocked.length} 障碍格`;
  if (v.warnings.length) showImportWarnings(v.warnings);
  else clearImportMessage();
  updateHUD();
  startLoop();
  return true;
}

// ---------- 塔选择按钮 ----------
function setupTowerButtons() {
  const bar = $('towerBar');
  bar.innerHTML = '';
  for (const id of game.allowedTowers) {
    const tpl = TOWER_TYPES[id];
    const btn = document.createElement('button');
    btn.className = 'tower-btn' + (id === game.selectedTowerType ? ' active' : '');
    btn.dataset.type = id;
    btn.innerHTML = `<span class="tw-name">${tpl.name}</span><span class="tw-cost">💰${tpl.cost}</span><span class="tw-desc">${tpl.desc}</span>`;
    btn.addEventListener('click', () => {
      game.selectedTowerType = id;
      [...bar.children].forEach((b) => b.classList.toggle('active', b.dataset.type === id));
    });
    bar.appendChild(btn);
  }
}

// ---------- HUD ----------
function updateHUD() {
  if (!game) return;
  const h = game.hud();
  $('money').textContent = h.money;
  $('lives').textContent = h.lives;
  $('wave').textContent = `${Math.min(h.wave, h.totalWaves)}/${h.totalWaves}`;
  const phaseText = { between: `下一波 ${h.waveCooldown.toFixed(1)}s`, spawning: '进行中', done: '已完成' }[h.phase] || '';
  $('phase').textContent = phaseText;
  $('overlay').classList.toggle('show', h.gameOver || h.victory);
  if (h.gameOver) $('overlayText').textContent = '💀 失败：生命耗尽';
  else if (h.victory) $('overlayText').textContent = '🎉 胜利：所有波次已清除';
}

// ---------- 游戏循环 ----------
function startLoop() {
  cancelAnimationFrame(rafId);
  lastTs = performance.now();
  const loop = (ts) => {
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;
    game.update(dt);
    render(ctx, game, mapRuntime, hover);
    updateHUD();
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);
}

// ---------- 鼠标 ----------
function canvasTileFromEvent(ev) {
  const rect = canvas.getBoundingClientRect();
  const sx = canvas.width / rect.width;
  const sy = canvas.height / rect.height;
  const x = (ev.clientX - rect.left) * sx;
  const y = (ev.clientY - rect.top) * sy;
  return mapRuntime.tileFromPixel(x, y);
}
canvas.addEventListener('mousemove', (ev) => { hover = canvasTileFromEvent(ev); });
canvas.addEventListener('mouseleave', () => { hover = null; });
canvas.addEventListener('click', (ev) => {
  if (!game || game.gameOver || game.victory) return;
  const t = canvasTileFromEvent(ev);
  const existing = game.towers.find((tw) => tw.col === t.c && tw.row === t.r);
  if (existing) return; // 左键不操作已有塔；右键出售
  const res = game.placeTower(t.c, t.r, game.selectedTowerType);
  if (!res.ok) flash(res.reason);
});
canvas.addEventListener('contextmenu', (ev) => {
  ev.preventDefault();
  if (!game) return;
  const t = canvasTileFromEvent(ev);
  const idx = game.towers.findIndex((tw) => tw.col === t.c && tw.row === t.r);
  if (idx >= 0) {
    const tw = game.towers[idx];
    game.money += Math.floor(tw.tpl.cost * 0.7);
    game.towers.splice(idx, 1);
    flash(`出售 ${tw.tpl.name}，返还 ${Math.floor(tw.tpl.cost * 0.7)} 金币`);
  }
});

// ---------- 控制按钮 ----------
$('pauseBtn').addEventListener('click', () => {
  if (!game) return;
  game.paused = !game.paused;
  $('pauseBtn').textContent = game.paused ? '▶ 继续' : '⏸ 暂停';
});
$('speedBtn').addEventListener('click', () => {
  if (!game) return;
  const i = speedBtnCycle.indexOf(game.speed);
  game.speed = speedBtnCycle[(i + 1) % speedBtnCycle.length];
  $('speedBtn').textContent = `⏩ x${game.speed}`;
});
$('restartBtn').addEventListener('click', () => { if (mapRuntime) loadCurrentRestart(); });
function loadCurrentRestart() {
  // 用当前 data 重建一局
  loadMap(mapRuntime.data);
}

// ---------- 导入 ----------
function showImportErrors(errors) {
  $('importMsg').className = 'msg err';
  $('importMsg').innerHTML = '❌ ' + errors.map((e) => escapeHtml(e)).join('<br>');
}
function showImportWarnings(warnings) {
  $('importMsg').className = 'msg warn';
  $('importMsg').innerHTML = '⚠️ ' + warnings.map((e) => escapeHtml(e)).join('<br>') + '<br>（已加载，可继续游玩）';
}
function clearImportMessage() { $('importMsg').className = 'msg'; $('importMsg').textContent = ''; }
function flash(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(flash._t);
  flash._t = setTimeout(() => $('toast').classList.remove('show'), 1600);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function tryLoadText(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) { showImportErrors(['JSON 解析失败：' + e.message]); return; }
  const ok = loadMap(raw);
  if (ok) {
    $('importMsg').className = 'msg ok';
    $('importMsg').textContent = '✅ 地图加载成功';
    setTimeout(() => { $('importPanel').classList.remove('open'); }, 600);
  }
}

$('fileInput').addEventListener('change', (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => tryLoadText(reader.result);
  reader.readAsText(f, 'utf-8');
});
$('pasteLoadBtn').addEventListener('click', () => tryLoadText($('pasteArea').value));
$('sampleBtn').addEventListener('click', () => { loadMap(SAMPLE_MAP); $('importPanel').classList.remove('open'); });
$('sampleMtnBtn').addEventListener('click', () => { loadMap(MAP_MOUNTAIN_VALLEY); $('importPanel').classList.remove('open'); });

// 从剪贴板直接读取地图 JSON 并加载。
// 受安全上下文（https/localhost）与用户手势约束；不支持或被拒时回退到文本框手动粘贴。
async function readClipboardText() {
  if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
    return { ok: false, reason: 'unsupported' };
  }
  try {
    return { ok: true, text: await navigator.clipboard.readText() };
  } catch (e) {
    return { ok: false, reason: 'denied' };
  }
}
$('pasteFromClipBtn').addEventListener('click', async () => {
  clearImportMessage();
  const r = await readClipboardText();
  if (r.ok) {
    const text = r.text || '';
    $('pasteArea').value = text;
    if (!text.trim()) {
      $('importMsg').className = 'msg warn';
      $('importMsg').textContent = '⚠️ 剪贴板是空的，请先复制地图 JSON 再试';
      $('pasteArea').focus();
      return;
    }
    tryLoadText(text);
    return;
  }
  $('importMsg').className = 'msg warn';
  if (r.reason === 'unsupported') {
    $('importMsg').innerHTML = '⚠️ 当前环境不支持直接读取剪贴板（需 https/localhost 且浏览器允许）。请把 JSON <b>粘贴到下方文本框</b>后点「校验文本框并加载」（或 Ctrl+V）。';
  } else {
    $('importMsg').innerHTML = '⚠️ 未获得剪贴板读取权限。请在浏览器弹出的权限提示中<b>允许</b>，或把 JSON <b>粘贴到下方文本框</b>后点「校验文本框并加载」。';
  }
  $('pasteArea').focus();
});

// 复制「给 AI Agent 的地图生成提示词」到剪贴板，用户无需再打开 docs/*.md
$('copyPromptBtn').addEventListener('click', async () => {
  const ta = $('promptText');
  const msg = $('copyPromptMsg');
  ta.select();
  try {
    await navigator.clipboard.writeText(ta.value);
    msg.className = 'msg ok';
    msg.textContent = '✅ 已复制提示词，去粘贴给 AI Agent 并附上地图截图吧';
  } catch (e) {
    try { document.execCommand('copy'); } catch (_) {}
    msg.className = 'msg warn';
    msg.textContent = '⚠️ 自动复制失败，请手动选中提示词后 Ctrl+C 复制';
  }
  setTimeout(() => { msg.textContent = ''; msg.className = 'msg'; }, 2400);
});

// 拖拽到画布或页面导入
function handleDropFiles(files) {
  const f = [...files].find((x) => x.name.endsWith('.json'));
  if (!f) { flash('请拖入 .json 地图文件'); return; }
  const reader = new FileReader();
  reader.onload = () => tryLoadText(reader.result);
  reader.readAsText(f, 'utf-8');
}
window.addEventListener('dragover', (e) => { e.preventDefault(); });
window.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files.length) handleDropFiles(e.dataTransfer.files); });

$('importBtn').addEventListener('click', () => $('importPanel').classList.add('open'));
$('closeImport').addEventListener('click', () => $('importPanel').classList.remove('open'));

// ---------- 启动：加载示例地图并自检 ----------
function selfTestSample() {
  let allOk = true;
  for (const [label, m] of [['环城干道', SAMPLE_MAP], ['盘山河谷', MAP_MOUNTAIN_VALLEY]]) {
    const v = validateMap(m);
    if (!v.ok) {
      console.error(`示例地图「${label}」校验失败`, v.errors);
      showImportErrors([`示例地图「${label}」自检失败：`, ...v.errors]);
      allOk = false;
    } else {
      console.log(`示例地图「${label}」自检通过`, v.data);
    }
  }
  return allOk;
}

selfTestSample();
loadMap(SAMPLE_MAP);
