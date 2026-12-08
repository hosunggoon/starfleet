// 격자 지형, 경로 탐색(A*), 사선 판정.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const T = SF.TERRAIN;
  const { clamp, makeRng } = SF.util;

  class GameMap {
    constructor(w, h) {
      this.w = w;
      this.h = h;
      this.cells = new Uint8Array(w * h);
      this.nav = new Uint8Array(w * h); // 1 = 함대 중심이 들어갈 수 없음(행성 + 여유)
      this.planets = []; // 렌더링용 원형 정보
    }

    static fromScenario(sc) {
      const m = new GameMap(sc.mapW, sc.mapH);
      const rng = makeRng(sc.seed || 1);
      for (const f of sc.terrain || []) {
        if (f.type === 'planet') {
          m.planets.push({ x: f.x, y: f.y, r: f.r, hue: rng.range(0, 360) });
          m.fillCircle(f.x, f.y, f.r, T.PLANET, rng, 0);
        } else {
          const t = f.type === 'asteroid' ? T.ASTEROID : T.NEBULA;
          m.fillCircle(f.x, f.y, f.r, t, rng, f.type === 'asteroid' ? 0.35 : 0.2);
        }
      }
      m.buildNav(1.6);
      return m;
    }

    idx(cx, cy) {
      return cy * this.w + cx;
    }
    inBounds(cx, cy) {
      return cx >= 0 && cy >= 0 && cx < this.w && cy < this.h;
    }
    get(cx, cy) {
      if (!this.inBounds(cx, cy)) return T.EMPTY;
      return this.cells[cy * this.w + cx];
    }
    terrainAt(x, y) {
      return this.get(Math.floor(x), Math.floor(y));
    }

    // 가장자리를 들쭉날쭉하게 채운다(jitter: 0이면 매끈한 원)
    fillCircle(x, y, r, type, rng, jitter) {
      const x0 = Math.max(0, Math.floor(x - r - 2));
      const x1 = Math.min(this.w - 1, Math.ceil(x + r + 2));
      const y0 = Math.max(0, Math.floor(y - r - 2));
      const y1 = Math.min(this.h - 1, Math.ceil(y + r + 2));
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const dx = cx + 0.5 - x;
          const dy = cy + 0.5 - y;
          const d = Math.sqrt(dx * dx + dy * dy);
          // 각도 방향으로 낮은 주파수 흔들림 + 칸별 잡음
          const a = Math.atan2(dy, dx);
          const wobble = jitter ? Math.sin(a * 3 + x) * r * jitter * 0.5 + Math.sin(a * 5 + y) * r * jitter * 0.3 : 0;
          const edge = r + wobble + (jitter ? (rng() - 0.5) * 1.2 : 0);
          if (d <= edge) {
            const i = cy * this.w + cx;
            // 행성이 다른 지형보다 우선
            if (this.cells[i] !== T.PLANET) this.cells[i] = type;
          }
        }
      }
    }

    // 행성 칸 주변을 margin만큼 부풀려 함대 중심 통행 불가 영역을 만든다
    buildNav(margin) {
      const { w, h } = this;
      this.nav.fill(0);
      const m = Math.ceil(margin);
      for (let cy = 0; cy < h; cy++) {
        for (let cx = 0; cx < w; cx++) {
          if (this.cells[cy * w + cx] !== T.PLANET) continue;
          for (let dy = -m; dy <= m; dy++) {
            for (let dx = -m; dx <= m; dx++) {
              if (dx * dx + dy * dy > margin * margin + 0.5) continue;
              const nx = cx + dx;
              const ny = cy + dy;
              if (this.inBounds(nx, ny)) this.nav[ny * w + nx] = 1;
            }
          }
        }
      }
    }

    walkable(cx, cy) {
      return this.inBounds(cx, cy) && this.nav[cy * this.w + cx] === 0;
    }
    walkableAt(x, y) {
      return this.walkable(Math.floor(x), Math.floor(y));
    }

    // 두 점 사이 사선에 행성이 있는가
    losClear(x0, y0, x1, y1) {
      if (this.planets.length === 0) return true;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const d = Math.sqrt(dx * dx + dy * dy);
      const steps = Math.ceil(d / 0.5);
      for (let i = 1; i < steps; i++) {
        const t = i / steps;
        if (this.get(Math.floor(x0 + dx * t), Math.floor(y0 + dy * t)) === T.PLANET) return false;
      }
      return true;
    }

    // 함대 이동용 직선 통행 판정(부풀린 nav 기준)
    navLineClear(x0, y0, x1, y1) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const d = Math.sqrt(dx * dx + dy * dy);
      const steps = Math.ceil(d / 0.4);
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        if (!this.walkableAt(x0 + dx * t, y0 + dy * t)) return false;
      }
      return true;
    }

    // 막힌 지점이면 가장 가까운 통행 가능 칸 중심을 돌려준다
    nearestWalkable(x, y) {
      x = clamp(x, 0.5, this.w - 0.5);
      y = clamp(y, 0.5, this.h - 0.5);
      if (this.walkableAt(x, y)) return { x, y };
      const cx = Math.floor(x);
      const cy = Math.floor(y);
      for (let r = 1; r < 20; r++) {
        let best = null;
        let bestD = Infinity;
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
            if (!this.walkable(cx + dx, cy + dy)) continue;
            const d = dx * dx + dy * dy;
            if (d < bestD) {
              bestD = d;
              best = { x: cx + dx + 0.5, y: cy + dy + 0.5 };
            }
          }
        }
        if (best) return best;
      }
      return { x, y };
    }

    // A* (8방향). 직선으로 갈 수 있으면 바로 목적지만 돌려준다.
    findPath(sx, sy, tx, ty) {
      const goal = this.nearestWalkable(tx, ty);
      if (this.navLineClear(sx, sy, goal.x, goal.y)) return [goal];
      const { w, h } = this;
      const start = this.nearestWalkable(sx, sy);
      const scx = Math.floor(start.x);
      const scy = Math.floor(start.y);
      const gcx = Math.floor(goal.x);
      const gcy = Math.floor(goal.y);
      const N = w * h;
      const g = new Float32Array(N).fill(Infinity);
      const came = new Int32Array(N).fill(-1);
      const closed = new Uint8Array(N);
      const heap = new MinHeap();
      const si = scy * w + scx;
      const gi = gcy * w + gcx;
      g[si] = 0;
      heap.push(si, octile(scx, scy, gcx, gcy));
      const DIRS = [
        [1, 0, 1],
        [-1, 0, 1],
        [0, 1, 1],
        [0, -1, 1],
        [1, 1, Math.SQRT2],
        [1, -1, Math.SQRT2],
        [-1, 1, Math.SQRT2],
        [-1, -1, Math.SQRT2],
      ];
      let found = false;
      let iter = 0;
      while (heap.size > 0 && iter++ < N * 2) {
        const cur = heap.pop();
        if (cur === gi) {
          found = true;
          break;
        }
        if (closed[cur]) continue;
        closed[cur] = 1;
        const cx = cur % w;
        const cy = (cur - cx) / w;
        for (const [dx, dy, cost] of DIRS) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (!this.walkable(nx, ny)) continue;
          // 대각선 이동 시 모서리 끼임 방지
          if (dx !== 0 && dy !== 0 && (!this.walkable(cx + dx, cy) || !this.walkable(cx, cy + dy))) continue;
          const ni = ny * w + nx;
          if (closed[ni]) continue;
          const t = this.cells[ni];
          const moveCost = cost / (SF.TERRAIN_INFO[t].move || 1);
          const ng = g[cur] + moveCost;
          if (ng < g[ni]) {
            g[ni] = ng;
            came[ni] = cur;
            heap.push(ni, ng + octile(nx, ny, gcx, gcy));
          }
        }
      }
      if (!found) return [goal];
      const cells = [];
      for (let c = gi; c !== -1 && c !== si; c = came[c]) cells.push(c);
      if (cells.length === 0) return [goal];
      cells.reverse();
      const pts = cells.map((c) => ({ x: (c % w) + 0.5, y: Math.floor(c / w) + 0.5 }));
      pts[pts.length - 1] = goal;
      return this.smoothPath(sx, sy, pts);
    }

    // 직선으로 건너뛸 수 있는 중간 점을 제거
    smoothPath(sx, sy, pts) {
      const out = [];
      let ax = sx;
      let ay = sy;
      let i = 0;
      while (i < pts.length) {
        let j = pts.length - 1;
        while (j > i && !this.navLineClear(ax, ay, pts[j].x, pts[j].y)) j--;
        out.push(pts[j]);
        ax = pts[j].x;
        ay = pts[j].y;
        i = j + 1;
      }
      return out;
    }
  }

  function octile(ax, ay, bx, by) {
    const dx = Math.abs(ax - bx);
    const dy = Math.abs(ay - by);
    return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
  }

  class MinHeap {
    constructor() {
      this.items = [];
      this.pri = [];
    }
    get size() {
      return this.items.length;
    }
    push(item, p) {
      const a = this.items;
      const q = this.pri;
      a.push(item);
      q.push(p);
      let i = a.length - 1;
      while (i > 0) {
        const par = (i - 1) >> 1;
        if (q[par] <= q[i]) break;
        [a[par], a[i]] = [a[i], a[par]];
        [q[par], q[i]] = [q[i], q[par]];
        i = par;
      }
    }
    pop() {
      const a = this.items;
      const q = this.pri;
      const top = a[0];
      const lastI = a.pop();
      const lastP = q.pop();
      if (a.length > 0) {
        a[0] = lastI;
        q[0] = lastP;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let m = i;
          if (l < a.length && q[l] < q[m]) m = l;
          if (r < a.length && q[r] < q[m]) m = r;
          if (m === i) break;
          [a[m], a[i]] = [a[i], a[m]];
          [q[m], q[i]] = [q[i], q[m]];
          i = m;
        }
      }
      return top;
    }
  }

  SF.GameMap = GameMap;
})();
