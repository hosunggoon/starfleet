#!/usr/bin/env node
// 헤드리스 검증: 브라우저 없이 시뮬레이션 코드를 로드해 기본 규칙과 AI 대 AI 전투를 돌린다.
// 사용법: node tools/sim-test.js [--quick]
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SIM_FILES = ['util.js', 'data.js', 'map.js', 'fleet.js', 'battle.js', 'ai.js'];

function loadSF() {
  const ctx = { console, Math, Date };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of SIM_FILES) {
    const code = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
    vm.runInContext(code, ctx, { filename: f });
  }
  return ctx.SF;
}

let failures = 0;
function check(cond, msg) {
  if (cond) console.log('  ✓ ' + msg);
  else {
    console.log('  ✗ ' + msg);
    failures++;
  }
}

const SF = loadSF();
const quick = process.argv.includes('--quick');

console.log('[진형 슬롯]');
for (const id of SF.FORMATION_ORDER) {
  for (const n of [1, 5, 8, 16]) {
    const slots = SF.formationSlots(id, n);
    const uniq = new Set(slots.map((s) => s.fx.toFixed(2) + ',' + s.fy.toFixed(2)));
    if (slots.length !== n || uniq.size !== n) check(false, `${id} n=${n}: 슬롯 ${slots.length}개, 고유 ${uniq.size}개`);
  }
}
check(true, '모든 진형이 함선 수만큼 겹치지 않는 슬롯을 만든다');

console.log('[경로 탐색]');
{
  const sc = SF.SCENARIOS.find((s) => s.id === 'encounter');
  const map = SF.GameMap.fromScenario(sc);
  const p = sc.terrain.find((t) => t.type === 'planet');
  const pathPts = map.findPath(p.x - 8, p.y, p.x + 8, p.y);
  let blocked = false;
  let px = p.x - 8;
  let py = p.y;
  for (const w of pathPts) {
    if (!map.navLineClear(px, py, w.x, w.y)) blocked = true;
    px = w.x;
    py = w.y;
  }
  check(pathPts.length >= 2 && !blocked, `행성을 돌아가는 경로(${pathPts.length}개 지점), 막힌 구간 없음`);
  check(!map.losClear(p.x - 5, p.y, p.x + 5, p.y), '행성은 사선을 가린다');
}

console.log('[측후방 피해 배율]');
{
  // 같은 공격을 정면/측면/후방에서 했을 때 피해 비교
  const sc = {
    id: 't',
    mapW: 40,
    mapH: 40,
    seed: 1,
    shipsPerToken: 1,
    terrain: [],
    fleets: [
      { side: 0, name: 'A', x: 20, y: 20, heading: 0, comp: { battleship: 0, cruiser: 6, destroyer: 0 }, morale: 90 },
      { side: 1, name: 'B', x: 27, y: 20, heading: Math.PI, comp: { battleship: 0, cruiser: 6, destroyer: 0 }, morale: 90 },
    ],
  };
  const results = {};
  for (const [label, heading] of [
    ['정면', Math.PI],
    ['측면', Math.PI / 2],
    ['후방', 0],
  ]) {
    let total = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const b = new SF.Battle(sc, { seed, noEnemyAI: true });
      const B = b.fleets[1];
      B.heading = heading;
      B.desiredHeading = heading;
      B.stance = 'hold';
      for (const s of B.ships) s.cd = 999; // B는 쏘지 않는다
      const before = B.hpTotal();
      for (let i = 0; i < 300; i++) b.step(1 / 30);
      total += before - B.hpTotal();
    }
    results[label] = total / 20;
  }
  console.log('    10초간 평균 피해:', Object.entries(results).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', '));
  check(results['측면'] > results['정면'] * 1.15 && results['후방'] > results['측면'], '정면 < 측면 < 후방 순으로 피해가 커진다');
}

console.log('[방원진(방진)]');
{
  // 같은 위치에서 정면의 적에게 10초 동안 주는 피해: 횡대 vs 방원진
  const mk = (formation) => ({
    id: 't2',
    mapW: 40,
    mapH: 40,
    seed: 2,
    shipsPerToken: 1,
    terrain: [],
    fleets: [
      { side: 0, name: 'A', x: 20, y: 20, heading: 0, comp: { battleship: 0, cruiser: 16, destroyer: 0 }, morale: 90, formation },
      { side: 1, name: 'B', x: 27, y: 20, heading: Math.PI, comp: { battleship: 0, cruiser: 16, destroyer: 0 }, morale: 90 },
    ],
  });
  const out = {};
  for (const form of ['line', 'circle']) {
    let total = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const b = new SF.Battle(mk(form), { seed, noEnemyAI: true });
      const [A, B] = b.fleets;
      A.stance = 'hold';
      B.stance = 'hold';
      for (const s of B.ships) s.cd = 999;
      for (let i = 0; i < 90; i++) b.step(1 / 30); // 방원진 함선이 바깥을 향할 시간
      const before = B.hpTotal();
      for (let i = 0; i < 300; i++) b.step(1 / 30);
      total += before - B.hpTotal();
    }
    out[form] = total / 10;
  }
  console.log(`    정면의 적에게 10초간 준 피해: 횡대 ${out.line.toFixed(1)}, 방원진 ${out.circle.toFixed(1)}`);
  check(out.circle < out.line * 0.5, '방원진은 한쪽 적에게 횡대의 절반도 못 쏜다(바깥 방향만 사격)');
}

console.log('[AI 대 AI 전투]');
const runs = quick ? 1 : 3;
for (const sc of SF.SCENARIOS) {
  for (let r = 0; r < runs; r++) {
    const seed = (sc.seed || 1) + r * 101;
    let b;
    let err = null;
    let msgs = 0;
    const t0 = Date.now();
    try {
      b = new SF.Battle(sc, { aiPlayer: true, seed });
      b.on((type) => {
        if (type === 'log') msgs++;
      });
      const limit = 20 * 60;
      while (!b.over && b.time < limit) b.step(1 / 30);
    } catch (e) {
      err = e;
    }
    const ms = Date.now() - t0;
    if (err) {
      check(false, `${sc.name} #${r + 1}: 예외 ${err.stack}`);
      continue;
    }
    const nan = b.fleets.some((f) => !isFinite(f.x) || !isFinite(f.y) || !isFinite(f.heading) || !isFinite(f.morale));
    const summary = b.fleets
      .map((f) => `${f.side ? 'R' : 'B'}:${f.aliveCount()}/${f.tokenCount}${f.removedReason ? '(' + f.removedReason + ')' : f.routing ? '(패주)' : ''}`)
      .join(' ');
    console.log(`    ${sc.name} #${r + 1}: ${b.over ? (b.winner === 0 ? '청군 승' : b.winner === 1 ? '적군 승' : '무승부') : '시간 초과'} ${SF.util.formatTime(b.time)} · 로그 ${msgs}건 · ${ms}ms`);
    console.log(`      ${summary}`);
    check(!nan, `${sc.name} #${r + 1}: 좌표·사기 값이 모두 유한하다`);
    check(b.over, `${sc.name} #${r + 1}: 20분 안에 결판이 난다`);
    check(b.stats.lostTokens[0] + b.stats.lostTokens[1] > 0, `${sc.name} #${r + 1}: 실제로 교전이 벌어진다`);
  }
}

console.log(failures ? `\n실패 ${failures}건` : '\n모든 검사 통과');
process.exit(failures ? 1 : 0);
