#!/usr/bin/env node
// 시뮬레이션 단독 성능 측정(렌더링 제외). 성능 시험 시나리오를 AI 대 AI로 돌리며 스텝당 시간을 잰다.
// 사용법: node tools/bench.js [척수[:함대당척수] ...]   예) node tools/bench.js 500 2000:50
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { performance } = require('perf_hooks');

const ROOT = path.join(__dirname, '..');
const SIM_FILES = ['util.js', 'data.js', 'map.js', 'fleet.js', 'battle.js', 'ai.js'];
const ctx = { console, Math, Date };
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of SIM_FILES) vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), ctx, { filename: f });
const SF = ctx.SF;

const DT = 1 / 30;
const args = process.argv.slice(2);
const list = args.length ? args : SF.STRESS_SIZES.map(String);

console.log('척수:함대당 | 평균 ms/스텝 | 교전 절정 5초 평균 | 최악 1스텝 | 1배속 CPU 점유 | 4배속 CPU 점유 | 전투 시간');
console.log('-----------|-------------|-------------------|-----------|---------------|---------------|---------');
for (const arg of list) {
  const [total, size] = String(arg).split(':').map(Number);
  const fs = size || 20;
  const sc = SF.makeStressScenario(total, fs);
  const b = new SF.Battle(sc, { aiPlayer: true });
  const win = [];
  let sum = 0;
  let n = 0;
  let worst = 0;
  let peak = 0;
  while (!b.over && b.time < 300) {
    const t0 = performance.now();
    b.step(DT);
    const ms = performance.now() - t0;
    sum += ms;
    n++;
    if (n > 30) worst = Math.max(worst, ms); // 처음 1초(JIT 예열) 제외
    win.push(ms);
    if (win.length > 150) win.shift();
    if (win.length === 150) peak = Math.max(peak, win.reduce((a, c) => a + c, 0) / 150);
  }
  const avg = sum / n;
  const pct = (ms, speed) => ((ms * 30 * speed) / 10).toFixed(0) + '%';
  console.log(
    `${(total + ':' + fs).padStart(10)} | ${avg.toFixed(2).padStart(11)} | ${peak.toFixed(2).padStart(17)} | ${worst.toFixed(1).padStart(9)} | ${pct(peak, 1).padStart(13)} | ${pct(peak, 4).padStart(13)} | ${SF.util.formatTime(b.time)}${b.over ? '' : ' (중단)'}`,
  );
}
console.log('\nCPU 점유 = 교전 절정 구간 기준, 시뮬레이션이 한 코어 시간의 몇 %를 쓰는지. 100%를 넘으면 실시간을 못 따라간다.');
