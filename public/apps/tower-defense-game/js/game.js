// 游戏核心状态与逻辑：塔、敌人、弹道、波次、经济、胜负。
import { TOWER_TYPES, ENEMY_TYPES, DEFAULT_WAVES, DEFAULTS } from './config.js';

export class Game {
  constructor(mapRuntime) {
    this.map = mapRuntime;
    const data = mapRuntime.data;
    this.waves = data.waves || DEFAULT_WAVES;
    this.allowedTowers = data.towerTypes || Object.keys(TOWER_TYPES);

    this.money = data.startMoney;
    this.lives = data.startLives;
    this.towers = [];
    this.enemies = [];
    this.projectiles = [];

    this.selectedTowerType = this.allowedTowers[0] || 'cannon';
    this.phase = 'between'; // between | spawning | done
    this.currentWave = 0;
    this.waveCooldown = (this.waves[0] && this.waves[0].delay) || 0;
    this.spawnSchedule = [];
    this.spawnClock = 0;
    this.waveActive = false;

    this.gameOver = false;
    this.victory = false;
    this.paused = false;
    this.speed = 1;
    this.totalWaves = this.waves.length;

    this.lastTime = 0;
  }

  // ---------- 波次 ----------
  startWave(index) {
    const w = this.waves[index];
    const sched = [];
    let cursor = 0;
    for (const group of w.enemies) {
      for (let k = 0; k < group.count; k++) {
        sched.push({ at: cursor + k * group.interval, type: group.type });
      }
      cursor += group.count * group.interval;
    }
    sched.sort((a, b) => a.at - b.at);
    this.spawnSchedule = sched;
    this.spawnClock = 0;
    this.waveActive = true;
    this.phase = 'spawning';
  }

  spawnEnemy(typeId) {
    const tpl = ENEMY_TYPES[typeId];
    if (!tpl) return;
    const pos = this.map.positionAtDistance(0);
    this.enemies.push({
      type: typeId,
      tpl,
      hp: tpl.hp,
      maxHp: tpl.hp,
      distance: 0,
      x: pos.x,
      y: pos.y,
      slowTimer: 0,
      slowFactor: 1,
      alive: true,
    });
  }

  // ---------- 塔 ----------
  placeTower(col, row, typeId) {
    if (!this.allowedTowers.includes(typeId)) return { ok: false, reason: '该塔在本地图不可用' };
    const tpl = TOWER_TYPES[typeId];
    if (!tpl) return { ok: false, reason: '未知塔类型' };
    if (this.money < tpl.cost) return { ok: false, reason: '金币不足' };
    if (!this.map.canBuildAt(col, row)) return { ok: false, reason: '此处不可建造' };
    if (this.towers.some((t) => t.col === col && t.row === row)) return { ok: false, reason: '该格已有塔' };
    const c = this.map.tileCenter(col, row);
    this.towers.push({ type: typeId, tpl, col, row, x: c.x, y: c.y, cooldown: 0 });
    this.money -= tpl.cost;
    return { ok: true };
  }

  // ---------- 主循环 ----------
  update(dtRaw) {
    if (this.gameOver || this.victory || this.paused) return;
    const dt = dtRaw * this.speed;

    // 波次推进
    if (this.phase === 'between') {
      this.waveCooldown -= dt;
      if (this.waveCooldown <= 0) this.startWave(this.currentWave);
    }
    if (this.phase === 'spawning') {
      this.spawnClock += dt;
      while (this.spawnSchedule.length && this.spawnSchedule[0].at <= this.spawnClock) {
        const s = this.spawnSchedule.shift();
        this.spawnEnemy(s.type);
      }
      if (this.spawnSchedule.length === 0) {
        // 等本波敌人清场
        if (this.enemies.length === 0) {
          this.waveActive = false;
          if (this.currentWave + 1 < this.totalWaves) {
            this.currentWave++;
            this.phase = 'between';
            this.waveCooldown = this.waves[this.currentWave].delay;
          } else {
            this.phase = 'done';
            this.victory = true;
          }
        }
      }
    }

    // 敌人移动
    for (const e of this.enemies) {
      if (!e.alive) continue;
      if (e.slowTimer > 0) {
        e.slowTimer -= dt;
        if (e.slowTimer <= 0) { e.slowTimer = 0; e.slowFactor = 1; }
      }
      e.distance += e.tpl.speed * e.slowFactor * dt;
      const p = this.map.positionAtDistance(e.distance);
      e.x = p.x; e.y = p.y;
      if (p.done) {
        e.alive = false;
        this.lives -= 1;
        if (this.lives <= 0) { this.lives = 0; this.gameOver = true; }
      }
    }

    // 塔开火
    for (const tw of this.towers) {
      tw.cooldown -= dt;
      if (tw.cooldown > 0) continue;
      const target = this.pickTarget(tw);
      if (!target) continue;
      this.fire(tw, target);
      tw.cooldown = 1 / tw.tpl.fireRate;
    }

    // 弹道
    for (const pr of this.projectiles) {
      if (!pr.alive) continue;
      const tx = pr.target && pr.target.alive ? pr.target.x : pr.lastX;
      const ty = pr.target && pr.target.alive ? pr.target.y : pr.lastY;
      pr.lastX = tx; pr.lastY = ty;
      const dx = tx - pr.x, dy = ty - pr.y;
      const dist = Math.hypot(dx, dy);
      const step = pr.speed * dt;
      if (dist <= step) {
        this.impact(pr, tx, ty);
        pr.alive = false;
      } else {
        pr.x += (dx / dist) * step;
        pr.y += (dy / dist) * step;
      }
    }

    // 清理
    this.enemies = this.enemies.filter((e) => e.alive);
    this.projectiles = this.projectiles.filter((p) => p.alive);
  }

  pickTarget(tw) {
    const rangePx = tw.tpl.range * this.map.tileSize;
    let best = null;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const d = Math.hypot(e.x - tw.x, e.y - tw.y);
      if (d <= rangePx && (!best || e.distance > best.distance)) best = e;
    }
    return best;
  }

  fire(tw, target) {
    this.projectiles.push({
      x: tw.x, y: tw.y,
      target,
      lastX: target.x, lastY: target.y,
      speed: tw.tpl.projectileSpeed,
      damage: tw.tpl.damage,
      towerType: tw.type,
      tpl: tw.tpl,
      color: tw.tpl.color,
      alive: true,
    });
  }

  impact(pr, x, y) {
    const tpl = pr.tpl;
    if (tpl.splashRadius) {
      const r = tpl.splashRadius * this.map.tileSize;
      for (const e of this.enemies) {
        if (!e.alive) continue;
        if (Math.hypot(e.x - x, e.y - y) <= r) this.damage(e, pr.damage, pr);
      }
    } else if (pr.target && pr.target.alive) {
      this.damage(pr.target, pr.damage, pr);
    }
  }

  damage(enemy, amount, pr) {
    enemy.hp -= amount;
    if (pr.tpl.slow) {
      enemy.slowFactor = Math.min(enemy.slowFactor, pr.tpl.slow);
      enemy.slowTimer = Math.max(enemy.slowTimer, pr.tpl.slowDuration);
    }
    if (enemy.hp <= 0 && enemy.alive) {
      enemy.alive = false;
      this.money += enemy.tpl.reward;
    }
  }

  // ---------- 查询 ----------
  hud() {
    return {
      money: this.money,
      lives: this.lives,
      wave: this.currentWave + (this.phase === 'spawning' ? 1 : this.phase === 'done' ? this.totalWaves : this.currentWave),
      totalWaves: this.totalWaves,
      phase: this.phase,
      gameOver: this.gameOver,
      victory: this.victory,
      waveCooldown: Math.max(0, this.waveCooldown),
    };
  }
}
