// 공통 수학·난수 도구. DOM에 의존하지 않는다(헤드리스 시뮬레이션에서도 로드됨).
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function dist(ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function dist2(ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    return dx * dx + dy * dy;
  }
  // 각도를 (-PI, PI] 범위로 정규화
  function wrapAngle(a) {
    a = a % TAU;
    if (a <= -Math.PI) a += TAU;
    else if (a > Math.PI) a -= TAU;
    return a;
  }
  // b에서 a로 가는 최소 회전각
  function angleDiff(a, b) {
    return wrapAngle(a - b);
  }
  function angleTo(ax, ay, bx, by) {
    return Math.atan2(by - ay, bx - ax);
  }

  // 시드 고정 난수(mulberry32) — 시나리오 지형과 테스트 재현성 확보용
  function makeRng(seed) {
    let s = seed >>> 0;
    const rng = function () {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    rng.range = (lo, hi) => lo + (hi - lo) * rng();
    rng.int = (lo, hi) => Math.floor(lo + (hi - lo + 1) * rng());
    rng.pick = (arr) => arr[Math.floor(rng() * arr.length)];
    return rng;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  function formatNumber(n) {
    return Math.round(n).toLocaleString('ko-KR');
  }

  SF.util = {
    TAU,
    DEG,
    clamp,
    lerp,
    dist,
    dist2,
    wrapAngle,
    angleDiff,
    angleTo,
    makeRng,
    formatTime,
    formatNumber,
  };
})();
