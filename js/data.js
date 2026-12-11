// 게임 데이터: 함종, 진형, 지형, 시나리오.
// 수치 조정은 대부분 이 파일에서 한다. 거리 단위는 '칸(격자 1칸)', 시간 단위는 '초'.
var SF = (globalThis.SF = globalThis.SF || {});

(function () {
  // ── 함종 ─────────────────────────────────────────────
  // 기호 1개가 실제로 몇 척을 뜻하는지는 시나리오의 shipsPerToken이 정한다.
  SF.SHIP_CLASSES = {
    battleship: {
      id: 'battleship',
      name: '전함',
      hp: 100,
      range: 10,
      damage: 4.2,
      cooldown: 2.0,
      accuracy: 0.6,
      speed: 2.3,
      turnMul: 0.8,
      size: 1.0,
      priority: 3,
    },
    cruiser: {
      id: 'cruiser',
      name: '순양함',
      hp: 70,
      range: 8,
      damage: 2.6,
      cooldown: 1.4,
      accuracy: 0.66,
      speed: 2.9,
      turnMul: 1.0,
      size: 0.78,
      priority: 2,
    },
    destroyer: {
      id: 'destroyer',
      name: '구축함',
      hp: 45,
      range: 6,
      damage: 1.5,
      cooldown: 0.8,
      accuracy: 0.72,
      speed: 3.6,
      turnMul: 1.3,
      size: 0.6,
      priority: 1,
    },
  };
  SF.CLASS_ORDER = ['battleship', 'cruiser', 'destroyer'];

  // ── 진형 ─────────────────────────────────────────────
  // frontArc: 함선 뱃머리 기준 정면 사격 반각(도). 그 바깥 ~100°까지는 부포 사격(15%), 그 뒤는 사각.
  // radial: 방원진처럼 함선이 진형 바깥(방사) 방향을 향하는 진형.
  // sideMul/rearMul: 측면·후방에서 맞을 때 받는 피해·사기 타격 배율.
  SF.FORMATIONS = {
    line: {
      id: 'line',
      name: '횡대',
      key: '1',
      speed: 0.85,
      turn: 40,
      attack: 1.0,
      shock: 1.0,
      defense: 1.0,
      frontArc: 40,
      sideMul: 1.35,
      rearMul: 1.75,
      desc: '전열. 정면으로 포화를 집중한다. 측후방이 약하다.',
    },
    column: {
      id: 'column',
      name: '종대',
      key: '2',
      speed: 1.3,
      turn: 75,
      attack: 0.65,
      shock: 1.0,
      defense: 1.0,
      frontArc: 25,
      sideMul: 1.5,
      rearMul: 1.5,
      desc: '기동용. 빠르고 잘 돈다. 화력이 약하고 앞을 가로막히면 크게 당한다.',
    },
    wedge: {
      id: 'wedge',
      name: '쐐기진',
      key: '3',
      speed: 1.05,
      turn: 55,
      attack: 1.0,
      shock: 1.3,
      defense: 1.0,
      frontArc: 35,
      sideMul: 1.5,
      rearMul: 1.9,
      desc: '돌파용. 근거리 정면 돌격이 강하다. 측후방이 매우 약하다.',
    },
    circle: {
      id: 'circle',
      name: '방원진',
      key: '4',
      speed: 0.55,
      turn: 120,
      attack: 0.75,
      shock: 1.0,
      defense: 0.85,
      frontArc: 60, // 방원진은 함선마다 바깥(방사) 방향을 향하고 그 방향 ±60°로만 쏜다
      radial: true,
      sideMul: 1.0,
      rearMul: 1.0,
      antiShock: true, // 쐐기진 돌격 충격을 무력화
      desc: '방진. 사방을 경계해 측후방 약점이 없다. 한 방향으로는 1/3만 쏜다.',
    },
  };
  SF.FORMATION_ORDER = ['line', 'column', 'wedge', 'circle'];

  // ── 진형 상성 ─────────────────────────────────────────
  // SF.MATCHUPS[공격 측 진형][표적 진형] = 피해·사기 배율. 없는 조합은 1.0.
  // 가위바위보: 횡대 > 종대·방원진, 쐐기진 > 횡대, 방원진 > 쐐기진
  SF.MATCHUPS = {
    line: {
      column: { dmg: 1.3, morale: 1.3, name: 'T자 전법', short: 'T자', text: '횡대가 종대의 앞을 가로막아 일제 사격' },
      circle: { dmg: 1.35, morale: 1.2, name: '밀집 대형 포격', short: '포격', text: '밀집한 방진은 전열의 포격에 약하다' },
    },
    wedge: {
      line: { dmg: 1.3, morale: 1.5, name: '전열 돌파', short: '돌파', text: '쐐기 돌격이 얇은 전열을 파고든다' },
    },
    circle: {
      wedge: { dmg: 1.3, morale: 1.2, name: '방진 일제 사격', short: '방진', text: '돌격해 오는 쐐기를 방진이 사방에서 맞받아친다' },
    },
  };
  // 측후방에서 적용되는 상성 보너스를 사람이 읽을 문구로('+0.15' 등). 적용 안 되면 빈 문자열
  SF.matchupFlankText = function (mu) {
    const mode = SF.RULES.matchupFlankMode;
    const b = mu.dmg - 1;
    if (mode === 'halfAdd') return `측후방 +${(b / 2).toFixed(2)}`;
    if (mode === 'halfMul') return `측후방 ×${(1 + b / 2).toFixed(2)}`;
    if (mode === 'full') return `측후방 ×${mu.dmg}`;
    return '';
  };
  SF.matchup = function (attackerForm, targetForm) {
    const row = SF.MATCHUPS[attackerForm];
    return (row && row[targetForm]) || null;
  };
  // '강함: 종대(T자)·방원진(포격) / 약함: 쐐기진(돌파)' 같은 요약
  SF.matchupSummary = function (formId) {
    const strong = [];
    const weak = [];
    for (const other of SF.FORMATION_ORDER) {
      const a = SF.matchup(formId, other);
      if (a) strong.push(`${SF.FORMATIONS[other].name}(${a.short})`);
      const d = SF.matchup(other, formId);
      if (d) weak.push(`${SF.FORMATIONS[other].name}(${d.short})`);
    }
    return `강함: ${strong.join('·') || '없음'} / 약함: ${weak.join('·') || '없음'}`;
  };

  // ── 지형 ─────────────────────────────────────────────
  SF.TERRAIN = {
    EMPTY: 0,
    ASTEROID: 1, // 이동 감속, 안에 있는 함선은 덜 맞는다(엄폐)
    NEBULA: 2, // 탐지 거리 감소, 안에 있으면 가까이 와야 보인다(은폐)
    PLANET: 3, // 통과·사선 차단
  };
  SF.TERRAIN_INFO = {
    0: { name: '우주 공간', move: 1.0 },
    1: { name: '소행성대', move: 0.55, cover: 0.7 },
    2: { name: '성운', move: 0.8, sensorMul: 0.6, concealRange: 6, accuracyMul: 0.85 },
    3: { name: '행성', move: 0 },
  };

  // ── 전투 상수 ─────────────────────────────────────────
  SF.RULES = {
    sensorRange: 18,
    sideArcLimit: 100, // 부포 사격이 가능한 최대 각도(도)
    sideFireMul: 0.15, // 정면 호 밖(부포) 사격 효율
    offAxisPenalty: 2.0, // 표적 선정 시 뱃머리 축에서 벗어난 적을 덜 고르는 정도(클수록 정면만 노림)
    frontHitArc: 60, // 피격 판정: 정면 범위(도)
    rearHitArc: 120, // 이 각도보다 뒤면 후방
    // 진형 전환: 함선이 새 자리로 실제로 이동해야 끝난다
    reformMinTime: 1.5, // 최소 소요 시간(초)
    reformMaxTime: 45, // 안전장치: 이 시간이 지나면 강제로 완료
    reformDoneFrac: 0.9, // 이 비율 이상의 함선이 자리에 도착하면 완료
    slotTolerance: 0.35, // 자리 도착 판정 거리(칸)
    // 함선 개별 기동
    shipCatchUp: 1.15, // 자리로 따라붙을 때 낼 수 있는 최대 속도(자기 순항 속도 대비). 함대 속도도 이 안으로 제한
    shipTurn: 90, // 함선 선회 속도(도/초, moveMul 적용 전)
    // 방향에 따른 이동 속도: 함선·함대는 뱃머리 방향을 유지한 채 옆·뒤로도 움직일 수 있지만 느리다
    moveSideMul: 0.6, // 함대가 방향을 유지한 채 옆으로 갈 때
    moveBackMul: 0.4, // 함대가 방향을 유지한 채 뒤로 갈 때(후진)
    slotSideMul: 0.8, // 진형 안에서 함선이 자리를 잡으러 옆으로 움직일 때
    slotBackMul: 0.7, // 진형 안에서 함선이 뒤로 움직일 때
    // 진형 재편 때 함선-자리 배정: 이동 거리(칸²)를 최소로 하되, 무거운 함종은 앞줄·기함은 중앙을 선호
    reformClassWeight: 1.0,
    reformFlagWeight: 4,
    reformAssignMax: 160, // 이보다 큰 함대는 계산량 때문에 함종 순서 배정만
    reslotDelay: 0.5, // 함선 손실 후 자리 재배정 최소 간격(초)
    slotBudget: 1.2e6, // 스텝당 자리 배정 계산 예산(함선 수³ 합). 100척 함대 하나 ≈ 1e6
    baseCommandDelay: 0.6,
    flagshipLostDelay: 1.5,
    reactionDelay: 2.5, // 명령 없는 함대가 사각의 적에게 반응하기까지
    moraleRecover: 1.5, // 초당
    moraleRecoverAfter: 6, // 마지막 피격 후 회복 시작까지
    moraleWaver: 30,
    rallyAfter: 12,
    ghostLife: 25,
    // 전세 붕괴: 한쪽의 '싸울 수 있는 전력'이 상대의 이 비율 아래로 이 시간 동안 머물면 전군 퇴각 → 전투 종료.
    // 패주 중인 함대는 재집결할 수 있으므로 전력의 절반으로 친다(전력 20% 이하는 제외).
    // 측후방 공격 시 진형 상성 적용 방식: 'none'(정면만) | 'halfAdd'(절반을 측후방 배율에 더함) | 'halfMul'(절반을 곱함) | 'full'(그대로 곱함)
    matchupFlankMode: 'halfAdd',
    collapseRatio: 0.3,
    collapseTime: 15,
    // 전체 템포 조절 손잡이: 이동(속도·선회)과 전투(피해)를 각각 배율로 조정한다
    moveMul: 0.5, // 이동·선회 속도 배율 (v0.1의 절반)
    damageMul: 0.4, // 피해 배율 (v0.1의 0.8에서 절반으로: 소모 속도가 절반)
    // 공격 명령 시 접근 거리: 함선 중 이 비율 이상이 표적에 사거리가 닿을 때까지 다가간다
    engageCoverage: 0.8,
    engageCoverageResume: 0.6, // 멈춘 뒤에는 이 비율 아래로 떨어져야 다시 접근
  };

  // ── AI 전술 수치 ───────────────────────────────────────
  SF.AI_RULES = {
    think: 1.5, // 판단 주기(초)
    reserveMinGroup: 3, // 이 수 이상 함대가 있는 그룹은 1개를 예비대로 둔다
    reserveBack: 10, // 예비대 대기 위치: 전열 중심 뒤 몇 칸
    regroupMorale: 32, // 이 사기 아래면 전열 뒤로 물러나 재정비
    regroupResume: 60, // 이 사기(또는 회복 상한-3)까지 회복하면 복귀
    regroupBack: 14, // 재정비 위치: 전열 중심 뒤 몇 칸
    retreatStrength: 0.2, // 전력이 이 아래이고
    retreatMorale: 40, // 사기도 이 아래면 전장 이탈
    supportRange: 35, // 측후방을 맞는 아군을 도우러 갈 수 있는 거리
    supportTimeout: 20, // 지원 임무 최대 지속(초)
    exploitStrength: 0.35, // 예비대가 노리는 '무너지는 적'의 전력 기준
    exploitRange: 25,
    circlePenalty: 15, // 방원진 표적 기피 정도(거리 칸 환산)
    attackerBonus: 8, // 나를 쏘는 적 선호 정도
    flankerMorale: 50, // 우회 기동을 할 최소 사기
    flankAbortDmg: 0.03, // 최근 피해가 함대 내구의 이 비율을 넘으면 우회 중단
    flankAbortMorale: 55,
    squareVsWedgeRange: 14, // 적 쐐기진이 이 거리 안으로 오면 방원진으로 맞선다
    counterRange: 26, // 표적이 이 거리 안이면 상성에 맞는 진형으로 바꾼다
    breakthroughRange: 14, // 구축함 위주 함대가 적 횡대에 이 거리면 쐐기진으로 돌파
  };

  // ── 시나리오 ─────────────────────────────────────────
  // side 0 = 아군(플레이어), side 1 = 적군. heading 0 = 오른쪽.
  const E = 0; // 동쪽(오른쪽)을 향함
  const W = Math.PI; // 서쪽(왼쪽)을 향함
  const N = -Math.PI / 2; // 북쪽(위)을 향함
  const S = Math.PI / 2; // 남쪽(아래)을 향함

  function comp(bb, ca, dd) {
    return { battleship: bb, cruiser: ca, destroyer: dd };
  }

  SF.SCENARIOS = [
    {
      id: 'encounter',
      name: '조우전',
      scale: '소규모 · 1척씩 표시',
      desc: '전대 3개씩 맞붙는 짧은 교전. 함선 한 척 한 척이 실루엣으로 보이는 건담·스타워즈 규모로 조작을 익혀 보세요.',
      mapW: 60,
      mapH: 38,
      seed: 11,
      shipsPerToken: 1,
      unitWord: '전대',
      terrain: [
        { type: 'nebula', x: 30, y: 8, r: 7 },
        { type: 'asteroid', x: 28, y: 29, r: 6 },
        { type: 'planet', x: 33, y: 19, r: 2.2 },
      ],
      fleets: [
        { side: 0, name: '제1전대', x: 9, y: 13, heading: E, comp: comp(2, 3, 3), morale: 85 },
        { side: 0, name: '제2전대', x: 9, y: 21, heading: E, comp: comp(1, 3, 3), morale: 85 },
        { side: 0, name: '제3전대', x: 9, y: 29, heading: E, comp: comp(0, 2, 5), morale: 90, veteran: true },
        { side: 1, name: '적 제1전대', x: 51, y: 12, heading: W, comp: comp(2, 3, 3), morale: 80 },
        { side: 1, name: '적 제2전대', x: 51, y: 20, heading: W, comp: comp(2, 2, 3), morale: 80 },
        { side: 1, name: '적 제3전대', x: 51, y: 28, heading: W, comp: comp(0, 3, 4), morale: 80 },
      ],
    },
    {
      id: 'pitched',
      name: '정면 회전',
      scale: '대규모 · 함대당 1,600척',
      desc: '양군 5개 함대, 1만 6천 척이 맞서는 라인배틀. 소행성대와 성운을 끼고 진형과 측면 공격으로 적 전열을 무너뜨리세요.',
      mapW: 96,
      mapH: 60,
      seed: 23,
      shipsPerToken: 100,
      unitWord: '함대',
      terrain: [
        { type: 'asteroid', x: 46, y: 11, r: 9 },
        { type: 'nebula', x: 52, y: 49, r: 10 },
        { type: 'planet', x: 70, y: 30, r: 3 },
        { type: 'asteroid', x: 30, y: 56, r: 4 },
      ],
      fleets: [
        { side: 0, name: '제1함대', x: 14, y: 9, heading: E, comp: comp(4, 6, 6), morale: 85 },
        { side: 0, name: '제2함대', x: 14, y: 19.5, heading: E, comp: comp(5, 6, 5), morale: 85 },
        { side: 0, name: '제3함대', x: 12, y: 30, heading: E, comp: comp(6, 6, 4), morale: 90, veteran: true },
        { side: 0, name: '제4함대', x: 14, y: 40.5, heading: E, comp: comp(4, 6, 6), morale: 80 },
        { side: 0, name: '제5함대', x: 14, y: 51, heading: E, comp: comp(1, 5, 10), morale: 85 },
        { side: 1, name: '적 제1함대', x: 82, y: 9, heading: W, comp: comp(5, 6, 5), morale: 85 },
        { side: 1, name: '적 제2함대', x: 82, y: 19.5, heading: W, comp: comp(4, 6, 6), morale: 80 },
        { side: 1, name: '적 제3함대', x: 84, y: 30, heading: W, comp: comp(6, 6, 4), morale: 85 },
        { side: 1, name: '적 제4함대', x: 82, y: 40.5, heading: W, comp: comp(4, 6, 6), morale: 80 },
        { side: 1, name: '적 제5함대', x: 82, y: 51, heading: W, comp: comp(2, 5, 9), morale: 80 },
      ],
    },
    {
      id: 'breakout',
      name: '각개격파',
      scale: '대규모 · 함대당 1,100~1,600척',
      desc: '수적 열세인 아군 4개 함대를 적 6개 함대가 세 방향에서 포위하려 한다. 적이 합류하기 전에 하나씩 격파하라.',
      mapW: 110,
      mapH: 70,
      seed: 37,
      shipsPerToken: 100,
      unitWord: '함대',
      terrain: [
        { type: 'nebula', x: 62, y: 22, r: 9 },
        { type: 'asteroid', x: 64, y: 50, r: 8 },
        { type: 'planet', x: 26, y: 18, r: 3.5 },
        { type: 'asteroid', x: 88, y: 64, r: 6 },
        { type: 'nebula', x: 18, y: 58, r: 7 },
      ],
      fleets: [
        { side: 0, name: '제1함대', x: 38, y: 26, heading: E, comp: comp(5, 6, 5), morale: 90, veteran: true },
        { side: 0, name: '제2함대', x: 38, y: 37, heading: E, comp: comp(4, 6, 6), morale: 90 },
        { side: 0, name: '제3함대', x: 29, y: 31, heading: E, comp: comp(6, 6, 4), morale: 90 },
        { side: 0, name: '제4함대', x: 29, y: 42, heading: E, comp: comp(1, 5, 10), morale: 90, veteran: true },
        { side: 1, name: '적 북부 제1함대', x: 66, y: 5, heading: S, comp: comp(4, 4, 3), morale: 75, group: 'north' },
        { side: 1, name: '적 북부 제2함대', x: 78, y: 5, heading: S, comp: comp(3, 4, 4), morale: 75, group: 'north' },
        { side: 1, name: '적 동부 제1함대', x: 104, y: 29, heading: W, comp: comp(4, 4, 4), morale: 75, group: 'east' },
        { side: 1, name: '적 동부 제2함대', x: 104, y: 41, heading: W, comp: comp(3, 5, 4), morale: 75, group: 'east' },
        { side: 1, name: '적 남부 제1함대', x: 44, y: 65, heading: N, comp: comp(4, 4, 3), morale: 75, group: 'south' },
        { side: 1, name: '적 남부 제2함대', x: 56, y: 65, heading: N, comp: comp(2, 5, 5), morale: 75, group: 'south' },
      ],
    },
  ];

  // ── 성능 시험(관전) 시나리오 생성기 ─────────────────────
  // total: 양쪽 합계 척수(기호 1개 = 1척). fleetSize: 함대 하나의 함선 수.
  // 함대는 세로 줄로 세우고, 함대 크기에 맞춰 간격과 맵 크기를 정한다.
  SF.STRESS_SIZES = [200, 500, 1000, 2000, 4000];
  SF.STRESS_FLEET_SIZES = [20, 50, 100];
  SF.makeStressScenario = function (total, fleetSize) {
    fleetSize = Math.max(4, Math.round(fleetSize || 20));
    const perSide = Math.max(fleetSize, Math.round(total / 2));
    const nFleets = Math.ceil(perSide / fleetSize);
    // 횡대 기준 정면 폭·깊이
    const slots = SF.formationSlots('line', fleetSize);
    let w = 0;
    let dpt = 0;
    for (const s of slots) {
      w = Math.max(w, Math.abs(s.fy) * 2);
      dpt = Math.max(dpt, Math.abs(s.fx) * 2);
    }
    const rowGap = Math.max(11, w + 3);
    const colGap = Math.max(9, dpt + 6);
    const perCol = Math.min(nFleets, Math.max(1, Math.floor(92 / rowGap)));
    const cols = Math.ceil(nFleets / perCol);
    const mapH = Math.max(40, Math.ceil(perCol * rowGap + 12));
    const depth = (cols - 1) * colGap;
    const edge = 6 + dpt;
    const mapW = Math.round(2 * (edge + depth) + 46);
    const y0 = (mapH - perCol * rowGap) / 2 + rowGap / 2;
    const fleets = [];
    for (let side = 0; side < 2; side++) {
      let left = perSide;
      for (let i = 0; i < nFleets; i++) {
        const n = Math.min(fleetSize, left);
        left -= n;
        const col = Math.floor(i / perCol);
        const row = i % perCol;
        const bb = Math.round(n * 0.25);
        const ca = Math.round(n * 0.35);
        fleets.push({
          side,
          name: (side ? '적 ' : '') + (i + 1) + '함대',
          x: side === 0 ? edge + depth - col * colGap : mapW - edge - depth + col * colGap,
          y: y0 + row * rowGap,
          heading: side === 0 ? E : W,
          comp: comp(bb, ca, n - bb - ca),
          morale: 80,
          group: 'c' + col,
        });
      }
    }
    return {
      id: 'stress-' + total + '-' + fleetSize,
      name: `성능 시험 ${total.toLocaleString('ko-KR')}척 · 함대당 ${fleetSize}척`,
      scale: '관전 · 1척씩 표시',
      desc: '양쪽 모두 AI가 지휘합니다.',
      mapW,
      mapH,
      seed: 77,
      shipsPerToken: 1,
      unitWord: '함대',
      spectate: true,
      terrain: [
        { type: 'asteroid', x: mapW / 2, y: mapH * 0.22, r: Math.max(5, mapH * 0.12) },
        { type: 'nebula', x: mapW / 2, y: mapH * 0.78, r: Math.max(5, mapH * 0.13) },
        { type: 'planet', x: mapW / 2, y: mapH / 2, r: 3 },
      ],
      fleets,
    };
  };
})();
