// 간단한 함대 지휘 AI. 자기 진영 시야만 사용하고, 명령도 플레이어와 같은 지휘 지연을 거친다.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const { dist, angleTo, angleDiff } = SF.util;

  class AI {
    constructor(battle, side) {
      this.b = battle;
      this.side = side;
      this.timer = 0.8 + side * 0.4;
      this.mem = new Map(); // fleetId → { key, x, y }
      const foes = battle.fleets.filter((f) => f.side !== side);
      this.enemySpawn = centroid(foes);
      this.lastContact = 0;
      this.intel = null; // 장기 미접촉 시 쓰는 대략적 정찰 정보(적 위치 추정)
      this.intelAt = -1e9;
    }

    update(dt) {
      this.timer -= dt;
      if (this.timer > 0) return;
      this.timer = 1.5;
      this.think();
    }

    known() {
      const b = this.b;
      const out = [];
      for (const e of b.fleets) {
        if (e.side === this.side || e.removed) continue;
        if (e.visible[this.side]) out.push({ f: e, x: e.x, y: e.y, vis: true });
        else {
          const ls = e.lastSeen[this.side];
          if (ls && b.time - ls.t < 20) out.push({ f: e, x: ls.x, y: ls.y, vis: false });
        }
      }
      return out;
    }

    // 접촉이 없을 때 향할 곳: 처음엔 적 출발 지점, 오래(25초) 못 찾으면 대략적 정찰 정보(오차 ±8칸)
    searchGoal() {
      const b = this.b;
      if (b.time - this.lastContact < 25) return this.enemySpawn;
      if (!this.intel || b.time - this.intelAt > 15) {
        const foes = b.fleets.filter((f) => f.side !== this.side && !f.removed);
        if (!foes.length) return this.enemySpawn;
        const c = centroid(foes);
        this.intel = b.map.nearestWalkable(c.x + b.rng.range(-8, 8), c.y + b.rng.range(-8, 8));
        this.intelAt = b.time;
      }
      return this.intel;
    }

    think() {
      const b = this.b;
      const mine = b.fleets.filter((f) => f.side === this.side && f.active);
      if (!mine.length) return;
      const known = this.known();
      if (known.some((k) => k.vis)) this.lastContact = b.time;
      const groups = new Map();
      for (const f of mine) {
        if (!groups.has(f.group)) groups.set(f.group, []);
        groups.get(f.group).push(f);
      }
      for (const [, g] of groups) {
        const gc = centroid(g);
        const near = known.filter((k) => dist(k.x, k.y, gc.x, gc.y) < 45);
        const goal = near.length ? centroid(near) : known.length ? centroid(known) : this.searchGoal();
        const dir = angleTo(gc.x, gc.y, goal.x, goal.y);
        const px = -Math.sin(dir);
        const py = Math.cos(dir);
        // 측면 순서 유지: 진행 방향의 수직축에 투영한 순서대로 정렬
        g.sort((a, c) => a.x * px + a.y * py - (c.x * px + c.y * py));
        const spacing = Math.max(...g.map((f) => f.width || 4)) + 2;
        g.forEach((f, i) => {
          const off = (i - (g.length - 1) / 2) * spacing;
          this.decide(f, known, gc, goal, dir, off);
        });
      }
    }

    decide(f, known, gc, goal, dir, off) {
      const b = this.b;
      if (f.pending.some((p) => p.kind === 'move')) return;

      // 큰 피해 + 낮은 사기 → 철수
      if (f.strength() < 0.25 && f.morale < 40) {
        if (!f.order || f.order.type !== 'retreat') this.issue(f, { type: 'retreat' }, 'retreat');
        return;
      }

      const near = known.filter((k) => dist(k.x, k.y, f.x, f.y) < 30).sort((a, c) => dist(a.x, a.y, f.x, f.y) - dist(c.x, c.y, f.x, f.y));

      // 지금 나를 쏘고 있는 적(최근 2.5초)
      const atk = b.time - f.lastHit < 2.5 ? b.fleetById(f.lastAttackerId) : null;
      const attacker = atk && !atk.removed && atk.side !== this.side && atk.visible[this.side] ? atk : null;

      if (!near.length) {
        // 접촉 없음: 집단 횡대를 유지하며 전진
        const dGoal = dist(f.x, f.y, goal.x, goal.y);
        this.wantFormation(f, dGoal > 34 ? 'column' : dGoal < 26 ? 'line' : f.formation);
        const step = Math.min(8, Math.max(0, dGoal - 12));
        const tx = gc.x + Math.cos(dir) * step - Math.sin(dir) * off;
        const ty = gc.y + Math.sin(dir) * step + Math.cos(dir) * off;
        const p = b.map.nearestWalkable(tx, ty);
        const m = this.mem.get(f.id);
        if (!f.order || !m || m.key !== 'advance' || dist(m.x, m.y, p.x, p.y) > 3) {
          this.issue(f, { type: 'move', x: p.x, y: p.y, finalHeading: dir }, 'advance', p);
        }
        return;
      }

      // 표적 선택: 가깝고, 약하고, 아군이 이미 붙잡고 있는 적, 그리고 나를 쏘고 있는 적을 선호
      let best = null;
      let bestScore = Infinity;
      for (const k of near) {
        const e = k.f;
        let score = dist(k.x, k.y, f.x, f.y) + e.strength() * 12;
        if (e.routing) score += 6;
        if (attacker && e === attacker) score -= 8;
        const engagedBy = b.fleets.filter((o) => o.side === this.side && o !== f && !o.removed && o.order && o.order.type === 'attack' && o.order.targetId === e.id).length;
        score -= Math.min(2, engagedBy) * 4;
        if (score < bestScore) {
          bestScore = score;
          best = k;
        }
      }
      const tgt = best.f;
      const counts = f.classCounts();
      const alive = f.aliveCount();
      const flanker = counts.destroyer.alive > alive / 2 && f.morale > 50;

      if (flanker) {
        const plan = this.flankPlan(f, near);
        // 우회 중에 표적이 아닌 적에게 맞거나, 집중 사격을 받거나, 사기가 꺾이면 우회를 멈추고 응전
        const heavy = (f.recentDmg || 0) > f.maxHpTotal * 0.03;
        const abort = attacker && (!plan || attacker !== plan.tgt || heavy || f.morale < 55);
        if (plan && !abort) {
          if (plan.wp) {
            this.wantFormation(f, 'column');
            const m = this.mem.get(f.id);
            if (!m || m.key !== plan.key || dist(m.x, m.y, plan.wp.x, plan.wp.y) > 3) this.issue(f, { type: 'move', x: plan.wp.x, y: plan.wp.y }, plan.key, plan.wp);
            return;
          }
          this.wantFormation(f, 'wedge');
          this.attack(f, plan.tgt);
          return;
        }
        if (abort) {
          this.wantFormation(f, dist(f.x, f.y, attacker.x, attacker.y) < 9 ? 'wedge' : 'line');
          this.attack(f, attacker);
          return;
        }
      }

      // 이동 중에 맞으면 응전: 쏘는 적이 지금 표적보다 훨씬 가까우면 그쪽으로 돌아선다
      if (attacker) {
        const cur = f.order && f.order.type === 'attack' ? b.fleetById(f.order.targetId) : null;
        const far = cur && !cur.removed ? dist(f.x, f.y, cur.x, cur.y) > dist(f.x, f.y, attacker.x, attacker.y) + 6 : true;
        if (far) {
          if (f.formation === 'column') this.wantFormation(f, 'line');
          this.attack(f, attacker);
          return;
        }
      }

      // 전열 함대: 측후방을 맞고 있으면 방원진, 아니면 횡대로 공격
      const recentlyFlanked = b.time - f.lastFlankHit < 3;
      const threats = near.filter((k) => dist(k.x, k.y, f.x, f.y) < 12).length;
      if (recentlyFlanked && threats >= 2 && f.strength() < 0.6) this.wantFormation(f, 'circle');
      else if (f.formation === 'circle' && b.time - f.lastFlankHit > 8) this.wantFormation(f, 'line');
      else if (f.formation === 'column' && dist(f.x, f.y, tgt.x, tgt.y) < 26) this.wantFormation(f, 'line');
      this.attack(f, tgt);
    }

    // 측면 우회 계획: 옆구리가 비어 있는(다른 적 함대가 막고 있지 않은) 적을 고르고,
    // 정면 쪽에 있으면 먼저 표적 옆 멀찍한 지점(정횡)으로, 그다음 뒤쪽 측면으로 돌아 들어간다.
    flankPlan(f, near) {
      const b = this.b;
      let best = null;
      let bestD = Infinity;
      for (const k of near) {
        const e = k.f;
        if (!k.vis || e.routing) continue;
        const fx = Math.cos(e.heading);
        const fy = Math.sin(e.heading);
        const rx = -fy;
        const ry = fx;
        for (const side of [1, -1]) {
          // 표적의 사거리 밖으로 크게 돈다(정면 포화를 가로지르지 않도록)
          const wide = (e.halfWidth || 3) + e.maxRange() + (f.halfWidth || 2) * 0.5 + 1;
          const ab = { x: e.x + rx * side * wide, y: e.y + ry * side * wide };
          if (ab.x < 1 || ab.y < 1 || ab.x > b.map.w - 1 || ab.y > b.map.h - 1) continue;
          // 그 옆구리를 다른 적이 막고 있으면 제외
          const blocked = b.fleets.some((o) => o !== e && !o.removed && o.side === e.side && dist(o.x, o.y, ab.x, ab.y) < (o.radius || 3) + 3);
          if (blocked) continue;
          const d = dist(f.x, f.y, ab.x, ab.y);
          if (d < bestD) {
            bestD = d;
            best = { tgt: e, side, ab, fx, fy, rx, ry };
          }
        }
      }
      if (!best) return null;
      const e = best.tgt;
      const rel = Math.abs(angleDiff(angleTo(e.x, e.y, f.x, f.y), e.heading));
      const rear = b.map.nearestWalkable(
        e.x - best.fx * ((e.halfDepth || 1) + 5) + best.rx * best.side * ((e.halfWidth || 3) + 2),
        e.y - best.fy * ((e.halfDepth || 1) + 5) + best.ry * best.side * ((e.halfWidth || 3) + 2),
      );
      if (rel < Math.PI / 2 - 0.15) return { tgt: e, wp: b.map.nearestWalkable(best.ab.x, best.ab.y), key: 'flank1' };
      if (rel < Math.PI * 0.72 && dist(f.x, f.y, rear.x, rear.y) > 4) return { tgt: e, wp: rear, key: 'flank2' };
      return { tgt: e, wp: null, key: 'flank-attack' };
    }

    attack(f, tgt) {
      const m = this.mem.get(f.id);
      if (f.order && f.order.type === 'attack' && f.order.targetId === tgt.id) return;
      if (m && m.key === 'attack:' + tgt.id && f.order) return;
      this.issue(f, { type: 'attack', targetId: tgt.id }, 'attack:' + tgt.id);
    }

    wantFormation(f, id) {
      if (f.formation === id || f.reformTimer > 0) return;
      if (f.pending.some((p) => p.kind === 'formation')) return;
      this.b.order(f, { type: 'formation', formation: id });
    }

    issue(f, order, key, p) {
      this.b.order(f, order);
      this.mem.set(f.id, { key, x: p ? p.x : f.x, y: p ? p.y : f.y });
    }
  }

  function centroid(list) {
    if (!list.length) return { x: 0, y: 0 };
    let x = 0;
    let y = 0;
    for (const o of list) {
      x += o.x;
      y += o.y;
    }
    return { x: x / list.length, y: y / list.length };
  }

  SF.AI = AI;
  SF.centroid = centroid;
})();
