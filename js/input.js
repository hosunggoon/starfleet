// 마우스·키보드 입력: 선택, 이동/공격 명령, 방향 지정 드래그, 카메라.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const { dist, angleTo } = SF.util;

  class Input {
    constructor(app) {
      this.app = app;
      this.r = app.renderer;
      this.canvas = app.canvas;
      this.keys = new Set();
      this.mouse = { x: 0, y: 0 };
      this.left = null;
      this.right = null;
      this.mid = null;
      this.box = null;
      this.preview = null;
      this.bind();
    }

    bind() {
      const c = this.canvas;
      c.addEventListener('contextmenu', (e) => e.preventDefault());
      c.addEventListener('mousedown', (e) => this.onDown(e));
      window.addEventListener('mousemove', (e) => this.onMove(e));
      window.addEventListener('mouseup', (e) => this.onUp(e));
      c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
      window.addEventListener('keydown', (e) => this.onKey(e));
      window.addEventListener('keyup', (e) => this.keys.delete(e.code));
      window.addEventListener('blur', () => this.keys.clear());

      const mm = this.app.minimap;
      let miniDrag = false;
      const miniGo = (e) => {
        if (!this.app.battle) return;
        const w = this.r.miniToWorld(e.clientX, e.clientY);
        this.r.centerOn(w.x, w.y);
      };
      mm.addEventListener('mousedown', (e) => {
        if (e.button === 0) {
          miniDrag = true;
          miniGo(e);
        } else if (e.button === 2 && this.app.selection.size) {
          const w = this.r.miniToWorld(e.clientX, e.clientY);
          this.app.issueMove(this.app.arrangeTargets(w.x, w.y, null));
        }
      });
      mm.addEventListener('contextmenu', (e) => e.preventDefault());
      window.addEventListener('mousemove', (e) => miniDrag && miniGo(e));
      window.addEventListener('mouseup', () => (miniDrag = false));
    }

    get active() {
      return !!this.app.battle && !this.app.overlayOpen();
    }

    onDown(e) {
      if (!this.active) return;
      const x = e.clientX;
      const y = e.clientY;
      if (e.button === 0) this.left = { x, y, shift: e.shiftKey };
      else if (e.button === 2) {
        if (this.app.selectedFleets().length) this.right = { x, y, w: this.r.s2w(x, y) };
      } else if (e.button === 1) {
        e.preventDefault();
        this.mid = { x, y };
      }
    }

    onMove(e) {
      const x = e.clientX;
      const y = e.clientY;
      this.mouse = { x, y };
      if (!this.active) return;
      if (this.mid) {
        const z = this.r.cam.zoom;
        this.r.cam.x -= (x - this.mid.x) / z;
        this.r.cam.y -= (y - this.mid.y) / z;
        this.r.clampCam();
        this.mid = { x, y };
        return;
      }
      if (this.left && (this.box || dist(x, y, this.left.x, this.left.y) > 5)) {
        this.box = { x0: this.left.x, y0: this.left.y, x1: x, y1: y };
      }
      if (this.right && (this.preview || dist(x, y, this.right.x, this.right.y) > 8)) {
        const w = this.r.s2w(x, y);
        const facing = angleTo(this.right.w.x, this.right.w.y, w.x, w.y);
        this.preview = { facing, targets: this.app.arrangeTargets(this.right.w.x, this.right.w.y, facing) };
      }
      if (!this.left && !this.right) {
        const f = this.pick(x, y);
        this.app.hoverId = f ? f.id : null;
        const sel = this.app.selectedFleets().length > 0;
        this.canvas.style.cursor = f ? (f.side === 1 && sel ? 'crosshair' : 'pointer') : 'default';
      }
    }

    onUp(e) {
      const x = e.clientX;
      const y = e.clientY;
      if (e.button === 1) {
        this.mid = null;
        return;
      }
      if (!this.active) {
        this.left = this.right = this.box = this.preview = null;
        return;
      }
      if (e.button === 0 && this.left) {
        const app = this.app;
        if (this.box) {
          const bx = this.box;
          const x0 = Math.min(bx.x0, bx.x1);
          const x1 = Math.max(bx.x0, bx.x1);
          const y0 = Math.min(bx.y0, bx.y1);
          const y1 = Math.max(bx.y0, bx.y1);
          if (!this.left.shift) app.selection.clear();
          for (const f of app.battle.fleets) {
            if (f.side !== 0 || f.removed) continue;
            const s = this.r.w2s(f.x, f.y);
            if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) app.selection.add(f.id);
          }
          app.inspectId = null;
        } else {
          const f = this.pick(x, y);
          if (f && f.side === 0) {
            if (this.left.shift) {
              if (app.selection.has(f.id)) app.selection.delete(f.id);
              else app.selection.add(f.id);
            } else {
              app.selection.clear();
              app.selection.add(f.id);
            }
            app.inspectId = null;
          } else if (f) {
            app.inspectId = f.id;
          } else if (!this.left.shift) {
            app.selection.clear();
            app.inspectId = null;
          }
        }
        app.ui.refresh();
        this.left = null;
        this.box = null;
      } else if (e.button === 2 && this.right) {
        const app = this.app;
        if (this.preview) {
          app.issueMove(this.preview.targets);
        } else {
          const f = this.pick(x, y);
          if (f && f.side === 1) app.issueAttack(f);
          else {
            const w = this.r.s2w(x, y);
            app.issueMove(app.arrangeTargets(w.x, w.y, null));
          }
        }
        this.right = null;
        this.preview = null;
      }
    }

    onWheel(e) {
      if (!this.active) return;
      e.preventDefault();
      const f = Math.exp(-e.deltaY * 0.0015);
      this.r.zoomAt(e.clientX, e.clientY, f);
    }

    onKey(e) {
      const app = this.app;
      const code = e.code;
      if (code === 'F1') {
        e.preventDefault();
        app.ui.toggleHelp();
        return;
      }
      if (code === 'Escape') {
        if (app.ui.closeTopOverlay()) return;
        app.selection.clear();
        app.inspectId = null;
        app.ui.refresh();
        return;
      }
      if (!this.active) return;
      const ctrl = e.ctrlKey || e.metaKey;
      this.keys.add(code);
      switch (code) {
        case 'Space':
          e.preventDefault();
          app.togglePause();
          break;
        case 'Digit1':
        case 'Digit2':
        case 'Digit3':
        case 'Digit4':
        case 'Numpad1':
        case 'Numpad2':
        case 'Numpad3':
        case 'Numpad4': {
          const n = Number(code.slice(-1)) - 1;
          app.cmdFormation(SF.FORMATION_ORDER[n]);
          break;
        }
        case 'KeyX':
          app.cmdStop();
          break;
        case 'KeyR':
          if (!ctrl) app.cmdRetreat();
          break;
        case 'KeyH':
          app.cmdToggleStance();
          break;
        case 'KeyF':
          app.focusSelection();
          break;
        case 'KeyP':
          app.togglePerf();
          break;
        case 'KeyV':
          app.cycleDensity();
          break;
        case 'KeyA':
          if (ctrl) {
            e.preventDefault();
            app.selectAll();
          }
          break;
        case 'Tab':
          e.preventDefault();
          app.cycleFleet(e.shiftKey ? -1 : 1);
          break;
        case 'Minus':
        case 'NumpadSubtract':
          app.stepSpeed(-1);
          break;
        case 'Equal':
        case 'NumpadAdd':
          app.stepSpeed(1);
          break;
      }
    }

    // 키보드 카메라 이동(실시간 기준)
    update(dt) {
      if (!this.active) return;
      const k = this.keys;
      let dx = 0;
      let dy = 0;
      if (k.has('KeyA') || k.has('ArrowLeft')) dx -= 1;
      if (k.has('KeyD') || k.has('ArrowRight')) dx += 1;
      if (k.has('KeyW') || k.has('ArrowUp')) dy -= 1;
      if (k.has('KeyS') || k.has('ArrowDown')) dy += 1;
      if (k.has('ControlLeft') || k.has('ControlRight') || k.has('MetaLeft')) dx = dy = 0;
      if (dx || dy) {
        const sp = 700 / this.r.cam.zoom;
        this.r.cam.x += dx * sp * dt;
        this.r.cam.y += dy * sp * dt;
        this.r.clampCam();
      }
    }

    // 화면 좌표의 함대 찾기(아군 + 보이는 적)
    pick(sx, sy) {
      const b = this.app.battle;
      if (!b) return null;
      const w = this.r.s2w(sx, sy);
      const tol = 6 / this.r.cam.zoom;
      let best = null;
      let bd = Infinity;
      for (const f of b.fleets) {
        if (f.removed) continue;
        if (f.side === 1 && !f.visible[0]) continue;
        let d = dist(w.x, w.y, f.x, f.y);
        if (d > f.radius + tol) {
          // 흩어진 함선 근처도 인정
          let near = Infinity;
          for (const s of f.ships) if (s.alive) near = Math.min(near, dist(w.x, w.y, s.x, s.y));
          if (near > 0.6 + tol) continue;
          d = f.radius + near;
        }
        if (d < bd) {
          bd = d;
          best = f;
        }
      }
      return best;
    }
  }

  SF.Input = Input;
})();
