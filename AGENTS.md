# 작업 안내 (사람·AI 공통)

- 문서·주석·UI 문구는 한국어로 씁니다.
- 빌드 단계가 없습니다. 모든 스크립트는 `<script src>`로 순서대로 로드되는 일반 스크립트이며 전역 `SF` 네임스페이스를 공유합니다(ES 모듈을 쓰지 않는 이유: `index.html` 더블클릭 실행 유지).
- 시뮬레이션 계층(`util`, `data`, `map`, `fleet`, `battle`, `ai`)에서는 DOM·`window`를 쓰지 않습니다. Node에서 그대로 돌아가야 합니다.
- 밸런스 수치는 `js/data.js`에 모읍니다. 코드에 숫자를 흩뿌리지 않습니다.
- 스크립트 파일을 추가하면 `index.html`의 로드 순서와(시뮬레이션 계층이면) `tools/sim-test.js`의 `SIM_FILES`도 함께 고칩니다.
- 규칙이나 수치를 바꾸면 `node tools/sim-test.js`를 돌리고, 바뀐 규칙은 `docs/DESIGN.md`에 반영합니다.
- 성능에 영향을 주는 변경(렌더링·시뮬레이션 루프)은 `node tools/bench.js`와 브라우저 성능 시험(`?stress=2000`, `P`)으로 전후를 비교하고, 결과는 환경과 함께 `docs/PERFORMANCE.md`에 남깁니다.
