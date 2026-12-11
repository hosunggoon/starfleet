// 함대 지휘 AI. 자기 진영 시야만 사용하고, 명령도 플레이어와 같은 지휘 지연을 거친다.
//
// 기초 전술 개념 (수치는 data.js의 SF.AI_RULES)
//  - 전열(line): 그룹이 횡렬을 이뤄 전진하고, 각 함대는 '자기 정면'의 적을 맡는다(정면 분담).
//  - 예비대(reserve): 3개 이상 함대 그룹은 1개를 전열 뒤에 남겨 두고, 측면이 뚫리거나 전열에 구멍이 나거나
//    무너지는 적이 보이면 투입한다.
//  - 상호 지원: 아군이 측후방을 맞으면 가까운 여유 함대(예비대 우선)가 그 적을 친다.
//  - 우회: 구축함 위주 함대는 옆구리가 빈 적을 골라 사거리 밖으로 크게 돌아 측후방을 친다.
//  - 재정비(regroup): 사기가 꺾인 함대는 패주하기 전에 전열 뒤로 물러나 사기를 회복하고 돌아온다.
//  - 방진 회피: 방원진은 정면으로 두드려 봐야 이득이 적으니, 다른 표적이 있으면 그쪽을 노린다.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const { dist, angleTo, angleDiff } = SF.util;
  const A = SF.AI_RULES;

  class AI {
    constructor(battle, side) {
      this.b = battle;
      this.side = side;
      this.timer = 0.8 + side * 0.4;
      this.mem = new Map(); // fleetId → { key, x, y } 마지막으로 내린 명령
      this.roles = new Map(); // fleetId → 'line' | 'reserve' | 'regroup'
      this.helpers = new Map(); // 지원 임무 키 → { helper, target, t }
      const foes = battle.fleets.filter((f) => f.side !== side);
      this.enemySpawn = centroid(foes);
      this.lastContact = 0;
      this.intel = null; // 장기 미접촉 시 쓰는 대략적 정찰 정보(적 위치 추정)
      this.intelAt = -1e9;
      this.assignReserves();
    }

    // 그룹마다 전열 뒤쪽 함대 하나를 예비대로 지정
    assignReserves() {
      const groups = this.groupsOf(this.b.fleets.filter((f) => f.side === this.side));
      for (const g of groups.values()) {
        for (const f of g) this.roles.set(f.id, 'line');
        if (g.length < A.reserveMinGroup) continue;
        const gc = centroid(g);
        const dir = angleTo(gc.x, gc.y, this.enemySpawn.x, this.enemySpawn.y);
        const ahead = (f) => (f.x - gc.x) * Math.cos(dir) + (f.y - gc.y) * Math.sin(dir);
        // 우회 담당(구축함 위주)이 아닌 함대 중 가장 뒤에 있는 함대
        const cand = g.filter((f) => !this.isFlankerType(f)).sort((a, c) => ahead(a) - ahead(c));
        if (cand.length) this.roles.set(cand[0].id, 'reserve');
      }
    }

    groupsOf(list) {
      const groups = new Map();
      for (const f of list) {
        if (!groups.has(f.group)) groups.set(f.group, []);
        groups.get(f.group).push(f);
      }
      return groups;
    }

    role(f) {
      return this.roles.get(f.id) || 'line';
    }

    isFlankerType(f) {
      return f.classCounts().destroyer.alive > f.aliveCount() / 2;
    }

    update(dt) {
      this.timer -= dt;
      if (this.timer > 0) return;
      this.timer = A.think;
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

      for (const g of this.groupsOf(mine).values()) {
        // 그룹 중심과 진행 방향은 전열 함대 기준(예비대·재정비 함대 제외)
        const front = g.filter((f) => this.role(f) === 'line');
        const base = front.length ? front : g;
        const gc = centroid(base);
        const near = known.filter((k) => dist(k.x, k.y, gc.x, gc.y) < 45);
        const goal = near.length ? centroid(near) : known.length ? centroid(known) : this.searchGoal();
        const dir = angleTo(gc.x, gc.y, goal.x, goal.y);
        const px = -Math.sin(dir);
        const py = Math.cos(dir);
        const lat = (o) => o.x * px + o.y * py;
        // 측면 순서 유지: 진행 방향의 수직축에 투영한 순서대로 정렬
        front.sort((a, c) => lat(a) - lat(c));
        const spacing = Math.max(...base.map((f) => f.width || 4)) + 2;
        const ctx = { known, gc, goal, dir, off: 0, frontage: this.assignFrontage(front, near, lat) };
        front.forEach((f, i) => {
          ctx.off = (i - (front.length - 1) / 2) * spacing;
          this.decide(f, ctx);
        });
        ctx.off = 0;
        for (const f of g) if (!front.includes(f)) this.decide(f, ctx);
      }
      this.support(mine);
    }

    // 정면 분담: 전열 함대를 한쪽부터, 적 함대도 같은 쪽부터 대응시킨다(모두가 한 적에게 몰리지 않게).
    assignFrontage(front, near, lat) {
      const out = new Map();
      const foes = near.filter((k) => !k.f.routing).sort((a, c) => lat(a) - lat(c));
      if (!front.length || !foes.length) return out;
      const n = front.length;
      const m = foes.length;
      front.forEach((f, i) => {
        let j = n === 1 ? Math.floor((m - 1) / 2) : Math.round((i * (m - 1)) / (n - 1));
        // 방원진은 피하고 옆의 적을 맡는다(다른 선택지가 있을 때)
        if (foes[j].f.formation === 'circle') {
          for (const dj of [1, -1, 2, -2]) {
            const k = foes[j + dj];
            if (k && k.f.formation !== 'circle') {
              j += dj;
              break;
            }
          }
        }
        out.set(f.id, foes[j]);
      });
      return out;
    }

    decide(f, ctx) {
      const b = this.b;
      if (f.pending.some((p) => p.kind === 'move')) return;
      const { known, gc, goal, dir } = ctx;

      // 큰 피해 + 낮은 사기 → 전장 이탈
      if (f.strength() < A.retreatStrength && f.morale < A.retreatMorale) {
        if (!f.order || f.order.type !== 'retreat') this.issue(f, { type: 'retreat' }, 'retreat');
        return;
      }

      // 재정비: 사기가 꺾이면 패주하기 전에 전열 뒤로 물러나 회복 후 복귀
      if (this.role(f) !== 'regroup' && f.morale < A.regroupMorale) {
        this.roles.set(f.id, 'regroup');
        this.dropJobsOf(f);
      }
      if (this.role(f) === 'regroup') {
        if (f.morale >= Math.min(A.regroupResume, f.moraleCap() - 3)) {
          this.roles.set(f.id, 'line');
        } else {
          const p = b.map.nearestWalkable(gc.x - Math.cos(dir) * A.regroupBack, gc.y - Math.sin(dir) * A.regroupBack);
          const m = this.mem.get(f.id);
          if (!m || m.key !== 'regroup' || dist(m.x, m.y, p.x, p.y) > 4) this.issue(f, { type: 'move', x: p.x, y: p.y, finalHeading: dir }, 'regroup', p);
          return;
        }
      }

      // 예비대: 전열 뒤에서 대기(투입은 support()에서 결정). 직접 공격받으면 바로 응전
      if (this.role(f) === 'reserve' && b.time - f.lastHit < 2.5) {
        const x = b.fleetById(f.lastAttackerId);
        if (x && !x.removed && x.visible[this.side]) this.dispatch(f, x, -1 - f.id);
        return;
      }
      if (this.role(f) === 'reserve') {
        const p = b.map.nearestWalkable(gc.x - Math.cos(dir) * A.reserveBack, gc.y - Math.sin(dir) * A.reserveBack);
        this.wantFormation(f, 'line');
        const m = this.mem.get(f.id);
        if (!m || m.key !== 'reserve' || dist(m.x, m.y, p.x, p.y) > 4) this.issue(f, { type: 'move', x: p.x, y: p.y, finalHeading: dir }, 'reserve', p);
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
        const tx = gc.x + Math.cos(dir) * step - Math.sin(dir) * ctx.off;
        const ty = gc.y + Math.sin(dir) * step + Math.cos(dir) * ctx.off;
        const p = b.map.nearestWalkable(tx, ty);
        const m = this.mem.get(f.id);
        if (!f.order || !m || m.key !== 'advance' || dist(m.x, m.y, p.x, p.y) > 3) {
          this.issue(f, { type: 'move', x: p.x, y: p.y, finalHeading: dir }, 'advance', p);
        }
        return;
      }

      // 지원 임무 중이면 그 표적을 끝까지 친다
      const job = [...this.helpers.values()].find((h) => h.helper === f.id);
      if (job) {
        const t = b.fleetById(job.target);
        if (t && !t.removed && !t.routing && b.time - job.t < A.supportTimeout) {
          this.attack(f, t);
          return;
        }
      }

      if (this.isFlankerType(f) && f.morale > A.flankerMorale) {
        const plan = this.flankPlan(f, near);
        // 우회 중에 표적이 아닌 적에게 맞거나, 집중 사격을 받거나, 사기가 꺾이면 우회를 멈추고 응전
        const heavy = (f.recentDmg || 0) > f.maxHpTotal * A.flankAbortDmg;
        const abort = attacker && (!plan || attacker !== plan.tgt || heavy || f.morale < A.flankAbortMorale);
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

      // 이동 중에 맞으면 응전: 쏘는 적이 지금 표적보다 훨씬 가까우면 그쪽으로 돌아선다(방원진은 무시)
      if (attacker && attacker.formation !== 'circle') {
        const cur = f.order && f.order.type === 'attack' ? b.fleetById(f.order.targetId) : null;
        const far = cur && !cur.removed ? dist(f.x, f.y, cur.x, cur.y) > dist(f.x, f.y, attacker.x, attacker.y) + 6 : true;
        if (far) {
          if (f.formation === 'column') this.wantFormation(f, 'line');
          this.attack(f, attacker);
          return;
        }
      }

      // 정면 분담으로 맡은 적. 단, 그보다 훨씬 가까운 적이 있으면 그쪽(국지 위협 우선)
      let tgt = null;
      const assigned = ctx.frontage.get(f.id);
      const closest = near.find((k) => !k.f.routing) || near[0];
      if (assigned && dist(assigned.x, assigned.y, f.x, f.y) <= dist(closest.x, closest.y, f.x, f.y) + 12) tgt = assigned.f;
      if (!tgt) tgt = this.bestTarget(f, near, attacker);

      this.chooseFormation(f, tgt, near);
      this.attack(f, tgt);
    }

    // 진형 선택: 위기 대응과 상성(횡대 > 종대·방원진, 쐐기진 > 횡대, 방원진 > 쐐기진)
    chooseFormation(f, tgt, near) {
      const b = this.b;
      const dT = dist(f.x, f.y, tgt.x, tgt.y);
      const recentlyFlanked = b.time - f.lastFlankHit < 3;
      const threats = near.filter((k) => dist(k.x, k.y, f.x, f.y) < 12).length;
      const wedgeNear = near.some((k) => k.vis && k.f.formation === 'wedge' && !k.f.routing && dist(k.x, k.y, f.x, f.y) < A.squareVsWedgeRange);
      // 방진은 전열 포격에 약하므로, 적 횡대가 가까이 있으면 쐐기에 맞서 방진을 짜지 않는다
      const lineNear = near.some((k) => k.vis && k.f.formation === 'line' && !k.f.routing && dist(k.x, k.y, f.x, f.y) < A.squareVsWedgeRange);
      let want = null;
      if (recentlyFlanked && threats >= 2 && f.strength() < 0.6 && !lineNear) want = 'circle'; // 측후방 포위 → 방진으로 버팀(적 전열 포격권 밖일 때만)
      else if (wedgeNear && !lineNear) want = 'circle'; // 쐐기 돌격에는 방진
      else if (dT < A.counterRange) {
        if (tgt.formation === 'column' || tgt.formation === 'circle') want = 'line'; // T자 전법, 밀집 대형 포격
        else if (tgt.formation === 'line' && this.isFlankerType(f) && dT < A.breakthroughRange) want = 'wedge'; // 전열 돌파
        else if (f.formation === 'circle' && b.time - f.lastFlankHit > 8) want = 'line'; // 위기가 지나면 전열 복귀
        else if (f.formation === 'column') want = 'line';
      }
      if (want) this.wantFormation(f, want);
    }

    // 표적 점수: 가깝고, 약하고, 아군이 이미 붙잡은 적, 나를 쏘는 적을 선호. 방원진은 기피
    bestTarget(f, near, attacker) {
      const b = this.b;
      let best = null;
      let bestScore = Infinity;
      for (const k of near) {
        const e = k.f;
        let score = dist(k.x, k.y, f.x, f.y) + e.strength() * 12;
        if (e.routing) score += 6;
        if (e.formation === 'circle') score += A.circlePenalty;
        if (attacker && e === attacker && e.formation !== 'circle') score -= A.attackerBonus;
        const engagedBy = b.fleets.filter((o) => o.side === this.side && o !== f && !o.removed && o.order && o.order.type === 'attack' && o.order.targetId === e.id).length;
        score -= Math.min(2, engagedBy) * 4;
        if (score < bestScore) {
          bestScore = score;
          best = k;
        }
      }
      return best.f;
    }

    dropJobsOf(f) {
      for (const [k, h] of this.helpers) if (h.helper === f.id) this.helpers.delete(k);
    }

    // 상호 지원과 예비대 투입
    support(mine) {
      const b = this.b;
      // 끝난 지원 임무 정리
      for (const [k, h] of this.helpers) {
        const t = b.fleetById(h.target);
        const helper = b.fleetById(h.helper);
        if (!t || t.removed || t.routing || !helper || !helper.active || this.role(helper) === 'regroup' || b.time - h.t > A.supportTimeout) this.helpers.delete(k);
      }
      const busy = new Set([...this.helpers.values()].map((h) => h.helper));
      const free = (o) => o.active && !busy.has(o.id) && this.role(o) !== 'regroup' && b.time - o.lastHit > 3;
      const helped = new Set([...this.helpers.keys()]);

      // 1) 측후방을 맞는 아군을 돕는다(예비대 우선, 없으면 가까운 여유 함대)
      for (const ally of mine) {
        if (helped.has(ally.id) || b.time - ally.lastFlankHit >= 3) continue;
        const threat = b.fleetById(ally.lastAttackerId);
        if (!threat || threat.removed || !threat.visible[this.side]) continue;
        const score = (o) => (this.role(o) === 'reserve' ? -100 : 0) + dist(o.x, o.y, threat.x, threat.y);
        const cands = mine.filter((o) => o !== ally && free(o) && dist(o.x, o.y, threat.x, threat.y) < A.supportRange).sort((a, c) => score(a) - score(c));
        if (!cands.length) continue;
        this.dispatch(cands[0], threat, ally.id);
        busy.add(cands[0].id);
        helped.add(ally.id);
      }

      // 2) 예비대의 기회 투입: 전열에 구멍이 났거나(패주·재정비) 무너지는 적이 가까이 보일 때
      for (const r of mine) {
        if (this.role(r) !== 'reserve' || busy.has(r.id)) continue;
        const others = mine.filter((o) => o.group === r.group && o !== r);
        if (!others.length) {
          this.roles.set(r.id, 'line'); // 혼자 남은 예비대는 기다릴 이유가 없다
          continue;
        }
        let target = null;
        const hole = b.fleets.find((o) => o.side === this.side && o.group === r.group && !o.removed && (o.routing || this.role(o) === 'regroup'));
        if (hole) {
          const x = b.fleetById(hole.lastAttackerId);
          if (x && !x.removed && x.visible[this.side]) target = x;
        }
        if (!target) {
          target =
            b.fleets.find((e) => e.side !== this.side && !e.removed && e.visible[this.side] && (e.routing || e.strength() < A.exploitStrength) && dist(e.x, e.y, r.x, r.y) < A.exploitRange) || null;
        }
        if (target) this.dispatch(r, target, -1 - r.id);
      }
    }

    dispatch(h, target, key) {
      const b = this.b;
      const wasReserve = this.role(h) === 'reserve';
      this.roles.set(h.id, 'line');
      this.helpers.set(key, { helper: h.id, target: target.id, t: b.time });
      this.wantFormation(h, this.isFlankerType(h) && dist(h.x, h.y, target.x, target.y) < 12 ? 'wedge' : 'line');
      if (!(h.order && h.order.type === 'attack' && h.order.targetId === target.id)) this.issue(h, { type: 'attack', targetId: target.id }, 'attack:' + target.id);
      // 플레이어 눈에 보이는 적 예비대 투입은 알려 준다
      if (wasReserve && this.side === 1 && h.visible[0]) b.log(`${h.name}(예비대) 투입`, 'warn');
    }

    // 측면 우회 계획: 옆구리가 비어 있는(다른 적 함대가 막고 있지 않은) 적을 고르고,
    // 정면 쪽에 있으면 먼저 표적 옆 멀찍한 지점(정횡)으로, 그다음 뒤쪽 측면으로 돌아 들어간다.
    flankPlan(f, near) {
      const b = this.b;
      let best = null;
      let bestD = Infinity;
      for (const k of near) {
        const e = k.f;
        if (!k.vis || e.routing || e.formation === 'circle') continue; // 방진은 옆구리가 없다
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
