// 앱 진입점: 게임 루프, 선택 상태, 플레이어 명령.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const { dist, angleTo } = SF.util;
  const DT = 1 / 30; // 시뮬레이션 고정 시간 간격
  const SPEEDS = [1, 2, 4];

  class App {
    constructor() {
      this.canvas = document.getElementById('game');
      this.minimap = document.getElementById('minimap');
      this.renderer = new SF.Renderer(this.canvas, this.minimap);
      this.selection = new Set();
      this.inspectId = null;
      this.hoverId = null;
      this.paused = true;
      this.speed = 1;
      this.markPer = 10; // 막대(함선 표시) 1개 = 몇 척. 대규모 시나리오에만 해당
      this.battle = null;
      this.scenarioId = null;
      this.pings = [];
      this.acc = 0;
      this.last = performance.now();
      this.perf = { show: false, intervals: new Float64Array(120), idx: 0, count: 0, sim: 0, simStep: 0, steps: 0, render: 0, ui: 0, behindAt: -1e9, timer: 0 };
      this.input = new SF.Input(this);
      this.ui = new SF.UI(this);
      window.addEventListener('resize', () => this.renderer.resize());
      // 터치 전용 기기에서는 PC 플레이 안내
      try {
        if (window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(pointer: fine)').matches) {
          document.getElementById('touch-note').classList.remove('hidden');
        }
      } catch (e) {
        /* matchMedia 미지원 */
      }
      requestAnimationFrame((t) => this.frame(t));

      // 테스트·공유용: ?scenario=pitched&run=1&speed=2, ?stress=2000&fleet=50
      const q = new URLSearchParams(location.search);
      if (q.get('stress')) this.start(`stress-${Number(q.get('stress')) || 1000}-${Number(q.get('fleet')) || 20}`);
      else if (q.get('scenario')) {
        this.start(q.get('scenario'));
        if (q.get('speed')) this.speed = Number(q.get('speed')) || 1;
        if (q.get('run') === '1') this.paused = false;
      }
    }

    overlayOpen() {
      return this.ui.overlayOpen();
    }

    start(id) {
      let sc;
      if (String(id).startsWith('stress-')) {
        const [, total, size] = String(id).split('-');
        sc = SF.makeStressScenario(Number(total) || 1000, Number(size) || 20);
      }
      else sc = SF.SCENARIOS.find((s) => s.id === id) || SF.SCENARIOS[0];
      this.scenarioId = sc.id;
      this.battle = new SF.Battle(sc, { aiPlayer: !!sc.spectate });
      this.selection.clear();
      this.inspectId = null;
      this.hoverId = null;
      this.paused = true;
      this.acc = 0;
      this.pings = [];
      this.battle.on((type, payload) => {
        if (type === 'log') this.ui.addLog(payload);
        else if (type === 'end') setTimeout(() => this.battle && this.battle.over && this.ui.showResult(payload), 1500);
        else if ((type === 'destroyed' || type === 'withdrawn') && payload.side === 0) this.selection.delete(payload.id);
      });
      this.ui.onBattleStart();
      this.renderer.resize(); // HUD가 보이게 된 뒤 미니맵 크기를 다시 잰다
      this.renderer.setBattle(this.battle);
      if (sc.spectate) {
        this.paused = false;
        this.perf.show = true;
        this.battle.log(`${sc.name} — 관전 모드. 양쪽 모두 AI가 지휘합니다`, 'info');
      } else {
        this.battle.log(`${sc.name} — 전투 준비. 배치를 확인하고 Space로 시작하세요`, 'info');
      }
      this.perf.count = 0;
      this.perf.timer = 0;
    }

    // 함선 표시 밀도: 막대 1개 = 20 → 10 → 5척 순환
    cycleDensity() {
      const opts = [20, 10, 5];
      const i = opts.indexOf(this.markPer);
      this.markPer = opts[(i + 1) % opts.length];
      this.ui.refresh();
    }

    togglePerf() {
      this.perf.show = !this.perf.show;
      this.perf.timer = 0;
      this.ui.updatePerf(this.perf);
    }

    selectedFleets() {
      if (!this.battle) return [];
      const out = [];
      for (const id of this.selection) {
        const f = this.battle.fleetById(id);
        if (f && !f.removed) out.push(f);
      }
      return out;
    }
    commandable() {
      return this.selectedFleets().filter((f) => !f.routing);
    }

    // 여러 함대를 목적지에 횡렬로 펼친다. facing이 null이면 진행 방향에 수직.
    arrangeTargets(x, y, facing) {
      const sel = this.commandable();
      if (!sel.length) return [];
      const map = this.battle.map;
      if (sel.length === 1) {
        const p = map.nearestWalkable(x, y);
        return [{ fleet: sel[0], x: p.x, y: p.y, heading: facing }];
      }
      const c = SF.centroid(sel);
      let th = facing;
      let keep = false;
      if (th === null) {
        // 드래그 없이 짧게 옮길 때(옆걸음·후진이 더 빠를 때)는 지금 방향을 유지한 채 그대로 평행 이동
        keep = sel.every((f) => f.keepFacingBetter(f.x + x - c.x, f.y + y - c.y, null));
        if (keep || dist(c.x, c.y, x, y) < 0.5) {
          let sx = 0;
          let sy = 0;
          for (const f of sel) {
            sx += Math.cos(f.heading);
            sy += Math.sin(f.heading);
          }
          th = Math.atan2(sy, sx);
        } else th = angleTo(c.x, c.y, x, y);
      }
      const rx = -Math.sin(th);
      const ry = Math.cos(th);
      sel.sort((a, b) => a.x * rx + a.y * ry - (b.x * rx + b.y * ry));
      const gap = 1.5;
      const widths = sel.map((f) => f.width || 3);
      const total = widths.reduce((s, w) => s + w, 0) + gap * (sel.length - 1);
      let cur = -total / 2;
      return sel.map((f, i) => {
        const off = cur + widths[i] / 2;
        cur += widths[i] + gap;
        const p = map.nearestWalkable(x + rx * off, y + ry * off);
        return { fleet: f, x: p.x, y: p.y, heading: keep ? null : th };
      });
    }

    issueMove(targets) {
      if (!targets.length) return;
      for (const t of targets) this.battle.order(t.fleet, { type: 'move', x: t.x, y: t.y, finalHeading: t.heading });
      for (const t of targets) this.pings.push({ x: t.x, y: t.y, life: 0.5, enemy: false });
    }
    issueAttack(enemy) {
      const sel = this.commandable();
      if (!sel.length) return;
      for (const f of sel) this.battle.order(f, { type: 'attack', targetId: enemy.id });
      this.pings.push({ x: enemy.x, y: enemy.y, life: 0.6, enemy: true });
      this.inspectId = null;
    }
    cmdFormation(id) {
      for (const f of this.commandable()) this.battle.order(f, { type: 'formation', formation: id });
      this.ui.refresh();
    }
    cmdStop() {
      for (const f of this.commandable()) this.battle.order(f, { type: 'stop' });
    }
    cmdRetreat() {
      for (const f of this.commandable()) this.battle.order(f, { type: 'retreat' });
    }
    cmdToggleStance() {
      const sel = this.commandable();
      if (!sel.length) return;
      const toHold = !sel.every((f) => f.stance === 'hold');
      for (const f of sel) f.stance = toHold ? 'hold' : 'auto';
      this.ui.refresh();
    }
    focusSelection() {
      const sel = this.selectedFleets();
      if (!sel.length) return;
      const c = SF.centroid(sel);
      this.renderer.centerOn(c.x, c.y);
    }
    selectAll() {
      this.selection.clear();
      for (const f of this.battle.fleets) if (f.side === 0 && !f.removed) this.selection.add(f.id);
      this.inspectId = null;
      this.ui.refresh();
    }
    cycleFleet(dir) {
      const list = this.battle.fleets.filter((f) => f.side === 0 && !f.removed);
      if (!list.length) return;
      const cur = this.selection.size === 1 ? [...this.selection][0] : null;
      let i = list.findIndex((f) => f.id === cur);
      i = i < 0 ? 0 : (i + dir + list.length) % list.length;
      this.selection.clear();
      this.selection.add(list[i].id);
      this.renderer.centerOn(list[i].x, list[i].y);
      this.ui.refresh();
    }
    clickCard(f, shift) {
      if (f.removed) return;
      if (shift) {
        if (this.selection.has(f.id)) this.selection.delete(f.id);
        else this.selection.add(f.id);
      } else {
        this.selection.clear();
        this.selection.add(f.id);
      }
      this.inspectId = null;
      this.ui.refresh();
    }

    togglePause() {
      if (!this.battle || this.battle.over) return;
      this.paused = !this.paused;
      this.ui.refresh();
    }
    setSpeed(v) {
      this.speed = v;
      if (this.battle && !this.battle.over) this.paused = false;
      this.ui.refresh();
    }
    stepSpeed(d) {
      let i = SPEEDS.indexOf(this.speed);
      i = Math.max(0, Math.min(SPEEDS.length - 1, i + d));
      this.speed = SPEEDS[i];
      this.ui.refresh();
    }

    frame(now) {
      const p = this.perf;
      const interval = now - this.last;
      const real = Math.min(0.1, interval / 1000);
      this.last = now;
      p.intervals[p.idx] = interval;
      p.idx = (p.idx + 1) % 120;
      p.count = Math.min(120, p.count + 1);
      this.input.update(real);
      const b = this.battle;
      const t0 = performance.now();
      let n = 0;
      if (b && !this.paused && !b.over && !this.overlayOpen()) {
        this.acc += real * this.speed;
        while (this.acc >= DT && n < 16) {
          b.step(DT);
          this.acc -= DT;
          n++;
        }
        if (n >= 16) {
          this.acc = 0;
          p.behindAt = now;
        }
      }
      const t1 = performance.now();
      for (const pg of this.pings) pg.life -= real;
      this.pings = this.pings.filter((pg) => pg.life > 0);
      this.renderer.draw(this);
      const t2 = performance.now();
      if (b) this.ui.tick(real);
      const t3 = performance.now();
      // 지수 이동 평균
      const k = 0.1;
      p.sim += (t1 - t0 - p.sim) * k;
      p.render += (t2 - t1 - p.render) * k;
      p.ui += (t3 - t2 - p.ui) * k;
      p.steps += (n - p.steps) * k;
      if (n > 0) p.simStep += ((t1 - t0) / n - p.simStep) * k;
      p.timer -= real;
      if (p.timer <= 0) {
        p.timer = 0.25;
        this.ui.updatePerf(p);
      }
      requestAnimationFrame((t) => this.frame(t));
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    window.app = new App();
  });
})();
