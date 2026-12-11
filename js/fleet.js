// 함선(기호)과 함대(조작 단위). 함대가 명령·진형·사기를 갖고, 함선은 진형 슬롯을 따라 움직이며 개별로 사격한다.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const { clamp, dist, angleTo, angleDiff, wrapAngle, DEG } = SF.util;
  const R = SF.RULES;

  // 뱃머리 기준 이동 방향(rel, 0~π)에 따른 속도 배율: 앞 1 → 옆 side → 뒤 back (선형 보간)
  function dirFactor(rel, side, back) {
    const h = Math.PI / 2;
    return rel <= h ? 1 - (1 - side) * (rel / h) : side - (side - back) * ((rel - h) / h);
  }
  SF.dirFactor = dirFactor;

  // 헝가리안 알고리즘: n×n 비용(행 우선 평면 배열)에서 합이 최소인 배정. 반환 ans[행] = 열
  // 버퍼는 재사용한다(자리 배정이 자주 불리므로 할당을 줄임)
  let hbuf = null;
  function hungarian(cost, n) {
    if (!hbuf || hbuf.n < n) {
      const m = Math.max(n, 32) + 1;
      hbuf = { n: m - 1, u: new Float64Array(m), v: new Float64Array(m), minv: new Float64Array(m), p: new Int32Array(m), way: new Int32Array(m), used: new Uint8Array(m) };
    }
    const { u, v, minv, p, way, used } = hbuf;
    const INF = 1e18;
    u.fill(0, 0, n + 1);
    v.fill(0, 0, n + 1);
    p.fill(0, 0, n + 1);
    for (let i = 1; i <= n; i++) {
      p[0] = i;
      let j0 = 0;
      minv.fill(INF, 0, n + 1);
      used.fill(0, 0, n + 1);
      do {
        used[j0] = 1;
        const i0 = p[j0];
        const row = (i0 - 1) * n - 1;
        const ui0 = u[i0];
        let delta = INF;
        let j1 = 0;
        for (let j = 1; j <= n; j++) {
          if (used[j]) continue;
          const cur = cost[row + j] - ui0 - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
        for (let j = 0; j <= n; j++) {
          if (used[j]) {
            u[p[j]] += delta;
            v[j] -= delta;
          } else minv[j] -= delta;
        }
        j0 = j1;
      } while (p[j0] !== 0);
      do {
        const j1 = way[j0];
        p[j0] = p[j1];
        j0 = j1;
      } while (j0);
    }
    const ans = new Int32Array(n);
    for (let j = 1; j <= n; j++) if (p[j]) ans[p[j] - 1] = j - 1;
    return ans;
  }

  class Ship {
    constructor(clsId, fleet, index) {
      this.cls = clsId;
      this.def = SF.SHIP_CLASSES[clsId];
      this.fleet = fleet;
      this.index = index;
      this.hp = this.def.hp;
      this.maxHp = this.def.hp;
      this.alive = true;
      this.flagship = false;
      this.fx = 0; // 진형 슬롯(함대 기준 좌표: +fx 앞, +fy 오른쪽)
      this.fy = 0;
      this.x = fleet.x;
      this.y = fleet.y;
      this.cd = 0;
      this.flash = 0; // 피격 연출
      this.h = fleet.heading; // 함선 자신의 뱃머리 방향
    }
  }

  class Fleet {
    constructor(battle, def, id) {
      this.battle = battle;
      this.id = id;
      this.side = def.side;
      this.name = def.name;
      this.group = def.group || 'main';
      this.x = def.x;
      this.y = def.y;
      this.heading = def.heading || 0;
      this.hc = Math.cos(this.heading); // 방향 cos/sin 캐시(매 스텝 갱신)
      this.hs = Math.sin(this.heading);
      this.desiredHeading = this.heading;
      this.formation = def.formation || 'line';
      this.reformTimer = 0; // 0보다 크면 진형 재편 중
      this.reformT = 0; // 재편 경과 시간
      this.reformProgress = 1; // 자리에 도착한 함선 비율
      this.lastAttackerId = -1;
      this.morale = def.morale || 80;
      this.baseMorale = this.morale;
      this.veteran = !!def.veteran;
      this.stance = 'auto'; // auto: 사각의 적에게 자동 대응, hold: 방향 고정
      this.order = null;
      this.pending = []; // 지휘 지연 중인 명령
      this.routing = false;
      this.removed = false;
      this.removedReason = null; // 'destroyed' | 'withdrawn' | 'routed'
      this.moving = false;
      this.lastHit = -999;
      this.lastFlankHit = -999;
      this.lastFire = -999;
      this.reactTimer = 0;
      this.visible = [def.side === 0, def.side === 1];
      this.lastSeen = [null, null];
      this.kills = 0;
      this.flagshipLost = false;
      this.retreatEdge = null;

      this.ships = [];
      let i = 0;
      for (const cls of SF.CLASS_ORDER) {
        const n = (def.comp && def.comp[cls]) || 0;
        for (let k = 0; k < n; k++) this.ships.push(new Ship(cls, this, i++));
      }
      this.tokenCount = this.ships.length;
      this.maxHpTotal = this.ships.reduce((s, sh) => s + sh.maxHp, 0);
      // 기함: 가장 무거운 함종의 첫 함선
      if (this.ships.length) this.ships[0].flagship = true;

      this.computeSlots();
      for (const s of this.ships) {
        const p = this.slotWorld(s);
        s.x = p.x;
        s.y = p.y;
      }
      this._placed = true; // 이후 재편·손실 때는 이동 거리 기준 배정
    }

    // ── 상태 조회 ──────────────────────────────────────
    get alive() {
      return !this.removed;
    }
    get active() {
      return !this.removed && !this.routing;
    }
    aliveShips() {
      return this.ships.filter((s) => s.alive);
    }
    aliveCount() {
      let n = 0;
      for (const s of this.ships) if (s.alive) n++;
      return n;
    }
    hpTotal() {
      let h = 0;
      for (const s of this.ships) if (s.alive) h += Math.max(0, s.hp);
      return h;
    }
    strength() {
      return this.maxHpTotal ? this.hpTotal() / this.maxHpTotal : 0;
    }
    // 화면에 표시할 척수(기호 1개 = shipsPerToken척, 손상 비율만큼 줄어든다)
    displayShips(perToken) {
      if (perToken <= 1) return this.aliveCount();
      let n = 0;
      for (const s of this.ships) if (s.alive) n += Math.ceil((Math.max(0, s.hp) / s.maxHp) * perToken);
      return n;
    }
    // 처음 척수 대비 남은 비율(%, 정수). 조금이라도 남아 있으면 최소 1%
    remainingPct(perToken) {
      const total = this.tokenCount * perToken;
      if (!total) return 0;
      const cur = this.displayShips(perToken);
      const p = Math.round((100 * cur) / total);
      return cur > 0 ? Math.max(1, p) : 0;
    }
    classCounts() {
      const out = {};
      for (const c of SF.CLASS_ORDER) out[c] = { alive: 0, total: 0 };
      for (const s of this.ships) {
        out[s.cls].total++;
        if (s.alive) out[s.cls].alive++;
      }
      return out;
    }
    form() {
      return SF.FORMATIONS[this.formation];
    }
    maxRange() {
      let r = 0;
      for (const s of this.ships) if (s.alive) r = Math.max(r, s.def.range);
      return r;
    }
    // 쉬면서 회복할 수 있는 사기 상한(전력이 줄수록, 기함을 잃으면 낮아진다)
    moraleCap() {
      return this.baseMorale * (0.5 + 0.5 * this.strength()) - (this.flagshipLost ? 10 : 0);
    }
    // (ux, uy) 방향으로 진형 외곽까지의 거리(타원 근사). 횡대는 앞뒤로 얇고 좌우로 넓다.
    extentToward(ux, uy) {
      const c = this.hc;
      const sn = this.hs;
      const along = ux * c + uy * sn;
      const across = -ux * sn + uy * c;
      const a = this.halfDepth || this.radius;
      const b = this.halfWidth || this.radius;
      return Math.sqrt(a * a * along * along + b * b * across * across);
    }
    // 두 함대 중심 사이에 필요한 최소 거리(진형 모양 반영)
    gapTo(o) {
      const d = dist(this.x, this.y, o.x, o.y) || 1e-4;
      const ux = (o.x - this.x) / d;
      const uy = (o.y - this.y) / d;
      return this.extentToward(ux, uy) + o.extentToward(-ux, -uy);
    }
    // 표적 함대에 사거리가 닿는 내 함선의 비율(0~1). 공격 명령의 접근 거리 판단에 쓴다.
    // 표적을 정면으로 마주 봤을 때, 정면 사격 호 안에서 사거리가 닿는 함선만 센다.
    coverageOf(t) {
      const face = angleTo(this.x, this.y, t.x, t.y);
      const fcx = Math.cos(face);
      const fcy = Math.sin(face);
      const arcR = this.form().frontArc * DEG;
      const cosArc = Math.cos(arcR);
      const all = arcR >= Math.PI - 1e-6;
      const radial = !!this.form().radial;
      let n = 0;
      let ok = 0;
      for (const s of this.ships) {
        if (!s.alive) continue;
        n++;
        const r2 = s.def.range * s.def.range;
        for (const e of t.ships) {
          if (!e.alive) continue;
          const dx = e.x - s.x;
          const dy = e.y - s.y;
          const d2 = dx * dx + dy * dy;
          // 방원진은 함선 자신의 방향 기준, 그 외는 표적을 마주 본 방향 기준
          const ax = radial ? Math.cos(s.h) : fcx;
          const ay = radial ? Math.sin(s.h) : fcy;
          if (d2 <= r2 && (all || dx * ax + dy * ay >= cosArc * Math.sqrt(d2))) {
            ok++;
            break;
          }
        }
      }
      return n ? ok / n : 0;
    }
    // 적 함대의 진형을 뚫고 지나가지 못하게: 적 쪽으로 파고드는 이동 성분을 없앤다(옆으로는 미끄러질 수 있음)
    blockByEnemies(x1, y1) {
      const b = this.battle;
      let mx = x1 - this.x;
      let my = y1 - this.y;
      const rr = this.radius || 2;
      for (const e of b.fleets) {
        if (e.removed || e.side === this.side) continue;
        // 외접원끼리도 안 닿으면 볼 필요 없음(빠른 제외)
        const ex = this.x + mx - e.x;
        const ey = this.y + my - e.y;
        const lim = rr + (e.radius || 2);
        if (ex * ex + ey * ey >= lim * lim) continue;
        const d0 = dist(this.x, this.y, e.x, e.y);
        const g = this.gapTo(e) * 0.95;
        if (dist(this.x + mx, this.y + my, e.x, e.y) >= g || d0 < 1e-4) continue;
        const ux = (e.x - this.x) / d0;
        const uy = (e.y - this.y) / d0;
        const along = mx * ux + my * uy;
        if (along > 0) {
          mx -= ux * along;
          my -= uy * along;
        }
      }
      return { x: this.x + mx, y: this.y + my };
    }
    // 교전 거리: 살아 있는 함선 사거리의 중앙값 근처
    engageRange() {
      const rs = this.ships.filter((s) => s.alive).map((s) => s.def.range);
      if (!rs.length) return 6;
      rs.sort((a, b) => a - b);
      return rs[Math.floor(rs.length / 2)] * 0.85;
    }
    speed() {
      let v = Infinity;
      for (const s of this.ships) if (s.alive) v = Math.min(v, s.def.speed);
      if (!isFinite(v)) v = 2;
      const t = this.battle.map.terrainAt(this.x, this.y);
      // 진형 배율은 가장 느린 함선이 따라붙을 수 있는 한도(shipCatchUp) 안으로 제한(종대가 함선보다 빨라지지 않게)
      let mul = Math.min(this.form().speed, R.shipCatchUp * 0.95) * (SF.TERRAIN_INFO[t].move || 1);
      if (this.reformTimer > 0) mul *= 0.6;
      if (this.routing) mul *= 1.1;
      else if (this.morale < R.moraleWaver) mul *= 0.9;
      return v * mul * R.moveMul;
    }
    turnRate() {
      let sum = 0;
      let n = 0;
      for (const s of this.ships)
        if (s.alive) {
          sum += s.def.turnMul;
          n++;
        }
      const mul = n ? sum / n : 1;
      const base = this.form().turn * mul * DEG * (this.reformTimer > 0 ? 0.7 : 1) * R.moveMul;
      // 진형 끝의 함선이 따라올 수 있는 속도로 제한: 넓은(큰) 함대일수록 천천히 돈다
      let vmin = Infinity;
      for (const s of this.ships) if (s.alive) vmin = Math.min(vmin, s.def.speed);
      if (!isFinite(vmin)) return base;
      const reach = Math.max(1, (this.radius || 1.7) - 0.7);
      const cap = (vmin * R.moveMul * R.shipCatchUp) / reach;
      return Math.min(base, cap);
    }
    commandDelay() {
      let d = R.baseCommandDelay;
      if (this.flagshipLost) d += R.flagshipLostDelay;
      if (this.morale < R.moraleWaver) d += 1.0;
      return d;
    }
    statusText() {
      if (this.removedReason === 'destroyed') return '전멸';
      if (this.removedReason === 'withdrawn') return '철수';
      if (this.removedReason === 'routed') return '이탈';
      if (this.routing) return '패주';
      if (this.reformTimer > 0) return '진형 재편';
      const t = this.battle.time;
      if (t - this.lastFire < 1.5 || t - this.lastHit < 1.5) return '교전 중';
      if (this.order && this.order.type === 'retreat') return '후퇴 중';
      if (this.order && this.order.type === 'attack') return '공격 이동';
      if (this.order && this.order.type === 'move') return '이동 중';
      return '대기';
    }

    // ── 진형 ──────────────────────────────────────────
    // 현재 진형과 생존 함선 수로 슬롯을 다시 배치한다.
    computeSlots() {
      this.slotsDirty = false;
      const ships = this.aliveShips();
      const n = ships.length;
      if (!n) return;
      const slots = SF.formationSlots(this.formation, n);
      // 기함은 중앙(무게중심에 가장 가까운 슬롯), 나머지는 무거운 함종부터 앞쪽 슬롯
      let cx = 0;
      let cy = 0;
      for (const s of slots) {
        cx += s.fx;
        cy += s.fy;
      }
      cx /= n;
      cy /= n;
      const flag = ships.find((s) => s.flagship);
      // 처음 배치(또는 아주 큰 함대)는 함종 순서대로, 이미 자리 잡은 함대는 이동 거리가 최소가 되게
      if (this._placed && n <= R.reformAssignMax) this.assignByDistance(ships, slots, cx, cy, flag);
      else this.assignByPriority(ships, slots, cx, cy, flag);
      let r = 0;
      for (const s of ships) r = Math.max(r, Math.hypot(s.fx, s.fy));
      this.radius = r + 0.7;
      // 정면 폭(측면 대열 배치용)
      let minY = Infinity;
      let maxY = -Infinity;
      for (const s of ships) {
        minY = Math.min(minY, s.fy);
        maxY = Math.max(maxY, s.fy);
      }
      this.width = maxY - minY + 1.2;
      // 진형 외곽을 타원(앞뒤 반경 halfDepth, 좌우 반경 halfWidth)으로 근사 — 함대끼리의 간격 판정용
      let minX = Infinity;
      let maxX = -Infinity;
      for (const s of ships) {
        minX = Math.min(minX, s.fx);
        maxX = Math.max(maxX, s.fx);
      }
      this.halfDepth = (maxX - minX) / 2 + 0.5;
      this.halfWidth = (maxY - minY) / 2 + 0.5;
    }

    // 함종 순서 배정: 기함은 중앙 약간 뒤, 나머지는 무거운 함종부터 앞쪽 슬롯
    assignByPriority(ships, slots, cx, cy, flag) {
      const rest = ships.filter((s) => s !== flag).sort((a, b) => b.def.priority - a.def.priority || a.index - b.index);
      let pool = slots.slice();
      if (flag) {
        let bi = 0;
        let bd = Infinity;
        pool.forEach((s, i) => {
          // 중앙이면서 약간 뒤쪽 선호
          const d = (s.fx - cx + 0.3) ** 2 + (s.fy - cy) ** 2;
          if (d < bd) {
            bd = d;
            bi = i;
          }
        });
        flag.fx = pool[bi].fx;
        flag.fy = pool[bi].fy;
        pool.splice(bi, 1);
      }
      // 앞쪽(fx 큰) → 중앙(|fy| 작은) 순
      pool.sort((a, b) => b.fx - a.fx || Math.abs(a.fy) - Math.abs(b.fy));
      rest.forEach((s, i) => {
        s.fx = pool[i].fx;
        s.fy = pool[i].fy;
      });
    }

    // 재편·손실 때 함선을 새 자리에 배정: 지금 위치에서 가까운 자리로(경로가 엇갈리지 않게),
    // 무거운 함종은 앞줄, 기함은 중앙을 선호. 비용 = 거리 + 함종 앞줄 선호 + 기함 중앙 선호
    assignByDistance(ships, slots, cx, cy, flag) {
      const n = ships.length;
      const c = this.hc;
      const sn = this.hs;
      let minFx = Infinity;
      let maxFx = -Infinity;
      for (const sl of slots) {
        minFx = Math.min(minFx, sl.fx);
        maxFx = Math.max(maxFx, sl.fx);
      }
      const span = maxFx - minFx;
      const classW = this.form().radial ? 0 : R.reformClassWeight;
      // 슬롯의 월드 위치·앞줄 정도는 한 번만 계산
      const wx = new Float64Array(n);
      const wy = new Float64Array(n);
      const front = new Float64Array(n);
      for (let j = 0; j < n; j++) {
        const sl = slots[j];
        wx[j] = this.x + c * sl.fx - sn * sl.fy;
        wy[j] = this.y + sn * sl.fx + c * sl.fy;
        front[j] = span > 1e-6 ? (sl.fx - minFx) / span : 0.5;
      }
      const cost = new Float64Array(n * n);
      for (let i = 0; i < n; i++) {
        const s = ships[i];
        const pr = (s.def.priority - 1) / 2; // 전함 1, 순양함 0.5, 구축함 0
        const isFlag = s === flag;
        const base = i * n;
        for (let j = 0; j < n; j++) {
          const dx = wx[j] - s.x;
          const dy = wy[j] - s.y;
          const df = pr - front[j];
          // 거리(제곱이 아닌 직선 거리)의 합이 최소인 배정은 경로가 서로 엇갈리지 않는다
          let v = Math.sqrt(dx * dx + dy * dy) + classW * df * df;
          if (isFlag) v += R.reformFlagWeight * ((slots[j].fx - cx + 0.3) ** 2 + (slots[j].fy - cy) ** 2);
          cost[base + j] = v;
        }
      }
      const ans = hungarian(cost, n);
      for (let i = 0; i < n; i++) {
        ships[i].fx = slots[ans[i]].fx;
        ships[i].fy = slots[ans[i]].fy;
      }
    }

    slotWorld(s, heading) {
      const h = heading === undefined ? this.heading : heading;
      const c = Math.cos(h);
      const sn = Math.sin(h);
      // 앞 벡터 (c, sn), 오른쪽 벡터 (-sn, c)
      return { x: this.x + c * s.fx - sn * s.fy, y: this.y + sn * s.fx + c * s.fy };
    }

    // (tx, ty)까지 직선으로 갈 때, 뱃머리를 돌리지 않고(도착 방향 fh가 있으면 그쪽으로 돌면서) 옆·뒤로 가는 편이
    // 먼저 진행 방향으로 돌아서 가는 것보다 빠른가. fh가 null이면 지금 방향 유지 vs 진행 방향으로 돌아 도착.
    keepFacingBetter(tx, ty, fh) {
      const d = dist(this.x, this.y, tx, ty);
      if (d <= 0.3) return false;
      const travel = angleTo(this.x, this.y, tx, ty);
      const v = Math.max(0.05, this.speed());
      const tr = Math.max(0.01, this.turnRate());
      const face = fh !== null && fh !== undefined ? fh : this.heading;
      const rel = Math.abs(angleDiff(travel, this.heading));
      const tKeep = Math.max(d / (v * dirFactor(rel, R.moveSideMul, R.moveBackMul)), Math.abs(angleDiff(face, this.heading)) / tr);
      const tTurn = rel / tr + d / v + (fh !== null && fh !== undefined ? Math.abs(angleDiff(fh, travel)) / tr : 0);
      return tKeep <= tTurn;
    }

    setFormation(id) {
      if (!SF.FORMATIONS[id] || id === this.formation) return;
      this.formation = id;
      this.reformTimer = 1;
      this.reformT = 0;
      this.reformProgress = 0;
      // 새 자리 계산은 다음 갱신 때(한 스텝에 여러 함대가 동시에 바꾸면 몇 스텝에 나눠 계산)
      this.slotsDirty = true;
      this.nextReslot = 0;
      this.battle.emit('formation', this);
    }

    // ── 명령 ──────────────────────────────────────────
    // 명령은 지휘 지연 후 적용된다. 같은 종류의 대기 명령은 새 명령으로 대체.
    queueOrder(order) {
      if (this.removed || this.routing) return false;
      const kind = order.type === 'formation' ? 'formation' : order.type === 'stance' ? 'stance' : 'move';
      this.pending = this.pending.filter((p) => p.kind !== kind);
      this.pending.push({ kind, order, timer: this.commandDelay() });
      return true;
    }

    applyOrder(o) {
      const b = this.battle;
      switch (o.type) {
        case 'move': {
          const path = b.map.findPath(this.x, this.y, o.x, o.y);
          const ord = { type: 'move', path, finalHeading: o.finalHeading ?? null, x: o.x, y: o.y, keepFacing: false, face: this.heading };
          // 짧은 직선 이동은 방향을 유지한 채(옆걸음·후진) 가는 편이 빠르면 그렇게 한다
          if (path.length === 1 && this.keepFacingBetter(path[0].x, path[0].y, ord.finalHeading)) {
            ord.keepFacing = true;
            ord.face = ord.finalHeading !== null ? ord.finalHeading : this.heading;
          }
          this.order = ord;
          break;
        }
        case 'attack': {
          const t = b.fleetById(o.targetId);
          if (!t || t.removed) return;
          this.order = { type: 'attack', targetId: o.targetId, path: null, repath: 0, lastKnown: { x: t.x, y: t.y } };
          break;
        }
        case 'retreat': {
          const p = this.retreatPoint();
          this.order = { type: 'retreat', path: b.map.findPath(this.x, this.y, p.x, p.y), repath: 3 };
          break;
        }
        case 'stop':
          this.order = null;
          this.desiredHeading = this.heading;
          break;
        case 'formation':
          this.setFormation(o.formation);
          break;
        case 'stance':
          this.stance = o.stance;
          break;
        case 'face':
          this.order = null;
          this.desiredHeading = o.heading;
          break;
      }
    }

    retreatPoint() {
      const m = this.battle.map;
      switch (this.retreatEdge) {
        case 'left':
          return { x: 0.6, y: this.y };
        case 'right':
          return { x: m.w - 0.6, y: this.y };
        case 'top':
          return { x: this.x, y: 0.6 };
        default:
          return { x: this.x, y: m.h - 0.6 };
      }
    }
    atRetreatEdge() {
      const m = this.battle.map;
      switch (this.retreatEdge) {
        case 'left':
          return this.x < 1.5;
        case 'right':
          return this.x > m.w - 1.5;
        case 'top':
          return this.y < 1.5;
        default:
          return this.y > m.h - 1.5;
      }
    }

    // ── 사기 ──────────────────────────────────────────
    onHit(dmg, mul, attacker) {
      const b = this.battle;
      this.lastHit = b.time;
      if (attacker) this.lastAttackerId = attacker.id;
      this.recentDmg = (this.recentDmg || 0) + dmg; // 최근 피해(약 4초 반감)
      if (mul > 1.01) this.lastFlankHit = b.time;
      this.morale -= (dmg / this.maxHpTotal) * 60 * mul;
    }
    onShipLost(ship, mul) {
      const per = 40 / Math.max(1, this.tokenCount);
      this.morale -= per * mul;
      if (ship.flagship) {
        this.flagshipLost = true;
        this.morale -= 20;
        this.battle.emit('flagship', this);
      }
      // 손실이 한꺼번에 여러 척 나도 자리 재배정은 잠시 모았다가 한 번에(성능)
      this.slotsDirty = true;
    }

    // ── 매 틱 갱신 ────────────────────────────────────
    update(dt) {
      if (this.removed) return;
      const b = this.battle;
      if (this.slotsDirty && b.time >= (this.nextReslot || 0)) {
        // 계산량(함선 수³)을 전투 전체의 스텝당 예산 안에서만. 한 스텝에 최소 한 함대는 계산
        let n = 0;
        for (const s of this.ships) if (s.alive) n++;
        const cost = n <= R.reformAssignMax ? n * n * n : n;
        if (b.slotBudget >= R.slotBudget || cost <= b.slotBudget) {
          b.slotBudget -= cost;
          this.computeSlots();
          this.nextReslot = b.time + R.reslotDelay;
        }
      }

      // 지휘 지연 처리
      if (this.pending.length) {
        for (const p of this.pending) p.timer -= dt;
        const ready = this.pending.filter((p) => p.timer <= 0);
        this.pending = this.pending.filter((p) => p.timer > 0);
        for (const p of ready) this.applyOrder(p.order);
      }


      if (this.recentDmg) this.recentDmg *= Math.exp(-dt / 4);

      // 사기 회복
      if (!this.routing && b.time - this.lastHit > R.moraleRecoverAfter) {
        const cap = this.moraleCap();
        if (this.morale < cap) this.morale = Math.min(cap, this.morale + R.moraleRecover * dt);
      }
      this.morale = clamp(this.morale, -10, 100);

      let target = null; // 이동 목표점
      let wantFace = null; // 정지 상태에서 바라볼 방향

      if (this.routing) {
        if (!this.order || this.order.type !== 'retreat') {
          const p = this.retreatPoint();
          this.order = { type: 'retreat', path: b.map.findPath(this.x, this.y, p.x, p.y), repath: 3 };
        }
      }

      const o = this.order;
      if (o) {
        if (o.type === 'move' || o.type === 'retreat') {
          if (o.type === 'retreat') {
            o.repath -= dt;
            if (o.repath <= 0 || !o.path || !o.path.length) {
              const p = this.retreatPoint();
              o.path = b.map.findPath(this.x, this.y, p.x, p.y);
              o.repath = 3;
            }
          }
          while (o.path && o.path.length && dist(this.x, this.y, o.path[0].x, o.path[0].y) < 0.25) o.path.shift();
          // 마지막 지점 근처에서 다른 함대에 밀려 더 다가가지 못하면 도착으로 본다
          if (o.type === 'move' && o.path && o.path.length === 1) {
            const d = dist(this.x, this.y, o.path[0].x, o.path[0].y);
            if (o.bestD === undefined || d < o.bestD - 0.05) {
              o.bestD = d;
              o.stuck = 0;
            } else o.stuck = (o.stuck || 0) + dt;
            if (d < 0.4 || (o.stuck > 1.5 && d < Math.max(3, this.radius))) o.path.length = 0;
          }
          if (o.path && o.path.length) target = o.path[0];
          else if (o.type === 'move') {
            if (o.finalHeading !== null && o.finalHeading !== undefined) {
              wantFace = o.finalHeading;
              if (Math.abs(angleDiff(o.finalHeading, this.heading)) < 2 * DEG) this.order = null;
            } else this.order = null;
          }
        } else if (o.type === 'attack') {
          const t = b.fleetById(o.targetId);
          if (!t || t.removed) {
            this.order = null;
          } else {
            const seen = t.visible[this.side];
            if (seen) o.lastKnown = { x: t.x, y: t.y };
            const tx = o.lastKnown.x;
            const ty = o.lastKnown.y;
            const d = dist(this.x, this.y, tx, ty);
            // 앞줄만이 아니라 대부분의 함선이 사거리에 들어올 때까지 다가간다(0.5초마다 판정)
            o.covT = (o.covT || 0) - dt;
            if (seen && o.covT <= 0) {
              o.cov = this.coverageOf(t);
              o.covT = 0.5;
            }
            const need = o.holding ? R.engageCoverageResume : R.engageCoverage;
            const tooClose = seen && dist(this.x, this.y, t.x, t.y) <= this.gapTo(t) + 0.6;
            const inPosition = seen && ((o.cov || 0) >= need || tooClose) && b.map.losClear(this.x, this.y, tx, ty);
            o.holding = inPosition;
            if (inPosition) {
              wantFace = angleTo(this.x, this.y, tx, ty);
              o.path = null;
            } else if (!seen && d < 2) {
              this.order = null; // 마지막 확인 위치에 도착했지만 적이 없다
            } else {
              o.repath -= dt;
              if (o.repath <= 0 || !o.path || !o.path.length) {
                o.path = b.map.findPath(this.x, this.y, tx, ty);
                o.repath = 1.0;
              }
              while (o.path.length && dist(this.x, this.y, o.path[0].x, o.path[0].y) < 0.25) o.path.shift();
              if (o.path.length) target = o.path[0];
            }
          }
        }
      }

      // 명령 없는 함대의 자동 대응(사각의 적을 향해 선회, 반응 지연 있음)
      if (!this.order && !this.routing && this.stance === 'auto' && !this.form().radial) {
        const e = b.nearestVisibleEnemy(this, this.maxRange() + 3);
        if (e) {
          const a = angleTo(this.x, this.y, e.x, e.y);
          const rel = Math.abs(angleDiff(a, this.heading)) / DEG;
          if (rel > this.form().frontArc * 0.8) {
            this.reactTimer += dt;
            if (this.reactTimer >= R.reactionDelay) wantFace = a;
          } else {
            this.reactTimer = 0;
          }
        } else this.reactTimer = 0;
      }

      // 이동
      this.moving = false;
      if (target) {
        const dir = angleTo(this.x, this.y, target.x, target.y);
        const diff = Math.abs(angleDiff(dir, this.heading));
        let factor;
        if (o && o.keepFacing) {
          // 방향 유지 이동: 지정한 방향을 바라본 채 옆걸음·후진(느림)
          this.desiredHeading = o.face;
          factor = dirFactor(diff, R.moveSideMul, R.moveBackMul);
        } else {
          this.desiredHeading = dir;
          const align = diff < Math.PI / 2 ? Math.cos(diff) : 0;
          factor = Math.max(0.12, align);
        }
        const d = dist(this.x, this.y, target.x, target.y);
        const step = Math.min(d, this.speed() * factor * dt);
        const blocked = this.blockByEnemies(this.x + Math.cos(dir) * step, this.y + Math.sin(dir) * step);
        const nx = blocked.x;
        const ny = blocked.y;
        if (b.map.walkableAt(nx, ny) || !b.map.walkableAt(this.x, this.y)) {
          this.x = nx;
          this.y = ny;
        }
        this.moving = o && o.keepFacing ? step > 1e-4 : factor > 0.5;
      } else if (wantFace !== null) {
        this.desiredHeading = wantFace;
      }

      // 선회
      const dh = angleDiff(this.desiredHeading, this.heading);
      const maxTurn = this.turnRate() * dt;
      this.heading = wrapAngle(this.heading + clamp(dh, -maxTurn, maxTurn));
      this.hc = Math.cos(this.heading);
      this.hs = Math.sin(this.heading);

      // 함선이 자기 속도 한도 안에서 진형 자리를 따라간다. 뱃머리는 늘 진형 방향(방원진은 바깥 방향)을
      // 유지하고, 앞으로는 빠르게·옆·뒤로는 느리게 움직인다(진형 전환·선회 때 함선이 제각각 돌지 않도록).
      const radial = !!this.form().radial;
      const shipTurn = R.shipTurn * DEG * R.moveMul * dt;
      // 함대 안의 함선은 가장 느린 함선의 속도에 맞춰 움직인다(진형 유지)
      let vminShip = Infinity;
      for (const s of this.ships) if (s.alive) vminShip = Math.min(vminShip, s.def.speed);
      const vmax = vminShip * R.moveMul * R.shipCatchUp * (SF.TERRAIN_INFO[b.map.terrainAt(this.x, this.y)].move || 1);
      let inPlace = 0;
      let alive = 0;
      for (const s of this.ships) {
        if (!s.alive) continue;
        alive++;
        if (s.flash > 0) s.flash -= dt;
        const dx = this.x + this.hc * s.fx - this.hs * s.fy - s.x;
        const dy = this.y + this.hs * s.fx + this.hc * s.fy - s.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d <= R.slotTolerance) inPlace++;
        const face = radial && (s.fx !== 0 || s.fy !== 0) ? wrapAngle(this.heading + Math.atan2(s.fy, s.fx)) : this.heading;
        if (s.h !== face) {
          const dh = angleDiff(face, s.h);
          s.h = Math.abs(dh) <= shipTurn ? face : wrapAngle(s.h + (dh > 0 ? shipTurn : -shipTurn));
        }
        if (d > 1e-4) {
          const factor = d > 0.05 ? dirFactor(Math.abs(angleDiff(Math.atan2(dy, dx), s.h)), R.slotSideMul, R.slotBackMul) : 1;
          const step = Math.min(d, vmax * factor * dt);
          s.x += (dx / d) * step;
          s.y += (dy / d) * step;
        }
      }
      this.reformProgress = alive ? inPlace / alive : 1;
      if (this.reformTimer > 0) {
        this.reformT += dt;
        if ((this.reformT >= R.reformMinTime && this.reformProgress >= R.reformDoneFrac && !this.slotsDirty) || this.reformT >= R.reformMaxTime) {
          this.reformTimer = 0;
          this.reformProgress = 1;
        }
      }
    }
  }

  // 진형별 슬롯 좌표(함대 기준). +fx 앞, +fy 오른쪽. 간격 단위는 칸.
  SF.formationSlots = function (formation, n) {
    const sp = 0.9;
    const out = [];
    if (n <= 0) return out;
    if (formation === 'line') {
      // 24척까지는 1~2열, 그보다 큰 함대는 정면 16척 안팎의 여러 열로 두껍게
      const want = n <= 6 ? 1 : n <= 24 ? 2 : Math.ceil(n / 16);
      const cols = Math.ceil(n / want);
      const rows = Math.ceil(n / cols);
      for (let i = 0; i < n; i++) {
        const r = Math.floor(i / cols);
        const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
        const c = i - r * cols;
        const fx = ((rows - 1) / 2 - r) * sp;
        const fy = (c - (inRow - 1) / 2) * sp;
        out.push({ fx, fy });
      }
    } else if (formation === 'column') {
      const cols = n <= 4 ? 1 : n <= 32 ? 2 : Math.ceil(Math.sqrt(n / 4));
      const rows = Math.ceil(n / cols);
      for (let i = 0; i < n; i++) {
        const r = Math.floor(i / cols);
        const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
        const c = i - r * cols;
        out.push({ fx: ((rows - 1) / 2 - r) * sp, fy: (c - (inRow - 1) / 2) * sp });
      }
    } else if (formation === 'wedge') {
      // 앞에서부터 1, 2, 3, ... 줄씩 채우는 삼각형
      let r = 0;
      let placed = 0;
      const rowsArr = [];
      while (placed < n) {
        const k = Math.min(r + 1, n - placed);
        rowsArr.push(k);
        placed += k;
        r++;
      }
      const depth = rowsArr.length;
      rowsArr.forEach((k, ri) => {
        for (let j = 0; j < k; j++) {
          out.push({ fx: ((depth - 1) / 2 - ri) * sp * 0.85, fy: (j - (k - 1) / 2) * sp });
        }
      });
    } else {
      // circle: 중앙 1척 + 고리
      if (n === 1) return [{ fx: 0, fy: 0 }];
      out.push({ fx: 0, fy: 0 });
      const ring = n - 1;
      const inner = ring > 10 ? Math.floor(ring / 3) : 0;
      const outer = ring - inner;
      const rOut = Math.max(0.9, (outer * sp) / (Math.PI * 2));
      for (let i = 0; i < outer; i++) {
        const a = (i / outer) * Math.PI * 2;
        out.push({ fx: Math.cos(a) * rOut, fy: Math.sin(a) * rOut });
      }
      const rIn = rOut * 0.5;
      for (let i = 0; i < inner; i++) {
        const a = (i / inner) * Math.PI * 2 + 0.4;
        out.push({ fx: Math.cos(a) * rIn, fy: Math.sin(a) * rIn });
      }
    }
    return out;
  };

  SF.Ship = Ship;
  SF.Fleet = Fleet;
})();
