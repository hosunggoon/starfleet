// 전투 시뮬레이션 본체: 시야, 사격, 사기·패주, 충돌, 승패. DOM에 의존하지 않는다.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const { dist, dist2, angleTo, angleDiff, makeRng, DEG } = SF.util;
  const R = SF.RULES;
  const T = SF.TERRAIN;

  class Battle {
    constructor(scenario, opts = {}) {
      this.sc = scenario;
      this.perToken = scenario.shipsPerToken || 1;
      this.map = SF.GameMap.fromScenario(scenario);
      this.rng = makeRng(((opts.seed ?? scenario.seed) || 1) * 7919 + 13);
      this.time = 0;
      this.fleets = [];
      this.effects = { beams: [], booms: [] };
      this.logs = [];
      this.listeners = [];
      this.over = false;
      this.winner = null;
      this.stats = { lostTokens: [0, 0], lostShips: [0, 0], damage: [0, 0] };
      this.visTimer = 0;
      this.contactNoted = new Set();
      this.collapseT = [0, 0]; // 각 진영이 '전세 붕괴' 상태로 머문 시간

      scenario.fleets.forEach((d, i) => this.fleets.push(new SF.Fleet(this, d, i)));
      this.initialShips = [0, 0]; // 진영별 참전 척수(잔여 % 계산 기준)
      for (const f of this.fleets) {
        f.revealUntil = [0, 0];
        f.retreatEdge = this.nearestEdge(f.x, f.y);
        this.initialShips[f.side] += f.tokenCount * this.perToken;
      }
      this.ai = [opts.aiPlayer ? new SF.AI(this, 0) : null, opts.noEnemyAI ? null : new SF.AI(this, 1)];
      this.updateVision();
    }

    nearestEdge(x, y) {
      const m = this.map;
      const opts = [
        ['left', x],
        ['right', m.w - x],
        ['top', y],
        ['bottom', m.h - y],
      ];
      opts.sort((a, b) => a[1] - b[1]);
      return opts[0][0];
    }

    fleetById(id) {
      return this.fleets[id] || null;
    }
    fleetsOf(side) {
      return this.fleets.filter((f) => f.side === side && !f.removed);
    }

    // ── 이벤트·로그 ───────────────────────────────────
    on(fn) {
      this.listeners.push(fn);
    }
    log(text, kind) {
      const entry = { t: this.time, text, kind: kind || 'info' };
      this.logs.push(entry);
      if (this.logs.length > 200) this.logs.shift();
      for (const fn of this.listeners) fn('log', entry);
    }
    emit(type, f) {
      const mine = f.side === 0;
      switch (type) {
        case 'formation':
          if (mine) this.log(`${f.name} 진형 변경 → ${f.form().name}`, 'info');
          break;
        case 'flagship':
          this.log(mine ? `${f.name} 기함 격침! 지휘가 늦어집니다` : `${f.name} 기함 격침!`, mine ? 'bad' : 'good');
          break;
        case 'destroyed':
          this.log(mine ? `${f.name} 전멸` : `${f.name} 격멸!`, mine ? 'bad' : 'good');
          break;
        case 'rout':
          this.log(mine ? `${f.name} 패주! 통제 불능` : `${f.name} 패주!`, mine ? 'bad' : 'good');
          break;
        case 'rally':
          this.log(`${f.name} 전열 재정비`, mine ? 'good' : 'warn');
          break;
        case 'withdrawn':
          this.log(mine ? `${f.name} 전장에서 철수` : `${f.name} 전장 이탈`, mine ? 'warn' : 'good');
          break;
        case 'flanked':
          if (mine) this.log(`${f.name} 측후방 피격!`, 'warn');
          break;
        case 'contact':
          this.log(`적 발견: ${f.name}`, 'warn');
          break;
      }
      for (const fn of this.listeners) fn(type, f);
    }

    nearestVisibleEnemy(f, range) {
      let best = null;
      let bd = range * range;
      for (const e of this.fleets) {
        if (e.side === f.side || e.removed || !e.visible[f.side]) continue;
        const d = dist2(f.x, f.y, e.x, e.y);
        if (d < bd) {
          bd = d;
          best = e;
        }
      }
      return best;
    }

    // ── 명령 인터페이스(플레이어·AI 공용) ────────────────
    order(f, o) {
      if (!f || f.removed) return false;
      return f.queueOrder(o);
    }

    // ── 메인 스텝 ────────────────────────────────────
    step(dt) {
      if (this.over) return;
      this.time += dt;

      this.visTimer -= dt;
      if (this.visTimer <= 0) {
        this.visTimer = 0.25;
        this.updateVision();
      }
      for (const ai of this.ai) if (ai) ai.update(dt);
      this.slotBudget = SF.RULES.slotBudget; // 함대 자리 재배정 계산 예산(스텝당)
      for (const f of this.fleets) f.update(dt);
      this.separate(dt);
      this.combat(dt);
      this.moraleStep();
      this.updateEffects(dt);
      this.checkVictory(dt);
    }

    // ── 시야 ─────────────────────────────────────────
    updateVision() {
      const m = this.map;
      for (let side = 0; side < 2; side++) {
        const observers = this.fleets.filter((f) => f.side === side && !f.removed);
        for (const e of this.fleets) {
          if (e.side === side || e.removed) continue;
          const eNeb = m.terrainAt(e.x, e.y) === T.NEBULA;
          let vis = this.time < e.revealUntil[side];
          if (!vis) {
            for (const o of observers) {
              let r = R.sensorRange;
              if (m.terrainAt(o.x, o.y) === T.NEBULA) r *= SF.TERRAIN_INFO[T.NEBULA].sensorMul;
              if (eNeb) r = Math.min(r, SF.TERRAIN_INFO[T.NEBULA].concealRange);
              if (dist2(o.x, o.y, e.x, e.y) <= r * r && m.losClear(o.x, o.y, e.x, e.y)) {
                vis = true;
                break;
              }
            }
          }
          if (vis && side === 0 && !e.visible[0]) {
            const last = e.lastSeen[0];
            if (!last || this.time - last.t > 20) this.emit('contact', e);
          }
          e.visible[side] = vis;
          if (vis) {
            e.lastSeen[side] = { x: e.x, y: e.y, heading: e.heading, t: this.time, count: e.aliveCount(), formation: e.formation };
          }
        }
      }
    }

    // ── 함대 간 겹침 해소 ─────────────────────────────
    separate(dt) {
      const fs = this.fleets.filter((f) => !f.removed);
      const k = Math.min(1, dt * 6);
      for (let i = 0; i < fs.length; i++) {
        for (let j = i + 1; j < fs.length; j++) {
          const a = fs[i];
          const b = fs[j];
          // 외접원끼리 안 닿으면 건너뛴다(대부분의 쌍)
          const ddx = a.x - b.x;
          const ddy = a.y - b.y;
          const lim = (a.radius || 2) + (b.radius || 2);
          if (ddx * ddx + ddy * ddy >= lim * lim) continue;
          // 진형 모양(타원)을 반영한 최소 간격: 마주 본 횡대끼리는 가까이 붙을 수 있다
          const enemy = a.side !== b.side;
          const minD = a.gapTo(b) * (enemy ? 0.95 : 1.0);
          const d = dist(a.x, a.y, b.x, b.y);
          if (d >= minD) continue;
          let nx;
          let ny;
          if (d < 1e-4) {
            nx = 1;
            ny = 0;
          } else {
            nx = (a.x - b.x) / d;
            ny = (a.y - b.y) / d;
          }
          const push = (minD - d) * 0.5 * (enemy ? Math.min(1, k * 2) : k);
          this.tryMove(a, a.x + nx * push, a.y + ny * push);
          this.tryMove(b, b.x - nx * push, b.y - ny * push);
        }
      }
    }
    tryMove(f, x, y) {
      const m = this.map;
      x = Math.max(0.5, Math.min(m.w - 0.5, x));
      y = Math.max(0.5, Math.min(m.h - 0.5, y));
      if (m.walkableAt(x, y) || !m.walkableAt(f.x, f.y)) {
        f.x = x;
        f.y = y;
      }
    }

    // ── 사격 ─────────────────────────────────────────
    combat(dt) {
      const rng = this.rng;
      for (const f of this.fleets) {
        if (f.removed) continue;
        const form = f.form();
        const enemies = this.fleets.filter((e) => e.side !== f.side && !e.removed && e.visible[f.side]);
        const focus = f.order && f.order.type === 'attack' ? this.fleetById(f.order.targetId) : null;
        for (const s of f.ships) {
          if (!s.alive) continue;
          s.cd -= dt;
          if (s.cd > 0) continue;
          if (f.routing || !enemies.length) {
            s.cd = 0.3;
            continue;
          }
          const def = s.def;
          let best = null;
          let bestScore = Infinity;
          let bestArc = 0;
          let bestD = 0;
          for (const e of enemies) {
            const ed = dist(s.x, s.y, e.x, e.y);
            if (ed > def.range + e.radius) continue;
            for (const t of e.ships) {
              if (!t.alive) continue;
              const d = dist(s.x, s.y, t.x, t.y);
              if (d > def.range) continue;
              // 함선 자신의 뱃머리 기준 사격 각. 뱃머리 축에 가까운 적일수록 우선(정면 포화)
              const rel = Math.abs(angleDiff(angleTo(s.x, s.y, t.x, t.y), s.h)) / DEG;
              const arc = rel <= form.frontArc ? 1 : rel <= R.sideArcLimit ? R.sideFireMul : 0;
              if (arc === 0) continue;
              const off = rel / Math.max(1, form.frontArc);
              const score = (d / arc) * (1 + R.offAxisPenalty * off * off) * (e === focus ? 0.5 : 1);
              if (score < bestScore) {
                bestScore = score;
                best = t;
                bestArc = arc;
                bestD = d;
              }
            }
          }
          if (!best) {
            s.cd = 0.25;
            continue;
          }
          if (!this.map.losClear(s.x, s.y, best.x, best.y)) {
            s.cd = 0.4;
            continue;
          }
          this.fire(f, s, best, bestArc, bestD);
          s.cd = def.cooldown * rng.range(0.85, 1.15) * (f.morale < R.moraleWaver ? 1.25 : 1);
        }
      }
    }

    fire(f, s, t, arc, d) {
      const rng = this.rng;
      const m = this.map;
      const def = s.def;
      const form = f.form();
      const tf = t.fleet;
      const tForm = tf.form();

      let acc = def.accuracy * (1 - (0.35 * d) / def.range);
      acc *= 0.65 + 0.35 * Math.max(0, f.morale) / 100;
      if (f.moving) acc *= 0.85;
      if (f.reformTimer > 0) acc *= 0.75;
      if (f.veteran) acc *= 1.1;
      if (m.terrainAt(t.x, t.y) === T.ASTEROID) acc *= SF.TERRAIN_INFO[T.ASTEROID].cover;
      if (m.terrainAt(s.x, s.y) === T.NEBULA) acc *= SF.TERRAIN_INFO[T.NEBULA].accuracyMul;
      const hit = rng() < acc;

      // 피격 방향: 표적 함대의 정면 기준
      const relIn = Math.abs(angleDiff(angleTo(tf.x, tf.y, s.x, s.y), tf.heading)) / DEG;
      let mulIn = relIn <= R.frontHitArc ? 1 : relIn <= R.rearHitArc ? tForm.sideMul : tForm.rearMul;
      if (tf.reformTimer > 0) mulIn *= 1.15;
      const shock = form.shock > 1 && arc === 1 && d < def.range * 0.6 && !tForm.antiShock ? form.shock : 1;

      f.lastFire = this.time;
      f.revealUntil[tf.side] = Math.max(f.revealUntil[tf.side], this.time + 2); // 사격하면 위치가 드러난다

      this.effects.beams.push({
        x1: s.x,
        y1: s.y,
        x2: hit ? t.x : t.x + rng.range(-0.8, 0.8),
        y2: hit ? t.y : t.y + rng.range(-0.8, 0.8),
        side: f.side,
        hit,
        heavy: s.cls === 'battleship',
        life: 0.22,
        max: 0.22,
      });
      if (!hit) return;

      // 진형 상성: 정면(또는 정면이 없는 방원진)에서는 그대로. 측후방에서는 matchupFlankMode에 따라.
      const raw = SF.matchup(form.id, tForm.id);
      const head = tForm.radial || relIn <= R.frontHitArc;
      let muDmg = 1;
      let muMor = 1;
      if (raw) {
        if (head || R.matchupFlankMode === 'full') {
          muDmg = raw.dmg;
          muMor = raw.morale;
        } else if (R.matchupFlankMode === 'halfMul') {
          muDmg = 1 + (raw.dmg - 1) / 2;
          muMor = 1 + (raw.morale - 1) / 2;
        } else if (R.matchupFlankMode === 'halfAdd') {
          // 측후방 배율에 상성 보너스의 절반을 '더한다': (mulIn + 보너스/2) ÷ mulIn
          muDmg = (mulIn + (raw.dmg - 1) / 2) / mulIn;
          muMor = (mulIn + (raw.morale - 1) / 2) / mulIn;
        }
      }
      const mu = muDmg !== 1 ? raw : null;
      const dmg = R.damageMul * def.damage * form.attack * arc * mulIn * tForm.defense * shock * muDmg * rng.range(0.8, 1.2);
      t.hp -= dmg;
      t.flash = 0.15;
      this.stats.damage[f.side] += dmg;
      if (mu) this.noteMatchup(f, tf, mu, head);
      const prevFlank = tf.lastFlankHit;
      tf.onHit(dmg, mulIn * shock * muMor, f);
      if (mulIn > 1.01 && this.time - prevFlank > 8 && tf.side === 0) this.emit('flanked', tf);
      if (t.hp <= 0 && t.alive) {
        t.alive = false;
        f.kills++;
        this.stats.lostTokens[tf.side]++;
        this.stats.lostShips[tf.side] += this.perToken;
        this.effects.booms.push({ x: t.x, y: t.y, life: 0.9, max: 0.9, size: t.def.size, side: tf.side });
        tf.onShipLost(t, mulIn);
        if (tf.aliveCount() === 0) {
          tf.removed = true;
          tf.removedReason = 'destroyed';
          this.emit('destroyed', tf);
          this.shakeNeighbors(tf, 8);
        }
      }
    }

    // 플레이어가 낀 상성 발동은 로그로 알려 준다(같은 함대 쌍은 30초에 한 번)
    noteMatchup(f, tf, mu, head) {
      this.matchupLog = this.matchupLog || new Map();
      this.matchupStats = this.matchupStats || {};
      this.matchupStats[mu.short] = (this.matchupStats[mu.short] || 0) + 1;
      if (f.side !== 0 && tf.side !== 0) return;
      const key = f.id + '>' + tf.id;
      const last = this.matchupLog.get(key);
      if (last !== undefined && this.time - last < 30) return;
      this.matchupLog.set(key, this.time);
      const good = f.side === 0;
      const how = head ? `피해 ×${mu.dmg}` : SF.matchupFlankText(mu);
      this.log(`${mu.name}: ${f.name} → ${tf.name} (${how})`, good ? 'good' : 'bad');
    }

    shakeNeighbors(f, amount) {
      for (const o of this.fleets) {
        if (o === f || o.side !== f.side || o.removed) continue;
        if (dist(o.x, o.y, f.x, f.y) < 12) o.morale -= amount;
      }
    }

    // ── 사기·패주·철수 ───────────────────────────────
    moraleStep() {
      for (const f of this.fleets) {
        if (f.removed) continue;
        if (!f.routing && f.morale <= 0) {
          f.routing = true;
          f.order = null;
          f.pending = [];
          this.emit('rout', f);
          this.shakeNeighbors(f, 10);
        } else if (f.routing && this.time - f.lastHit > R.rallyAfter && f.strength() > 0.2) {
          f.routing = false;
          f.morale = 30;
          f.order = null;
          this.emit('rally', f);
        }
        if ((f.routing || (f.order && f.order.type === 'retreat')) && f.atRetreatEdge()) {
          f.removed = true;
          f.removedReason = f.routing ? 'routed' : 'withdrawn';
          this.emit('withdrawn', f);
        }
      }
    }

    updateEffects(dt) {
      const ef = this.effects;
      for (const b of ef.beams) b.life -= dt;
      for (const b of ef.booms) b.life -= dt;
      if (ef.beams.length > 600) ef.beams.splice(0, ef.beams.length - 600);
      ef.beams = ef.beams.filter((b) => b.life > 0);
      ef.booms = ef.booms.filter((b) => b.life > 0);
    }

    // 각 진영의 전력 평가: 싸울 수 있는 전력(패주 제외)과, 재집결 가능성을 반영한 잠재 전력
    forceOf(side) {
      let effective = 0;
      let potential = 0;
      for (const f of this.fleets) {
        if (f.side !== side || f.removed) continue;
        const hp = f.hpTotal();
        if (!f.routing) effective += hp;
        else if (f.strength() > 0.2) potential += hp * 0.5;
      }
      return { effective, potential: effective + potential };
    }

    // 승패: 한쪽 함대가 전부 사라지면 즉시, 아니면 '전세 붕괴'가 일정 시간 이어질 때 전군 퇴각으로 끝난다.
    // 패주했던 함대가 재집결해 전력이 돌아오면 붕괴 시계는 초기화된다.
    checkVictory(dt) {
      const any0 = this.fleets.some((f) => f.side === 0 && !f.removed);
      const any1 = this.fleets.some((f) => f.side === 1 && !f.removed);
      if (!any0 || !any1) return this.finish(any0 ? 0 : any1 ? 1 : -1, null);
      const F = [this.forceOf(0), this.forceOf(1)];
      for (let s = 0; s < 2; s++) {
        const collapsed = F[s].effective === 0 || F[s].potential < R.collapseRatio * F[1 - s].effective;
        if (collapsed) {
          if (this.collapseT[s] === 0) {
            this.log(s === 1 ? `적 전선 붕괴! ${R.collapseTime}초 안에 회복하지 못하면 적이 퇴각합니다` : `아군 전선 붕괴 위기! ${R.collapseTime}초 안에 회복하지 못하면 패배합니다`, s === 1 ? 'good' : 'bad');
          }
          this.collapseT[s] += dt;
        } else if (this.collapseT[s] > 0) {
          this.collapseT[s] = 0;
          this.log(s === 1 ? '적이 전열을 수습했습니다' : '아군 전열 수습', s === 1 ? 'warn' : 'good');
        }
      }
      const lost0 = this.collapseT[0] >= R.collapseTime;
      const lost1 = this.collapseT[1] >= R.collapseTime;
      if (lost0 || lost1) this.finish(lost0 && lost1 ? -1 : lost1 ? 0 : 1, lost1 && !lost0 ? 1 : lost0 && !lost1 ? 0 : null);
    }

    finish(winner, retreatingSide) {
      this.over = true;
      this.winner = winner;
      // 전세 붕괴로 끝나면 진 쪽의 남은 함대는 전군 퇴각
      if (retreatingSide !== null) for (const f of this.fleets) if (f.side === retreatingSide && !f.removed) f.endRetreat = true;
      const how = retreatingSide === 1 ? ' — 적 전군 퇴각' : retreatingSide === 0 ? ' — 아군 전군 퇴각' : '';
      this.log(winner === 0 ? `승리!${how}` : winner === 1 ? `패배…${how}` : '양군 모두 전투 불능', winner === 0 ? 'good' : 'bad');
      for (const fn of this.listeners) fn('end', winner);
    }
  }

  SF.Battle = Battle;
})();
