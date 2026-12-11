// DOM HUD: 상단 바, 함대 카드, 상세 패널, 전투 로그, 시작·결과·도움말 화면.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const { formatTime, formatNumber } = SF.util;
  const $ = (id) => document.getElementById(id);

  function moraleColor(m) {
    return m > 60 ? '#6fe3a1' : m > 30 ? '#ffc34d' : '#ff6a5a';
  }
  function moraleWord(f) {
    if (f.routing) return '패주';
    if (f.morale < SF.RULES.moraleWaver) return '동요';
    if (f.morale > 75) return '고양';
    return '정상';
  }
  function statusClass(f) {
    if (f.removed || f.routing) return 'bad';
    if (f.morale < SF.RULES.moraleWaver || f.reformTimer > 0) return 'warn';
    return '';
  }
  // 함종 실루엣 SVG(범례·상세 패널용). 렌더러와 같은 SF.SHIP_SILHOUETTES를 쓴다.
  function shipIcon(cls, color, h) {
    const sh = SF.SHIP_SILHOUETTES[cls];
    const k = SF.markLen(cls, 1) / SF.markLen('battleship', 1);
    const pts = sh.pts.map(([x, y]) => `${(x * k).toFixed(3)},${(y * k * 1.4).toFixed(3)}`).join(' ');
    const height = h || 10;
    return `<svg class="ship-ico" width="${Math.round(height * 3.2)}" height="${height}" viewBox="-0.52 -0.16 1.04 0.32" aria-hidden="true"><polygon points="${pts}" fill="${color}"/></svg>`;
  }
  // 멀리서 보이는 막대 모양
  function stickIcon(cls, color, h) {
    const k = SF.markLen(cls, 1) / SF.markLen('battleship', 1);
    const w = { battleship: 0.1, cruiser: 0.075, destroyer: 0.055 }[cls];
    const height = h || 10;
    return `<svg class="ship-ico" width="${Math.round(height * 3.2)}" height="${height}" viewBox="-0.52 -0.16 1.04 0.32" aria-hidden="true">${[-0.32, 0, 0.32]
      .map((x) => `<line x1="${(x - 0.11 * k).toFixed(3)}" y1="0" x2="${(x + 0.11 * k).toFixed(3)}" y2="0" stroke="${color}" stroke-width="${w}"/>`)
      .join('')}</svg>`;
  }
  SF.shipIcon = shipIcon;

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  }

  class UI {
    constructor(app) {
      this.app = app;
      this.timer = 0;
      this.cards = new Map();
      this.lastInfo = '';
      this.hoverDesc = null;
      this.el = {
        topbar: $('topbar'),
        scn: $('tb-scenario'),
        scale: $('tb-scale'),
        ally: $('tb-ally'),
        enemy: $('tb-enemy'),
        allybar: $('tb-allybar'),
        time: $('tb-time'),
        speed: $('tb-speed'),
        pause: $('pause-banner'),
        log: $('log'),
        detail: $('detail'),
        roster: $('roster'),
        minimap: $('minimap'),
        menu: $('menu'),
        result: $('result'),
        help: $('help'),
      };
      this.buildScenarioList();
      this.buildLegend();
      this.buildMatchups();
      this.buildDetail();
      this.bindButtons();
    }

    // ── 시작 화면 ───────────────────────────────────
    buildScenarioList() {
      const list = $('scenario-list');
      list.innerHTML = '';
      for (const sc of SF.SCENARIOS) {
        const a = sc.fleets.filter((f) => f.side === 0);
        const e = sc.fleets.filter((f) => f.side === 1);
        const ships = (arr) => arr.reduce((s, f) => s + Object.values(f.comp).reduce((x, y) => x + y, 0), 0) * (sc.shipsPerToken || 1);
        const btn = document.createElement('button');
        btn.className = 'scn';
        btn.innerHTML = `
          <span class="nm">${esc(sc.name)}</span>
          <span class="sc">${esc(sc.scale)}</span>
          <span class="ds">${esc(sc.desc)}</span>
          <span class="ft"><span class="a">아군 ${a.length}개 ${esc(sc.unitWord)} · ${formatNumber(ships(a))}척</span><br><span class="e">적군 ${e.length}개 ${esc(sc.unitWord)} · ${formatNumber(ships(e))}척</span></span>`;
        btn.addEventListener('click', () => this.app.start(sc.id));
        list.appendChild(btn);
      }
      const sl = $('stress-list');
      sl.innerHTML = '';
      this.stressFleet = this.stressFleet || SF.STRESS_FLEET_SIZES[0];
      const sizeBtns = [];
      const totalBtns = [];
      const relabel = () => {
        sizeBtns.forEach((b) => b.classList.toggle('active', Number(b.dataset.fs) === this.stressFleet));
        totalBtns.forEach((b) => {
          const n = Number(b.dataset.n);
          b.title = `양쪽 ${formatNumber(n / 2)}척씩, ${this.stressFleet}척 함대 ${Math.ceil(n / 2 / this.stressFleet)}개씩`;
        });
      };
      const lab1 = document.createElement('span');
      lab1.className = 'lab';
      lab1.textContent = '함대당';
      sl.appendChild(lab1);
      for (const fs of SF.STRESS_FLEET_SIZES) {
        const btn = document.createElement('button');
        btn.textContent = fs + '척';
        btn.dataset.fs = fs;
        btn.addEventListener('click', () => {
          this.stressFleet = fs;
          relabel();
        });
        sizeBtns.push(btn);
        sl.appendChild(btn);
      }
      const lab2 = document.createElement('span');
      lab2.className = 'lab';
      lab2.textContent = '전체';
      sl.appendChild(lab2);
      for (const n of SF.STRESS_SIZES) {
        const btn = document.createElement('button');
        btn.textContent = formatNumber(n) + '척';
        btn.dataset.n = n;
        btn.addEventListener('click', () => this.app.start(`stress-${n}-${this.stressFleet}`));
        totalBtns.push(btn);
        sl.appendChild(btn);
      }
      relabel();
    }

    // 조작법 화면의 진형 상성표
    buildMatchups() {
      const el = $('matchups');
      if (!el) return;
      const rows = [];
      for (const a of SF.FORMATION_ORDER) {
        for (const t of SF.FORMATION_ORDER) {
          const m = SF.matchup(a, t);
          if (m) rows.push(`<div class="mu"><b>${SF.FORMATIONS[a].name} → ${SF.FORMATIONS[t].name}</b><span>${esc(m.name)}: ${esc(m.text)} (정면 피해 ×${m.dmg}·사기 타격 ×${m.morale}${SF.matchupFlankText(m) ? `, ${SF.matchupFlankText(m)}` : ''})</span></div>`);
        }
      }
      el.innerHTML = rows.join('') + `<div class="note">아군 함대를 선택하고 적 함대에 마우스를 올리면 유불리가 보이고, 적 이름표에 ▲(유리)·▼(불리)가 붙습니다.</div>`;
    }

    // 조작법 화면의 함선 표현 범례
    buildLegend() {
      const el = $('legend');
      if (!el) return;
      const desc = {
        battleship: '느리고 단단함 · 사거리 10칸 · 한 방이 큼',
        cruiser: '균형형 · 사거리 8칸',
        destroyer: '빠르고 연사 · 사거리 6칸 · 우회·측면 공격용',
      };
      el.innerHTML =
        `<div class="note">확대하면 실루엣, 멀리서 보면 짧은 막대로 그립니다. 대규모 전투에서는 막대 하나가 여러 척을 뜻하며(<kbd>V</kbd>로 20·10·5척), 피해를 받으면 하나씩 사라집니다.</div>` +
        SF.CLASS_ORDER.map((c) => `<div class="lg">${shipIcon(c, '#5fb4ff', 11)}${stickIcon(c, '#5fb4ff', 11)}<b>${SF.SHIP_CLASSES[c].name}</b><span>${desc[c]}</span></div>`).join('') +
        `<div class="lg"><svg class="ship-ico" width="34" height="14" viewBox="-0.52 -0.21 1.04 0.42" aria-hidden="true"><circle cx="0" cy="0" r="0.19" fill="none" stroke="#5fb4ff" stroke-width="0.03"/><polygon points="0.12,0 -0.1,0.04 -0.1,-0.04" fill="#5fb4ff"/></svg><span></span><b>기함</b><span>고리 표시 · 격침되면 사기 −20, 지휘 지연 +1.5초</span></div>`;
    }

    bindButtons() {
      const app = this.app;
      this.el.speed.querySelectorAll('button').forEach((b) =>
        b.addEventListener('click', () => {
          const v = Number(b.dataset.speed);
          if (v === 0) app.togglePause();
          else app.setSpeed(v);
        }),
      );
      $('btn-help').addEventListener('click', () => this.toggleHelp());
      $('btn-density').addEventListener('click', () => app.cycleDensity());
      $('btn-help2').addEventListener('click', () => this.toggleHelp());
      $('btn-closehelp').addEventListener('click', () => this.toggleHelp(false));
      $('btn-menu').addEventListener('click', () => this.showMenu());
      $('btn-retry').addEventListener('click', () => app.start(app.scenarioId));
      $('btn-tomenu').addEventListener('click', () => this.showMenu());
      $('btn-review').addEventListener('click', () => this.el.result.classList.add('hidden'));
    }

    overlayOpen() {
      return !this.el.menu.classList.contains('hidden') || !this.el.help.classList.contains('hidden') || !this.el.result.classList.contains('hidden');
    }
    toggleHelp(force) {
      const h = this.el.help;
      const show = force === undefined ? h.classList.contains('hidden') : force;
      h.classList.toggle('hidden', !show);
    }
    closeTopOverlay() {
      if (!this.el.help.classList.contains('hidden')) {
        this.el.help.classList.add('hidden');
        return true;
      }
      if (!this.el.result.classList.contains('hidden')) {
        this.el.result.classList.add('hidden');
        return true;
      }
      if (!this.el.menu.classList.contains('hidden') && this.app.battle) {
        this.el.menu.classList.add('hidden');
        return true;
      }
      return false;
    }
    showMenu() {
      this.app.paused = true;
      this.el.menu.classList.remove('hidden');
      this.el.result.classList.add('hidden');
    }

    // ── 전투 시작 ───────────────────────────────────
    onBattleStart() {
      const b = this.app.battle;
      for (const id of ['topbar', 'log', 'detail', 'roster', 'minimap']) this.el[id].classList.remove('hidden');
      this.el.menu.classList.add('hidden');
      this.el.result.classList.add('hidden');
      this.el.scn.textContent = b.sc.name;
      this.el.scale.textContent = b.sc.scale;
      this.el.log.innerHTML = '';
      this.buildRoster();
      this.lastInfo = '';
      this.update();
    }

    buildRoster() {
      const b = this.app.battle;
      const r = this.el.roster;
      r.innerHTML = '';
      this.cards.clear();
      for (const f of b.fleets) {
        if (f.side !== 0) continue;
        const card = document.createElement('div');
        card.className = 'card';
        card.innerHTML = `
          <div class="top"><span>${esc(f.name)}</span><span class="f"></span></div>
          <div class="n"></div>
          <div class="bar hp"><div style="background:#5fb4ff"></div></div>
          <div class="bar mo"><div></div></div>
          <div class="st"></div>`;
        card.addEventListener('click', (e) => this.app.clickCard(f, e.shiftKey));
        card.addEventListener('dblclick', () => this.app.renderer.centerOn(f.x, f.y));
        r.appendChild(card);
        this.cards.set(f.id, {
          card,
          form: card.querySelector('.f'),
          n: card.querySelector('.n'),
          hp: card.querySelector('.hp > div'),
          mo: card.querySelector('.mo > div'),
          st: card.querySelector('.st'),
        });
      }
    }

    // 고정된 명령 버튼 + 갱신되는 정보 영역
    buildDetail() {
      const d = this.el.detail;
      // 패널은 화면 아래에 붙어 있으므로, 명령 버튼을 맨 아래에 두어야 위쪽 글의 길이가 바뀌어도 버튼이 움직이지 않는다.
      d.innerHTML = `<div class="info"></div>
        <div class="desc"></div>
        <div class="cmds">
          ${SF.FORMATION_ORDER.map((id) => `<button data-form="${id}">${SF.FORMATIONS[id].name}<small>${SF.FORMATIONS[id].key}</small></button>`).join('')}
          <button data-cmd="stop">정지<small>X</small></button>
          <button data-cmd="retreat">후퇴<small>R</small></button>
          <button data-cmd="stance" style="grid-column: span 2">자동 대응<small>H</small></button>
        </div>`;
      this.infoEl = d.querySelector('.info');
      this.cmdsEl = d.querySelector('.cmds');
      this.descEl = d.querySelector('.desc');
      this.stanceBtn = d.querySelector('[data-cmd="stance"]');
      const app = this.app;
      d.querySelectorAll('[data-form]').forEach((b) => {
        b.addEventListener('click', () => app.cmdFormation(b.dataset.form));
        b.addEventListener('mouseenter', () => {
          const fm = SF.FORMATIONS[b.dataset.form];
          this.hoverDesc = `${fm.name}: ${fm.desc}\n${SF.matchupSummary(fm.id)}`;
        });
        b.addEventListener('mouseleave', () => (this.hoverDesc = null));
      });
      const descs = {
        stop: '현재 명령을 취소하고 그 자리에 멈춘다.',
        retreat: '출발한 쪽 전장 가장자리로 철수한다. 도착하면 전장에서 빠진다(패배로 치지 않음).',
        stance: '자동 대응: 사각에서 적이 다가오면 잠시 후 스스로 선회. 방향 고정: 지정한 방향을 유지.',
      };
      d.querySelectorAll('[data-cmd]').forEach((b) => {
        const c = b.dataset.cmd;
        b.addEventListener('click', () => {
          if (c === 'stop') app.cmdStop();
          else if (c === 'retreat') app.cmdRetreat();
          else app.cmdToggleStance();
        });
        b.addEventListener('mouseenter', () => (this.hoverDesc = descs[c]));
        b.addEventListener('mouseleave', () => (this.hoverDesc = null));
      });
    }

    refresh() {
      this.timer = 0;
      this.update();
    }

    tick(dt) {
      this.timer -= dt;
      if (this.timer > 0) return;
      this.timer = 0.15;
      this.update();
    }

    update() {
      const app = this.app;
      const b = app.battle;
      if (!b) return;
      const per = b.perToken;

      // 상단 바
      let ally = 0;
      for (const f of b.fleets) if (f.side === 0 && !f.removed) ally += f.displayShips(per);
      // 상단 바는 양측 전체 규모를 그대로 보여 준다(보이지 않는 적 함대 포함)
      let enemy = 0;
      for (const f of b.fleets) if (f.side === 1 && !f.removed) enemy += f.displayShips(per);
      const pct = (cur, init) => (init ? Math.round((100 * cur) / init) : 0) + '%';
      this.el.ally.textContent = formatNumber(ally);
      this.el.enemy.textContent = formatNumber(enemy);
      $('tb-allypct').textContent = pct(ally, b.initialShips[0]);
      $('tb-enemypct').textContent = pct(enemy, b.initialShips[1]);
      this.el.allybar.style.width = (ally + enemy > 0 ? (100 * ally) / (ally + enemy) : 50) + '%';
      this.el.time.textContent = formatTime(b.time);
      // 전선 붕괴 카운트다운
      const col = $('tb-collapse');
      const R = SF.RULES;
      if (!b.over && b.collapseT[1] > 0) {
        col.textContent = `적 전선 붕괴 ${Math.ceil(R.collapseTime - b.collapseT[1])}초`;
        col.className = 'collapse good';
      } else if (!b.over && b.collapseT[0] > 0) {
        col.textContent = `아군 전선 붕괴 ${Math.ceil(R.collapseTime - b.collapseT[0])}초`;
        col.className = 'collapse bad';
      } else col.className = 'collapse hidden';
      const dens = $('btn-density');
      if (per > 1) {
        const K = app.renderer.marksPerToken(app);
        const txt = `막대 1개 = ${formatNumber(per / K)}척`;
        if (dens.textContent !== txt) dens.textContent = txt;
        dens.classList.remove('hidden');
      } else dens.classList.add('hidden');
      this.el.speed.querySelectorAll('button').forEach((bt) => {
        const v = Number(bt.dataset.speed);
        bt.classList.toggle('active', v === 0 ? app.paused : !app.paused && v === app.speed);
      });
      this.el.pause.classList.toggle('hidden', !app.paused || b.over || this.overlayOpen());

      // 함대 카드
      for (const f of b.fleets) {
        const c = this.cards.get(f.id);
        if (!c) continue;
        c.card.classList.toggle('sel', app.selection.has(f.id));
        c.card.classList.toggle('routing', f.routing && !f.removed);
        c.card.classList.toggle('gone', f.removed);
        c.form.textContent = f.removed ? '' : f.form().name;
        c.n.innerHTML = `<span>${formatNumber(f.displayShips(per))}척</span><span class="p">${f.remainingPct(per)}%</span>`;
        c.hp.style.width = 100 * f.strength() + '%';
        c.mo.style.width = Math.max(0, f.morale) + '%';
        c.mo.style.background = moraleColor(f.morale);
        c.st.textContent = f.statusText();
        c.st.className = 'st ' + statusClass(f);
      }

      // 상세 패널
      this.updateDetail();

      // 로그 퇴색
      const entries = this.el.log.children;
      for (const e of entries) {
        const age = b.time - Number(e.dataset.t);
        e.style.opacity = age > 20 ? 0.45 : 1;
      }
    }

    updateDetail() {
      const app = this.app;
      const b = app.battle;
      const per = b.perToken;
      const sel = app.selectedFleets();
      const insp = app.inspectId !== null ? b.fleetById(app.inspectId) : null;
      const d = this.el.detail;
      let html = '';
      let showCmds = false;

      if (sel.length === 1) {
        const f = sel[0];
        showCmds = true;
        const cc = f.classCounts();
        const total = f.tokenCount * per;
        html = `<h3>${esc(f.name)} <span class="status ${statusClass(f)}">${esc(f.statusText())}</span></h3>
          <div class="row"><span class="lbl">전력</span><span class="val">${formatNumber(f.displayShips(per))} / ${formatNumber(total)}척 · ${f.remainingPct(per)}%</span>
            <div class="bar"><div style="width:${100 * f.strength()}%;background:#5fb4ff"></div></div></div>
          <div class="row"><span class="lbl">사기</span><span class="val">${Math.max(0, Math.round(f.morale))} · ${moraleWord(f)}</span>
            <div class="bar"><div style="width:${Math.max(0, f.morale)}%;background:${moraleColor(f.morale)}"></div></div></div>
          <div class="meta">진형 <b>${f.form().name}</b>${f.reformTimer > 0 ? ` (재편 ${Math.round(f.reformProgress * 100)}%)` : ''}
            · 기함 <b>${f.flagshipLost ? '격침' : '건재'}</b> · 지휘 지연 <b>${f.commandDelay().toFixed(1)}초</b>${f.veteran ? ' · <b>정예</b>' : ''}<br>
            ${SF.CLASS_ORDER.filter((c) => cc[c].total).map((c) => `<span class="cls">${shipIcon(c, '#5fb4ff')}${SF.SHIP_CLASSES[c].name} <b>${cc[c].alive}</b>/${cc[c].total}</span>`).join(' ')}</div>`;
      } else if (sel.length > 1) {
        showCmds = true;
        const ships = sel.reduce((s, f) => s + f.displayShips(per), 0);
        html = `<h3>${sel.length}개 ${esc(b.sc.unitWord)} 선택 <span class="status">${formatNumber(ships)}척</span></h3>
          <div class="multi">${sel
            .map(
              (f) => `<div class="m"><span>${esc(f.name)} <small style="color:#7f93ad">${f.form().name}</small></span>
              <div class="bar"><div style="width:${100 * f.strength()}%;background:#5fb4ff"></div></div>
              <div class="bar"><div style="width:${Math.max(0, f.morale)}%;background:${moraleColor(f.morale)}"></div></div></div>`,
            )
            .join('')}</div>`;
      } else if (insp && !insp.removed) {
        const seen = insp.visible[0];
        const ls = insp.lastSeen[0];
        const n = seen ? insp.displayShips(per) : ls ? ls.count * per : 0;
        const form = seen ? insp.form().name : ls ? SF.FORMATIONS[ls.formation].name : '?';
        html = `<h3 style="color:#ff6a5a">${esc(insp.name)} <span class="status">${seen ? (insp.routing ? '패주' : '확인됨') : '접촉 상실'}</span></h3>
          <div class="meta">추정 전력 <b>${formatNumber(n)}척</b> · 진형 <b>${form}</b><br>
          적 함대는 공격 명령의 표적으로만 지정할 수 있습니다. 아군 함대를 선택한 뒤 우클릭하세요.</div>`;
      } else {
        html = `<h3>지휘</h3><div class="meta">함대를 클릭하거나 드래그해서 선택하세요.<br>
          <b>우클릭</b> 이동 · <b>우클릭 드래그</b> 이동+방향 · 적에게 <b>우클릭</b> 공격<br>
          <b>1~4</b> 진형 · <b>Space</b> 일시정지 · <b>F1</b> 조작법</div>`;
      }
      if (html !== this.lastInfo) {
        this.infoEl.innerHTML = html;
        this.lastInfo = html;
      }
      d.classList.toggle('enemy', !sel.length && !!insp);
      this.cmdsEl.style.display = showCmds ? '' : 'none';
      this.descEl.style.display = showCmds ? '' : 'none';
      if (showCmds) {
        const forms = new Set(sel.map((f) => f.formation));
        this.cmdsEl.querySelectorAll('[data-form]').forEach((bt) => bt.classList.toggle('active', forms.size === 1 && forms.has(bt.dataset.form)));
        const hold = sel.every((f) => f.stance === 'hold');
        this.stanceBtn.innerHTML = (hold ? '방향 고정' : '자동 대응') + '<small>H</small>';
        this.stanceBtn.classList.toggle('active', hold);
        const desc = this.hoverDesc || (sel.length === 1 ? `${sel[0].form().name}: ${sel[0].form().desc}\n${SF.matchupSummary(sel[0].formation)}` : '');
        if (this.descEl.textContent !== desc) this.descEl.textContent = desc;
      }
    }

    // 성능 표시창(app.perf의 측정값을 0.25초마다 표시)
    updatePerf(p) {
      const el = $('perf');
      const show = p.show && !!this.app.battle && this.el.menu.classList.contains('hidden');
      el.classList.toggle('hidden', !show);
      if (!show) return;
      const b = this.app.battle;
      const n = p.count;
      if (!n) return;
      const arr = [];
      for (let i = 0; i < n; i++) arr.push(p.intervals[(p.idx - 1 - i + 240) % 120]);
      const recent = arr.slice(0, 60);
      const avgMs = recent.reduce((a, c) => a + c, 0) / recent.length;
      const worstMs = Math.max(...arr);
      const drops = arr.filter((v) => v > 25).length;
      const fps = 1000 / avgMs;
      const low = 1000 / worstMs;
      const cls = (f) => (f >= 50 ? 'ok' : f >= 30 ? 'mid' : 'low');
      let ships = 0;
      let fleets = 0;
      for (const f of b.fleets) {
        if (f.removed) continue;
        fleets++;
        ships += f.aliveCount();
      }
      const pct = (v) => Math.min(100, (100 * v) / avgMs).toFixed(1) + '%';
      const speed = this.app.paused ? '정지' : this.app.speed + '×';
      el.innerHTML = `
        <div><span class="big ${cls(fps)}">${fps.toFixed(1)}</span> FPS 평균 · 최저 <span class="${cls(low)}">${low.toFixed(1)}</span> <span class="dim">(최근 2초)</span></div>
        <div>끊긴 프레임(25ms 초과) <b class="${drops ? (drops > 6 ? 'low' : 'mid') : 'ok'}">${drops}</b>회 / 최근 ${n}프레임</div>
        <div class="split"><i style="width:${pct(p.sim)};background:#ffc34d"></i><i style="width:${pct(p.render)};background:#5fb4ff"></i><i style="width:${pct(p.ui)};background:#6fe3a1"></i></div>
        <div><span style="color:#ffc34d">■</span> 시뮬 ${p.sim.toFixed(1)}ms <span class="dim">(${p.simStep.toFixed(2)}ms × ${p.steps.toFixed(1)}스텝)</span></div>
        <div><span style="color:#5fb4ff">■</span> 렌더 ${p.render.toFixed(1)}ms <span class="dim">(그리기 명령)</span> · <span style="color:#6fe3a1">■</span> HUD ${p.ui.toFixed(1)}ms</div>
        <div><span class="dim">■</span> 나머지 ${Math.max(0, avgMs - p.sim - p.render - p.ui).toFixed(1)}ms <span class="dim">(브라우저 래스터·합성 또는 화면 주기 대기) / 프레임 ${avgMs.toFixed(1)}ms</span></div>
        <div class="dim">함선 ${formatNumber(ships)} · 함대 ${fleets} · 빔 ${b.effects.beams.length} · 폭발 ${b.effects.booms.length} · ${speed}</div>
        ${performance.now() - p.behindAt < 2000 ? '<div class="low">⚠ 시뮬레이션이 실시간을 못 따라가 느리게 재생 중</div>' : ''}`;
    }

    addLog(entry) {
      const div = document.createElement('div');
      div.className = 'entry ' + entry.kind;
      div.dataset.t = entry.t;
      div.innerHTML = `<span class="t">${formatTime(entry.t)}</span>${esc(entry.text)}`;
      this.el.log.appendChild(div);
      while (this.el.log.children.length > 7) this.el.log.removeChild(this.el.log.firstChild);
    }

    showResult(winner) {
      const b = this.app.battle;
      const per = b.perToken;
      const t = $('result-title');
      t.textContent = winner === 0 ? '승리' : winner === 1 ? '패배' : '무승부';
      t.className = winner === 0 ? 'win' : winner === 1 ? 'lose' : '';
      const count = (side, reason) => b.fleets.filter((f) => f.side === side && f.removedReason === reason).length;
      const start = (side) => b.fleets.filter((f) => f.side === side).reduce((s, f) => s + f.tokenCount, 0) * per;
      const row = (label, a, e) => `<tr><td>${label}</td><td class="a">${a}</td><td class="e">${e}</td></tr>`;
      $('result-body').innerHTML = `
        <p style="color:#7f93ad;margin-top:0">${esc(b.sc.name)} · 전투 시간 ${formatTime(b.time)}</p>
        <table class="result-table">
          <tr><th></th><th class="a">아군</th><th class="e">적군</th></tr>
          ${row('참전 척수', formatNumber(start(0)), formatNumber(start(1)))}
          ${row('손실 척수', formatNumber(b.stats.lostShips[0]), formatNumber(b.stats.lostShips[1]))}
          ${row(`전멸한 ${b.sc.unitWord}`, count(0, 'destroyed'), count(1, 'destroyed'))}
          ${row('패주·이탈', count(0, 'routed'), count(1, 'routed'))}
          ${row('질서 있게 철수', count(0, 'withdrawn'), count(1, 'withdrawn'))}
          ${row('전선 붕괴로 전군 퇴각', b.fleets.filter((f) => f.side === 0 && f.endRetreat).length, b.fleets.filter((f) => f.side === 1 && f.endRetreat).length)}
        </table>`;
      this.el.result.classList.remove('hidden');
    }
  }

  SF.UI = UI;
})();
