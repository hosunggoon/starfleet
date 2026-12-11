// Canvas 렌더러: 격자 맵, 지형, 기호화된 함선, 사격 효과, 명령 표시, 미니맵.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const { makeRng, DEG, formatNumber } = SF.util;
  const T = SF.TERRAIN;
  const PPC = 16; // 지형 사전 렌더 해상도(칸당 픽셀)

  const COLORS = {
    ally: [95, 180, 255],
    enemy: [255, 106, 90],
    allyBeam: [150, 215, 255],
    enemyBeam: [255, 160, 110],
  };
  function rgba(c, a) {
    return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  }
  // 함선용: 투명도를 0.05 단위로 묶어 색 문자열을 재사용(매 프레임 문자열 생성 줄이기)
  const colorCache = new Map();
  function rgbaq(c, a) {
    const q = Math.max(0, Math.min(20, Math.round(a * 20)));
    const key = ((c[0] << 16) | (c[1] << 8) | c[2]) * 32 + q;
    let v = colorCache.get(key);
    if (!v) {
      v = `rgba(${c[0]},${c[1]},${c[2]},${q / 20})`;
      colorCache.set(key, v);
    }
    return v;
  }

  // ── 함선 표현 ─────────────────────────────────────────
  // 전투 계산 단위(기호 1개 = shipsPerToken척)는 그대로 두고, 화면에는 기호 하나를 함선 표시(마크) K개의
  // 작은 무리로 그린다. 멀리서는 짧은 막대, 확대하면 함종별 실루엣. 피해를 받으면 마크가 하나씩 사라진다.
  //
  // 실루엣: 길이 1 기준 좌표(x ∈ [-0.5, 0.5], +x가 뱃머리). turrets는 포탑 점의 x 위치, tr은 반지름.
  SF.SHIP_SILHOUETTES = {
    battleship: {
      pts: [
        [0.5, 0],
        [0.38, 0.075],
        [0.2, 0.12],
        [-0.4, 0.12],
        [-0.5, 0.085],
        [-0.5, -0.085],
        [-0.4, -0.12],
        [0.2, -0.12],
        [0.38, -0.075],
      ],
      turrets: [0.26, 0.11, -0.3],
      tr: 0.05,
    },
    cruiser: {
      pts: [
        [0.5, 0],
        [0.3, 0.06],
        [0.05, 0.095],
        [-0.42, 0.09],
        [-0.5, 0.06],
        [-0.5, -0.06],
        [-0.42, -0.09],
        [0.05, -0.095],
        [0.3, -0.06],
      ],
      turrets: [0.2, -0.3],
      tr: 0.04,
    },
    destroyer: {
      pts: [
        [0.5, 0],
        [0.15, 0.06],
        [-0.5, 0.065],
        [-0.5, -0.065],
        [0.15, -0.06],
      ],
      turrets: [0.1],
      tr: 0.03,
    },
  };
  // 기호 하나를 마크 1개로 그릴 때의 함선 길이(칸). 마크가 K개면 1/√K 비율로 작아진다.
  const TOKEN_LEN = { battleship: 0.85, cruiser: 0.7, destroyer: 0.55 };
  const STICK = {
    battleship: { ratio: 0.32, min: 1.6 },
    cruiser: { ratio: 0.26, min: 1.2 },
    destroyer: { ratio: 0.2, min: 1.0 },
  };
  const SIL_MIN_PX = 8; // 마크 길이가 이 픽셀 이상이면 실루엣
  function markLen(cls, K) {
    return TOKEN_LEN[cls] * (K === 1 ? 1 : 0.95 / Math.sqrt(K));
  }
  SF.markLen = markLen;

  // 기호 하나 안에서 마크들의 위치(함대 기준 좌표, 칸). 순서를 섞어 두어 피해 시 무작위로 사라지게 한다.
  function clusterOffsets(K, seed) {
    if (K === 1) return { offs: new Float32Array([0, 0]), radius: 0.3 };
    const rng = makeRng(seed);
    // 진형 슬롯 간격(0.9칸)을 거의 채우도록 퍼뜨려, 기호 경계가 드러나지 않고 함대가 한 덩어리 무리로 보이게 한다
    const cols = Math.ceil(Math.sqrt(K * 2));
    const rows = Math.ceil(K / cols);
    const sx = 0.86 / cols;
    const sy = Math.max(0.16, Math.min(0.4, 0.78 / rows));
    const pts = [];
    for (let i = 0; i < K; i++) {
      const r = Math.floor(i / cols);
      const inRow = r === rows - 1 ? K - cols * (rows - 1) : cols;
      const c = i - r * cols;
      pts.push([((rows - 1) / 2 - r) * sy + rng.range(-0.4, 0.4) * sy, (c - (inRow - 1) / 2) * sx + rng.range(-0.4, 0.4) * sx]);
    }
    for (let i = pts.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pts[i], pts[j]] = [pts[j], pts[i]];
    }
    const offs = new Float32Array(K * 2);
    let radius = 0;
    pts.forEach((p, i) => {
      offs[i * 2] = p[0];
      offs[i * 2 + 1] = p[1];
      radius = Math.max(radius, Math.hypot(p[0], p[1]));
    });
    return { offs, radius: radius + 0.15 };
  }
  function moraleColor(m) {
    return m > 60 ? '#6fe3a1' : m > 30 ? '#ffc34d' : '#ff6a5a';
  }

  class Renderer {
    constructor(canvas, minimap) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.mini = minimap;
      this.mctx = minimap.getContext('2d');
      this.cam = { x: 0, y: 0, zoom: 12 };
      this.W = 0;
      this.H = 0;
      this.dpr = 1;
      this.battle = null;
      this.sparks = [];
      this.buckets = [[], [], []];
      this.font = getComputedStyle(document.body).fontFamily || 'sans-serif';
      const rng = makeRng(99);
      this.stars = [];
      for (let i = 0; i < 380; i++) {
        this.stars.push({ u: rng(), v: rng(), p: rng.range(0.02, 0.12), b: rng.range(0.2, 0.9), s: rng() < 0.08 ? 1.6 : 1 });
      }
      this.resize();
    }

    resize() {
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      this.W = window.innerWidth;
      this.H = window.innerHeight;
      this.canvas.width = Math.round(this.W * this.dpr);
      this.canvas.height = Math.round(this.H * this.dpr);
      const md = this.dpr;
      this.mini.width = Math.round(this.mini.clientWidth * md) || 240;
      this.mini.height = Math.round(this.mini.clientHeight * md) || 150;
      if (this.battle) this.buildMiniTerrain();
      this.clampCam();
    }

    setBattle(b) {
      this.battle = b;
      this.sparks = [];
      this.buildTerrain();
      this.buildMiniTerrain();
      // 전장 전체가 HUD(상단 바·하단 카드)에 가리지 않게 보이도록 시작
      const m = b.map;
      const top = this.W <= 1000 ? 140 : 44;
      const bottom = 100;
      this.cam.zoom = Math.min(this.W / m.w, (this.H - top - bottom) / m.h) * 0.96;
      this.cam.x = m.w / 2;
      this.cam.y = m.h / 2 - (top - bottom) / (2 * this.cam.zoom);
      this.clampCam();
    }

    fitZoom() {
      const m = this.battle.map;
      return Math.min(this.W / m.w, (this.H - 40) / m.h) * 0.94;
    }
    fit() {
      const m = this.battle.map;
      this.cam.zoom = this.fitZoom();
      this.cam.x = m.w / 2;
      this.cam.y = m.h / 2;
    }
    clampCam() {
      if (!this.battle) return;
      const m = this.battle.map;
      const minZ = this.fitZoom() * 0.7;
      this.cam.zoom = Math.max(minZ, Math.min(64, this.cam.zoom));
      const hw = this.W / 2 / this.cam.zoom;
      const hh = this.H / 2 / this.cam.zoom;
      const mx = Math.max(0, hw - m.w / 2) + 4;
      const my = Math.max(0, hh - m.h / 2) + 4;
      this.cam.x = Math.max(hw - mx, Math.min(m.w - hw + mx, this.cam.x));
      this.cam.y = Math.max(hh - my, Math.min(m.h - hh + my, this.cam.y));
    }
    centerOn(x, y) {
      this.cam.x = x;
      this.cam.y = y;
      this.clampCam();
    }
    zoomAt(sx, sy, factor) {
      const before = this.s2w(sx, sy);
      this.cam.zoom *= factor;
      this.clampCam();
      const after = this.s2w(sx, sy);
      this.cam.x += before.x - after.x;
      this.cam.y += before.y - after.y;
      this.clampCam();
    }
    w2s(x, y) {
      return { x: (x - this.cam.x) * this.cam.zoom + this.W / 2, y: (y - this.cam.y) * this.cam.zoom + this.H / 2 };
    }
    s2w(sx, sy) {
      return { x: (sx - this.W / 2) / this.cam.zoom + this.cam.x, y: (sy - this.H / 2) / this.cam.zoom + this.cam.y };
    }

    // ── 지형 사전 렌더 ───────────────────────────────
    buildTerrain() {
      const m = this.battle.map;
      const c = document.createElement('canvas');
      c.width = m.w * PPC;
      c.height = m.h * PPC;
      const g = c.getContext('2d');
      const rng = makeRng((this.battle.sc.seed || 1) + 5);
      // 성운: 부드러운 구름
      for (let cy = 0; cy < m.h; cy++) {
        for (let cx = 0; cx < m.w; cx++) {
          if (m.get(cx, cy) !== T.NEBULA) continue;
          const x = (cx + 0.5 + rng.range(-0.3, 0.3)) * PPC;
          const y = (cy + 0.5 + rng.range(-0.3, 0.3)) * PPC;
          const r = PPC * rng.range(1.2, 2.0);
          const hue = rng.range(270, 320);
          const grad = g.createRadialGradient(x, y, 0, x, y, r);
          grad.addColorStop(0, `hsla(${hue},70%,58%,0.13)`);
          grad.addColorStop(1, `hsla(${hue},70%,40%,0)`);
          g.fillStyle = grad;
          g.fillRect(x - r, y - r, r * 2, r * 2);
        }
      }
      // 소행성대: 작은 바위들
      for (let cy = 0; cy < m.h; cy++) {
        for (let cx = 0; cx < m.w; cx++) {
          if (m.get(cx, cy) !== T.ASTEROID) continue;
          g.fillStyle = 'rgba(170,150,120,0.05)';
          g.fillRect(cx * PPC, cy * PPC, PPC, PPC);
          const n = rng.int(2, 4);
          for (let k = 0; k < n; k++) {
            const x = (cx + rng()) * PPC;
            const y = (cy + rng()) * PPC;
            const r = rng.range(0.07, 0.17) * PPC;
            const shade = rng.int(85, 135);
            g.fillStyle = `rgb(${shade + 10},${shade},${shade - 12})`;
            g.beginPath();
            const sides = rng.int(5, 7);
            for (let s = 0; s < sides; s++) {
              const a = (s / sides) * Math.PI * 2;
              const rr = r * rng.range(0.7, 1.15);
              const px = x + Math.cos(a) * rr;
              const py = y + Math.sin(a) * rr;
              if (s === 0) g.moveTo(px, py);
              else g.lineTo(px, py);
            }
            g.closePath();
            g.fill();
          }
        }
      }
      this.terrain = c;
    }

    buildMiniTerrain() {
      const m = this.battle.map;
      const c = document.createElement('canvas');
      c.width = this.mini.width;
      c.height = this.mini.height;
      const g = c.getContext('2d');
      const sx = c.width / m.w;
      const sy = c.height / m.h;
      g.fillStyle = '#060d1a';
      g.fillRect(0, 0, c.width, c.height);
      for (let cy = 0; cy < m.h; cy++) {
        for (let cx = 0; cx < m.w; cx++) {
          const t = m.get(cx, cy);
          if (t === T.EMPTY) continue;
          g.fillStyle = t === T.NEBULA ? 'rgba(170,90,220,0.35)' : t === T.ASTEROID ? 'rgba(160,140,110,0.4)' : 'rgba(120,160,200,0.7)';
          g.fillRect(cx * sx, cy * sy, Math.ceil(sx), Math.ceil(sy));
        }
      }
      this.miniTerrain = c;
      this.miniScale = { x: sx, y: sy };
    }

    // ── 메인 그리기 ──────────────────────────────────
    draw(app) {
      const ctx = this.ctx;
      const b = this.battle;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = '#050a14';
      ctx.fillRect(0, 0, this.W, this.H);
      this.drawStars(ctx);
      if (!b) return;
      this.drawTerrain(ctx);
      this.drawGrid(ctx);
      this.drawPlanets(ctx);
      this.drawGhosts(ctx);
      this.drawOrders(ctx, app);
      this.drawFleets(ctx, app);
      this.drawEffects(ctx);
      this.drawSparks(ctx);
      this.drawPings(ctx, app);
      this.drawDragPreview(ctx, app);
      this.drawSelectBox(ctx, app);
      this.drawHoverTip(ctx, app);
      this.drawMinimap(app);
    }

    drawStars(ctx) {
      const W = this.W;
      const H = this.H;
      const cx = this.cam.x * this.cam.zoom;
      const cy = this.cam.y * this.cam.zoom;
      for (const s of this.stars) {
        let x = (s.u * W * 1.7 - cx * s.p) % W;
        let y = (s.v * H * 1.7 - cy * s.p) % H;
        if (x < 0) x += W;
        if (y < 0) y += H;
        ctx.fillStyle = `rgba(200,215,255,${s.b * 0.6})`;
        ctx.fillRect(x, y, s.s, s.s);
      }
    }

    drawTerrain(ctx) {
      const m = this.battle.map;
      const p0 = this.w2s(0, 0);
      const z = this.cam.zoom;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.terrain, p0.x, p0.y, m.w * z, m.h * z);
    }

    drawGrid(ctx) {
      const m = this.battle.map;
      const z = this.cam.zoom;
      const tl = this.s2w(0, 0);
      const br = this.s2w(this.W, this.H);
      const x0 = Math.max(0, Math.floor(tl.x));
      const x1 = Math.min(m.w, Math.ceil(br.x));
      const y0 = Math.max(0, Math.floor(tl.y));
      const y1 = Math.min(m.h, Math.ceil(br.y));
      const top = this.w2s(0, y0).y;
      const bottom = this.w2s(0, y1).y;
      const left = this.w2s(x0, 0).x;
      const right = this.w2s(x1, 0).x;
      ctx.lineWidth = 1;
      // 1칸 격자
      if (z >= 7) {
        ctx.strokeStyle = `rgba(90,150,255,${Math.min(0.07, (z - 7) * 0.012)})`;
        ctx.beginPath();
        for (let x = x0; x <= x1; x++) {
          if (x % 5 === 0) continue;
          const sx = Math.round(this.w2s(x, 0).x) + 0.5;
          ctx.moveTo(sx, top);
          ctx.lineTo(sx, bottom);
        }
        for (let y = y0; y <= y1; y++) {
          if (y % 5 === 0) continue;
          const sy = Math.round(this.w2s(0, y).y) + 0.5;
          ctx.moveTo(left, sy);
          ctx.lineTo(right, sy);
        }
        ctx.stroke();
      }
      // 5칸 격자
      ctx.strokeStyle = 'rgba(90,150,255,0.13)';
      ctx.beginPath();
      for (let x = Math.ceil(x0 / 5) * 5; x <= x1; x += 5) {
        const sx = Math.round(this.w2s(x, 0).x) + 0.5;
        ctx.moveTo(sx, top);
        ctx.lineTo(sx, bottom);
      }
      for (let y = Math.ceil(y0 / 5) * 5; y <= y1; y += 5) {
        const sy = Math.round(this.w2s(0, y).y) + 0.5;
        ctx.moveTo(left, sy);
        ctx.lineTo(right, sy);
      }
      ctx.stroke();
      // 경계
      const a = this.w2s(0, 0);
      ctx.strokeStyle = 'rgba(110,170,255,0.45)';
      ctx.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, m.w * z, m.h * z);
    }

    drawPlanets(ctx) {
      const z = this.cam.zoom;
      for (const p of this.battle.map.planets) {
        const s = this.w2s(p.x, p.y);
        const r = p.r * z;
        const glow = ctx.createRadialGradient(s.x, s.y, r * 0.9, s.x, s.y, r * 1.6);
        glow.addColorStop(0, `hsla(${p.hue},70%,65%,0.28)`);
        glow.addColorStop(1, `hsla(${p.hue},70%,65%,0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r * 1.6, 0, Math.PI * 2);
        ctx.fill();
        const body = ctx.createRadialGradient(s.x - r * 0.35, s.y - r * 0.35, r * 0.1, s.x, s.y, r);
        body.addColorStop(0, `hsl(${p.hue},45%,55%)`);
        body.addColorStop(0.7, `hsl(${p.hue},50%,25%)`);
        body.addColorStop(1, `hsl(${p.hue},55%,10%)`);
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `hsla(${p.hue},70%,70%,0.5)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    drawGhosts(ctx) {
      const b = this.battle;
      const z = this.cam.zoom;
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.font = '11px ' + this.font;
      ctx.textAlign = 'center';
      for (const f of b.fleets) {
        if (f.side === 0 || f.removed || f.visible[0]) continue;
        const ls = f.lastSeen[0];
        if (!ls) continue;
        const age = b.time - ls.t;
        if (age > SF.RULES.ghostLife) continue;
        const a = 0.55 * (1 - age / SF.RULES.ghostLife);
        const s = this.w2s(ls.x, ls.y);
        ctx.strokeStyle = rgba(COLORS.enemy, a);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(s.x, s.y, Math.max(8, (f.radius || 2) * z), 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = rgba(COLORS.enemy, a);
        ctx.fillText('? ' + f.name, s.x, s.y + 4);
      }
      ctx.restore();
    }

    drawOrders(ctx, app) {
      const b = this.battle;
      ctx.save();
      for (const f of b.fleets) {
        if (f.side !== 0 || f.removed) continue;
        const sel = app.selection.has(f.id);
        const base = sel ? 0.75 : 0.22;
        const o = f.order;
        if (o && (o.type === 'move' || o.type === 'retreat')) {
          const col = o.type === 'retreat' ? [255, 195, 77] : COLORS.ally;
          this.pathLine(ctx, f, o.path || [], rgba(col, base * 0.8), [6, 5]);
          if (o.type === 'move' && sel) {
            const end = o.path && o.path.length ? o.path[o.path.length - 1] : { x: o.x, y: o.y };
            this.marker(ctx, end.x, end.y, o.keepFacing ? o.face : o.finalHeading, rgba(col, 0.8));
          }
        } else if (o && o.type === 'attack') {
          const t = b.fleetById(o.targetId);
          if (t) {
            const tx = t.visible[0] ? t.x : o.lastKnown.x;
            const ty = t.visible[0] ? t.y : o.lastKnown.y;
            const a = this.w2s(f.x, f.y);
            const c = this.w2s(tx, ty);
            ctx.strokeStyle = rgba(COLORS.enemy, base * 0.9);
            ctx.lineWidth = sel ? 1.5 : 1;
            ctx.setLineDash([3, 4]);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(c.x, c.y);
            ctx.stroke();
          }
        }
        // 지휘 지연 중인 명령(점선)
        for (const p of f.pending) {
          const po = p.order;
          if (po.type === 'move') {
            const a = this.w2s(f.x, f.y);
            const c = this.w2s(po.x, po.y);
            ctx.strokeStyle = rgba(COLORS.ally, sel ? 0.5 : 0.18);
            ctx.lineWidth = 1;
            ctx.setLineDash([2, 4]);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(c.x, c.y);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    pathLine(ctx, f, path, color, dash) {
      if (!path.length) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      const a = this.w2s(f.x, f.y);
      ctx.moveTo(a.x, a.y);
      for (const p of path) {
        const s = this.w2s(p.x, p.y);
        ctx.lineTo(s.x, s.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    marker(ctx, x, y, heading, color) {
      const s = this.w2s(x, y);
      ctx.save();
      ctx.setLineDash([]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
      ctx.stroke();
      if (heading !== null && heading !== undefined) {
        const L = 16;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        const ex = s.x + Math.cos(heading) * L;
        const ey = s.y + Math.sin(heading) * L;
        ctx.lineTo(ex, ey);
        ctx.lineTo(ex - Math.cos(heading - 0.5) * 6, ey - Math.sin(heading - 0.5) * 6);
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - Math.cos(heading + 0.5) * 6, ey - Math.sin(heading + 0.5) * 6);
        ctx.stroke();
      }
      ctx.restore();
    }

    drawFleets(ctx, app) {
      const b = this.battle;
      const z = this.cam.zoom;
      const font = this.font;
      // 선택된 아군 함대의 사격 범위(정면 호)
      for (const f of b.fleets) {
        if (f.removed || f.side !== 0 || !app.selection.has(f.id)) continue;
        const form = f.form();
        const s = this.w2s(f.x, f.y);
        const r = f.maxRange() * z;
        const many = app.selection.size > 2;
        ctx.fillStyle = many ? 'rgba(0,0,0,0)' : 'rgba(95,180,255,0.045)';
        ctx.strokeStyle = many ? 'rgba(95,180,255,0.1)' : 'rgba(95,180,255,0.2)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (form.frontArc >= 180 || form.radial) {
          ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        } else {
          const a = form.frontArc * DEG;
          ctx.moveTo(s.x, s.y);
          ctx.arc(s.x, s.y, r, f.heading - a, f.heading + a);
          ctx.closePath();
        }
        ctx.fill();
        ctx.stroke();
      }

      const K = this.marksPerToken(app);
      const primary = app.commandable ? app.commandable()[0] || null : null;
      for (const f of b.fleets) {
        if (f.removed) continue;
        const mine = f.side === 0;
        if (!mine && !f.visible[0]) continue;
        const col = mine ? COLORS.ally : COLORS.enemy;
        const sel = mine && app.selection.has(f.id);
        const insp = !mine && app.inspectId === f.id;
        const hov = app.hoverId === f.id;
        const c = this.w2s(f.x, f.y);
        const rr = Math.max(10, f.radius * z);

        if (sel || hov || insp) {
          ctx.strokeStyle = rgba(col, sel || insp ? 0.85 : 0.4);
          ctx.lineWidth = sel ? 1.5 : 1;
          ctx.setLineDash([]);
          this.brackets(ctx, c.x, c.y, rr + 4);
        }

        // 함선 표현
        const flashOn = b.time - f.lastFlankHit < 0.6 && mine;
        this.drawFleetMarks(ctx, f, col, z, flashOn, K);

        // 이름표
        const ly = c.y - rr - 8;
        ctx.font = `600 11px ${font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        const count = formatNumber(f.displayShips(b.perToken));
        const label = `${f.name}  ${count}  ${f.remainingPct(b.perToken)}%`;
        // 선택한 아군 함대 기준 상성 표시: ▲ 유리, ▼ 불리
        const mark = !mine && primary ? this.matchupMark(primary.formation, f.formation) : null;
        const mw = mark ? ctx.measureText(mark[0] + ' ').width : 0;
        const tw = ctx.measureText(label).width + mw;
        ctx.fillStyle = 'rgba(5,10,20,0.55)';
        ctx.fillRect(c.x - tw / 2 - 4, ly - 11, tw + 8, 14);
        ctx.textAlign = 'left';
        if (mark) {
          ctx.fillStyle = mark[1];
          ctx.fillText(mark[0], c.x - tw / 2, ly);
        }
        ctx.fillStyle = rgba(col, sel ? 1 : 0.85);
        ctx.fillText(label, c.x - tw / 2 + mw, ly);
        ctx.textAlign = 'center';
        if (mine) {
          const bw = 40;
          ctx.fillStyle = 'rgba(255,255,255,0.12)';
          ctx.fillRect(c.x - bw / 2, ly + 4, bw, 3);
          ctx.fillStyle = moraleColor(f.morale);
          ctx.fillRect(c.x - bw / 2, ly + 4, (bw * Math.max(0, f.morale)) / 100, 3);
        }
        let tag = null;
        const aiRole = !mine && b.ai[1] ? b.ai[1].roles.get(f.id) : null;
        if (f.routing) tag = ['패주', '#ff6a5a'];
        else if (f.reformTimer > 0) tag = ['재편', '#ffc34d'];
        else if (aiRole === 'reserve') tag = ['예비대', '#ff9e8f'];
        else if (aiRole === 'regroup') tag = ['재정비', '#ff9e8f'];
        else if (mine && f.pending.length) tag = ['…', '#7f93ad'];
        if (tag) {
          ctx.font = `700 10px ${font}`;
          ctx.fillStyle = tag[1];
          ctx.fillText(tag[0], c.x, ly - 14);
        }
      }
    }

    brackets(ctx, x, y, r) {
      const k = Math.min(10, r * 0.5);
      ctx.beginPath();
      for (const [sx, sy] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]) {
        const cx = x + sx * r;
        const cy = y + sy * r;
        ctx.moveTo(cx, cy - sy * k);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx - sx * k, cy);
      }
      ctx.stroke();
    }

    // 내 진형 → 적 진형 상성: 유리면 ▲, 불리면 ▼
    matchupMark(mine, theirs) {
      const a = SF.matchup(mine, theirs);
      const d = SF.matchup(theirs, mine);
      const sc = (a ? a.dmg : 1) - (d ? d.dmg : 1);
      if (sc > 0.01) return ['▲', '#6fe3a1'];
      if (sc < -0.01) return ['▼', '#ff6a5a'];
      return null;
    }

    // 적 함대에 마우스를 올리면 선택한 아군 진형과의 상성을 보여 준다
    drawHoverTip(ctx, app) {
      const b = this.battle;
      if (app.hoverId === null || app.hoverId === undefined || !app.input || app.input.right || app.input.box) return;
      const e = b.fleetById(app.hoverId);
      if (!e || e.removed || e.side !== 1 || !e.visible[0]) return;
      const sel = app.commandable();
      if (!sel.length) return;
      const lines = [[`${e.name} · ${e.form().name}`, '#ff8a7c', 700]];
      const forms = [...new Set(sel.map((f) => f.formation))].slice(0, 3);
      for (const my of forms) {
        const mn = SF.FORMATIONS[my].name;
        const a = SF.matchup(my, e.formation);
        const d = SF.matchup(e.formation, my);
        const fl = (m) => (SF.matchupFlankText(m) ? `, ${SF.matchupFlankText(m)}` : '');
        if (a) lines.push([`아군 ${mn} 유리 — ${a.name} (정면 ×${a.dmg}${fl(a)})`, '#6fe3a1', 500]);
        if (d) lines.push([`아군 ${mn} 불리 — ${d.name} (받는 피해 정면 ×${d.dmg}${fl(d)})`, '#ff8a7c', 500]);
        if (!a && !d) lines.push([`아군 ${mn} — 상성 없음`, '#9fb0c6', 500]);
      }
      lines.push(['우클릭: 공격', '#7f93ad', 500]);
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      let w = 0;
      for (const [t, , wt] of lines) {
        ctx.font = `${wt} 12px ${this.font}`;
        w = Math.max(w, ctx.measureText(t).width);
      }
      const lh = 17;
      const bw = w + 18;
      const bh = lines.length * lh + 10;
      let x = app.input.mouse.x + 16;
      let y = app.input.mouse.y + 18;
      if (x + bw > this.W - 8) x = app.input.mouse.x - bw - 12;
      if (y + bh > this.H - 8) y = app.input.mouse.y - bh - 12;
      ctx.fillStyle = 'rgba(8,18,34,0.94)';
      ctx.strokeStyle = 'rgba(255,106,90,0.45)';
      ctx.lineWidth = 1;
      ctx.fillRect(x, y, bw, bh);
      ctx.strokeRect(x + 0.5, y + 0.5, bw, bh);
      lines.forEach(([t, c, wt], i) => {
        ctx.font = `${wt} 12px ${this.font}`;
        ctx.fillStyle = c;
        ctx.fillText(t, x + 9, y + 6 + i * lh);
      });
      ctx.restore();
    }

    // 기호 1개를 몇 개의 마크로 그릴지(막대 1개 = app.markPer척)
    marksPerToken(app) {
      const b = app.battle || this.battle;
      const per = b ? b.perToken : 1;
      if (per <= 1) return 1;
      return Math.max(1, Math.round(per / (app.markPer || 10)));
    }

    marksFor(s, K) {
      if (!s._mk || s._mk.K !== K) {
        s._mk = clusterOffsets(K, s.fleet.id * 977 + s.index * 131 + 7);
        s._mk.K = K;
      }
      return s._mk;
    }

    // 함대 하나의 모든 마크를 함종·상태별로 묶어 한 번에 그린다.
    drawFleetMarks(ctx, f, col, z, flankFlash, K) {
      const b = this.battle;
      const base = flankFlash ? [255, 195, 77] : col;
      const alphaN = f.routing ? 0.55 : 0.95;
      const bk = this.buckets;
      for (const cls of SF.CLASS_ORDER) {
        const lenPx = Math.max(2.2, markLen(cls, K) * z);
        const sil = lenPx >= SIL_MIN_PX;
        bk[0].length = bk[1].length = bk[2].length = 0;
        for (const s of f.ships) {
          if (!s.alive || s.cls !== cls) continue;
          const mk = this.marksFor(s, K);
          const shown = K === 1 ? 1 : Math.max(1, Math.ceil((K * Math.max(0, s.hp)) / s.maxHp));
          // 방금 사라진 마크 자리에 섬광(최근에 그려진 적이 있을 때만)
          // 함선마다 자기 뱃머리 방향(진형 전환·선회 중에는 함대 방향과 다를 수 있다)
          const sc = Math.cos(s.h);
          const ss = Math.sin(s.h);
          if (s._shownK === K && shown < s._shown && b.time - s._shownT < 0.5) {
            for (let i = shown; i < s._shown; i++) this.addSpark(s, mk, i, sc, ss);
          }
          s._shown = shown;
          s._shownK = K;
          s._shownT = b.time;
          const bucket = s.flash > 0 ? 2 : K === 1 && s.hp < s.maxHp * 0.5 ? 1 : 0;
          const arr = bk[bucket];
          const p = this.w2s(s.x, s.y);
          for (let i = 0; i < shown; i++) {
            const ox = mk.offs[i * 2];
            const oy = mk.offs[i * 2 + 1];
            arr.push(p.x + (sc * ox - ss * oy) * z, p.y + (ss * ox + sc * oy) * z, sc, ss);
          }
        }
        const shape = SF.SHIP_SILHOUETTES[cls];
        for (let bi = 0; bi < 3; bi++) {
          const arr = bk[bi];
          if (!arr.length) continue;
          const c = bi === 2 ? [255, 255, 255] : base;
          const a = bi === 1 ? alphaN * 0.55 : alphaN;
          ctx.beginPath();
          if (sil) {
            const pts = shape.pts;
            for (let j = 0; j < arr.length; j += 4) {
              const x = arr[j];
              const y = arr[j + 1];
              const mc = arr[j + 2];
              const ms = arr[j + 3];
              for (let k = 0; k < pts.length; k++) {
                const px = pts[k][0] * lenPx;
                const py = pts[k][1] * lenPx;
                const X = x + mc * px - ms * py;
                const Y = y + ms * px + mc * py;
                if (k === 0) ctx.moveTo(X, Y);
                else ctx.lineTo(X, Y);
              }
              ctx.closePath();
            }
            ctx.fillStyle = rgbaq(c, a);
            ctx.fill();
          } else {
            const half = lenPx / 2;
            for (let j = 0; j < arr.length; j += 4) {
              const dx = arr[j + 2] * half;
              const dy = arr[j + 3] * half;
              ctx.moveTo(arr[j] - dx, arr[j + 1] - dy);
              ctx.lineTo(arr[j] + dx, arr[j + 1] + dy);
            }
            ctx.strokeStyle = rgbaq(c, a);
            const st = STICK[cls];
            ctx.lineWidth = Math.min(3.2, Math.max(st.min, lenPx * st.ratio));
            ctx.stroke();
          }
        }
        // 크게 확대하면 포탑 점
        if (sil && lenPx >= 18) {
          const r = shape.tr * lenPx;
          ctx.beginPath();
          for (let bi = 0; bi < 2; bi++) {
            const arr = bk[bi];
            for (let j = 0; j < arr.length; j += 4) {
              for (const t of shape.turrets) {
                const X = arr[j] + arr[j + 2] * t * lenPx;
                const Y = arr[j + 1] + arr[j + 3] * t * lenPx;
                ctx.moveTo(X + r, Y);
                ctx.arc(X, Y, r, 0, Math.PI * 2);
              }
            }
          }
          ctx.fillStyle = 'rgba(5,10,20,0.6)';
          ctx.fill();
        }
      }
      // 기함 고리
      for (const s of f.ships) {
        if (!s.flagship || !s.alive) continue;
        const p = this.w2s(s.x, s.y);
        const r = (K === 1 ? markLen(s.cls, 1) * 0.6 : s._mk ? s._mk.radius : 0.4) * z + 3;
        ctx.strokeStyle = rgbaq(col, 0.85);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(5, r), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    addSpark(s, mk, i, hc, hs) {
      if (this.sparks.length > 600) return;
      const ox = mk.offs[i * 2];
      const oy = mk.offs[i * 2 + 1];
      this.sparks.push({ x: s.x + hc * ox - hs * oy, y: s.y + hs * ox + hc * oy, t: this.battle.time });
    }

    drawSparks(ctx) {
      const b = this.battle;
      const LIFE = 0.45;
      this.sparks = this.sparks.filter((sp) => b.time - sp.t < LIFE && b.time >= sp.t);
      if (!this.sparks.length) return;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const sp of this.sparks) {
        const age = (b.time - sp.t) / LIFE;
        const p = this.w2s(sp.x, sp.y);
        ctx.fillStyle = `rgba(255,${Math.round(230 - 90 * age)},${Math.round(170 - 120 * age)},${(1 - age) * 0.9})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.2 + age * 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    drawEffects(ctx) {
      const ef = this.battle.effects;
      const z = this.cam.zoom;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const bm of ef.beams) {
        const a = Math.max(0, bm.life / bm.max);
        const p = this.w2s(bm.x1, bm.y1);
        const q = this.w2s(bm.x2, bm.y2);
        ctx.strokeStyle = rgba(bm.side === 0 ? COLORS.allyBeam : COLORS.enemyBeam, a * (bm.hit ? 0.9 : 0.45));
        ctx.lineWidth = bm.heavy ? 1.8 : 1;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.stroke();
        if (bm.hit && a > 0.5) {
          ctx.fillStyle = `rgba(255,240,200,${a * 0.8})`;
          ctx.fillRect(q.x - 1.5, q.y - 1.5, 3, 3);
        }
      }
      for (const bo of ef.booms) {
        const t = 1 - bo.life / bo.max;
        const a = bo.life / bo.max;
        const s = this.w2s(bo.x, bo.y);
        const r = Math.max(4, bo.size * z * (0.3 + 1.2 * t));
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
        g.addColorStop(0, `rgba(255,240,200,${a * 0.9})`);
        g.addColorStop(0.4, `rgba(255,150,60,${a * 0.6})`);
        g.addColorStop(1, 'rgba(255,80,30,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(255,200,140,${a * 0.5})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r * 1.3, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    drawPings(ctx, app) {
      for (const p of app.pings) {
        const s = this.w2s(p.x, p.y);
        const t = 1 - p.life / 0.6;
        ctx.strokeStyle = p.enemy ? `rgba(255,106,90,${p.life * 1.5})` : `rgba(95,180,255,${p.life * 1.8})`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(s.x, s.y, 4 + t * 14, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    drawDragPreview(ctx, app) {
      const d = app.input && app.input.preview;
      if (!d) return;
      const z = this.cam.zoom;
      ctx.save();
      for (const t of d.targets) {
        const f = t.fleet;
        const slots = f.aliveShips();
        const c = Math.cos(t.heading);
        const s = Math.sin(t.heading);
        ctx.fillStyle = 'rgba(95,180,255,0.35)';
        for (const sh of slots) {
          const x = t.x + c * sh.fx - s * sh.fy;
          const y = t.y + s * sh.fx + c * sh.fy;
          const p = this.w2s(x, y);
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(1.5, sh.def.size * 0.22 * z), 0, Math.PI * 2);
          ctx.fill();
        }
        this.marker(ctx, t.x, t.y, t.heading, 'rgba(95,180,255,0.9)');
      }
      ctx.restore();
    }

    drawSelectBox(ctx, app) {
      const bx = app.input && app.input.box;
      if (!bx) return;
      const x = Math.min(bx.x0, bx.x1);
      const y = Math.min(bx.y0, bx.y1);
      const w = Math.abs(bx.x1 - bx.x0);
      const h = Math.abs(bx.y1 - bx.y0);
      ctx.fillStyle = 'rgba(95,180,255,0.08)';
      ctx.strokeStyle = 'rgba(95,180,255,0.7)';
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    }

    drawMinimap(app) {
      const g = this.mctx;
      const b = this.battle;
      if (!this.miniTerrain) return;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(this.miniTerrain, 0, 0);
      const sx = this.miniScale.x;
      const sy = this.miniScale.y;
      const dot = Math.max(3, this.dpr * 3);
      for (const f of b.fleets) {
        if (f.removed) continue;
        if (f.side === 1 && !f.visible[0]) continue;
        g.fillStyle = f.side === 0 ? (app.selection.has(f.id) ? '#ffffff' : '#5fb4ff') : '#ff6a5a';
        g.fillRect(f.x * sx - dot / 2, f.y * sy - dot / 2, dot, dot);
      }
      const tl = this.s2w(0, 40);
      const br = this.s2w(this.W, this.H);
      g.strokeStyle = 'rgba(255,255,255,0.7)';
      g.lineWidth = 1;
      g.strokeRect(tl.x * sx, tl.y * sy, (br.x - tl.x) * sx, (br.y - tl.y) * sy);
    }

    // 미니맵 좌표 → 월드 좌표
    miniToWorld(mx, my) {
      const r = this.mini.getBoundingClientRect();
      const m = this.battle.map;
      return { x: ((mx - r.left) / r.width) * m.w, y: ((my - r.top) / r.height) * m.h };
    }
  }

  SF.Renderer = Renderer;
})();
