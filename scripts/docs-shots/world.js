'use strict';
// The demo world of the documentation screenshots: a small invented Node project (shop-cart) and what the fake models do in it,
// in Korean and in English (world('ko') / world('en')). The English world is the Korean one put into English, sentence by
// sentence, so the documents describe the same thing in both editions. Everything here is made up. Nothing is read from this
// PC's own records.
//   const W = world('en');  W.REQ (the requests seed() sends), W.scenarios(project), W.writeProject(project),
//   W.D (names the seeding gives and the texts the shots look for), W.lang
const fs = require('fs'), path = require('path');

// ---------------------------------------------------------------- Korean ----------------------------------------------------------------
function korean() {
  const CART_V1 = `// 장바구니 합계 계산
function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price, 0);
}

function applyCoupon(total, coupon) {
  if (!coupon) return total;
  if (coupon.type === 'percent') return total - total * coupon.value / 100;
  return total - coupon.value;
}

function total(items, coupon) {
  return applyCoupon(subtotal(items), coupon);
}

module.exports = { subtotal, applyCoupon, total };
`;

  const TEST_V1 = `const test = require('node:test');
const assert = require('node:assert');
const { subtotal, total } = require('../src/cart');

const items = [
  { name: '머그컵', price: 8000, qty: 2 },
  { name: '원두 200g', price: 12500, qty: 1 }
];

test('수량을 곱해 소계를 낸다', () => {
  assert.strictEqual(subtotal(items), 28500);
});

test('정률 쿠폰 10%', () => {
  assert.strictEqual(total(items, { type: 'percent', value: 10 }), 25650);
});
`;

  const TEST_FAIL = `▶ 수량을 곱해 소계를 낸다
  ✖ 수량을 곱해 소계를 낸다 (1.2ms)
    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

    20500 !== 28500

▶ 정률 쿠폰 10%
  ✖ 정률 쿠폰 10% (0.4ms)
    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

    18450 !== 25650

ℹ tests 2
ℹ pass 0
ℹ fail 2`;
  const TEST_PASS = `✔ 수량을 곱해 소계를 낸다 (0.9ms)
✔ 정률 쿠폰 10% (0.3ms)
ℹ tests 2
ℹ pass 2
ℹ fail 0
ℹ duration_ms 48.1`;
  const TEST_PASS5 = `✔ 수량을 곱해 소계를 낸다 (0.8ms)
✔ 정률 쿠폰 10% (0.3ms)
✔ 정액 쿠폰은 합계에서 뺀다 (0.2ms)
✔ 쿠폰이 합계보다 크면 0원 (0.2ms)
✔ 쿠폰이 없으면 그대로 (0.1ms)
ℹ tests 5
ℹ pass 5
ℹ fail 0
ℹ duration_ms 52.7`;

  const COUPON_TEST = `const test = require('node:test');
const assert = require('node:assert');
const { applyCoupon } = require('../src/cart');

test('정액 쿠폰은 합계에서 뺀다', () => {
  assert.strictEqual(applyCoupon(30000, { type: 'amount', value: 5000 }), 25000);
});

test('쿠폰이 합계보다 크면 0원', () => {
  assert.strictEqual(applyCoupon(3000, { type: 'amount', value: 5000 }), 0);
});

test('쿠폰이 없으면 그대로', () => {
  assert.strictEqual(applyCoupon(30000, null), 30000);
});
`;

  return {
    CART_V1, TEST_V1, TEST_FAIL, TEST_PASS, TEST_PASS5, COUPON_TEST,
    README: '# shop-cart\n\n작은 쇼핑몰의 장바구니 계산 모듈입니다.\n',
    // a design note of the project, opened in the side pane's Markdown preview (heading, list, table, code, a link to a file)
    ROUNDING_MD: '# 금액 반올림 정책\n\n`total()`이 마지막에 **한 번만** 반올림합니다. 계산은 [src/cart.js](../src/cart.js)에 있습니다.\n\n## 규칙\n\n- 상품별 금액은 반올림하지 않습니다.\n- 결제 SDK에는 정수 원 단위로 넘깁니다.\n- 반올림 방식은 사사오입입니다.\n\n| 경우 | 합계 | 결제 금액 |\n|---|---:|---:|\n| 정률 쿠폰 10% | 25650.5 | 25651 |\n| 쿠폰 없음 | 28500 | 28500 |\n\n## 예\n\n```js\nconst amount = Math.round(total(items, coupon));\n```\n',
    DEPLOY: `const target = process.argv[2];\nif (!process.env.STAGING_TOKEN) { console.error('STAGING_TOKEN 이 없습니다'); process.exit(1); }\nconsole.log('deploy to', target);\n`,
    REQ: {
      fix: '장바구니 합계가 수량을 반영하지 않는 것 같아요. 원인을 찾아서 고쳐 주세요.',
      coupon: '할인 쿠폰 계산에도 테스트를 추가해 주세요. 쿠폰이 합계보다 크면 0원이 되게 해 주세요.',
      review: 'Codex에게 이번 변경을 검토받고 결과를 정리해 주세요.',
      directReview: '결제 직전에 한 번만 반올림해도 될까요?',
      rounding: '금액 반올림을 어디에서 하는 게 좋을지 각자 의견을 주세요. 코드는 고치지 마세요.',
      rounding2: '그럼 결제 직전에 정수 원 단위로 한 번만 반올림하는 쪽으로 정리해 주세요.',
      readme: 'README에 설치 방법과 테스트 실행 방법을 정리해 주세요.',
      readme2: '설치 절에 Node 24 이상이 필요하다고 덧붙여 주세요.',
      outdated: '결제 모듈 의존성 중에 오래된 것이 있는지 확인해 주세요.',
      deploy: '스테이징 서버에 배포 스크립트를 실행해 주세요.',
      csv: '주문 내역을 CSV로 내보내는 기능 초안을 만들어 주세요.',
      csvStop: '주문 내역 CSV에서 쉼표가 들어간 값을 따옴표로 감싸 주세요.',
      old: '예전 실험용 메모를 정리해 주세요.',
      coverage: '전체 테스트를 돌리고 커버리지 리포트를 만들어 주세요.',
      setting: '새 세션 기준을 40만 토큰으로 바꿔 주세요.',
      merge: '분기에서 고친 쿠폰 계산을 프로젝트 폴더에 합쳐 주세요.',
      running: '결제 실패 시 재시도 로직을 검토해 주세요.',
      changelog: '문서 폴더에 변경 기록(CHANGELOG.md)을 만들어 주세요. 최근 커밋을 참고해 주세요.',
      manySteps: '장바구니 예제 파일 500개를 확인하고 테스트를 실행해 주세요.',
      changelog2: 'README를 고치는 대화에 변경 기록을 만들었다고 알려 주세요.',
      // the side pane's terminal shots (taken last: these turns are added to 「장바구니 합계 버그 수정」 and 「README 설치 안내」)
      termAsk: '고친 내용을 원격 저장소에 올려 주세요.',
      termOut: '테스트를 돌려서 README의 테스트 절에 적힌 대로 실행되는지 확인해 주세요.',
      // a Claude subagent (taken late too: this turn is added to 「장바구니 합계 버그 수정」)
      agents: '테스트가 없는 함수가 있는지 하위 에이전트로 찾아봐 주세요.'
    },
    // the demo site the side pane's browser tab opens (capture.js serves it on localhost; world() builds the page)
    SITE: { lang: 'ko', title: '장바구니 · shop-cart', products: '상품', cart: '장바구니', badge: '개발 서버', heading: '장바구니', count: '상품 3개',
      items: [['머그컵', '화이트 · 350ml'], ['원두 200g', '콜롬비아 · 홀빈']], won: n => n.toLocaleString('ko-KR') + '원',
      subtotal: '소계', coupon: '쿠폰 WELCOME10 (10%)', ship: '배송비', free: '무료', total: '결제 금액', pay: '결제하기',
      note: '금액은 결제 직전에 원 단위로 한 번만 반올림합니다.' },
    AREAS: ['장바구니', '쿠폰', '결제', '배송비', '주문 내역', '문서', '테스트', '빌드'],
    VERBS: ['합계 계산 정리', '경계값 테스트 추가', '오류 문구 다듬기', '설정 값 분리', '중복 코드 정리', '입력 검사 추가'],
    S: {
      fix: {
        think: '합계 계산은 src/cart.js의 subtotal에서 하고 있을 것이다. 먼저 테스트를 돌려 실제로 틀리는지 확인한다.',
        test: '테스트 실행', retest: '테스트 다시 실행',
        say: '원인을 찾았습니다. subtotal이 가격만 더하고 수량(qty)을 곱하지 않습니다. 고친 뒤 다시 테스트하겠습니다.',
        answer: '원인은 `src/cart.js`의 `subtotal`이 **가격만 더하고 수량을 곱하지 않은 것**이었습니다.\n\n- 고친 곳: `sum + item.price` → `sum + item.price * (item.qty ?? 1)`\n- 수량이 없는 상품은 1개로 계산합니다.\n- `npm test` 2개 모두 통과했습니다.'
      },
      coupon: { answer: '쿠폰 테스트 3개를 `test/coupon.test.js`에 추가했습니다.\n\n1. 정액 쿠폰은 합계에서 뺍니다.\n2. 쿠폰 금액이 합계보다 크면 **0원**이 됩니다(`Math.max(0, …)`로 고침).\n3. 쿠폰이 없으면 합계를 그대로 돌려줍니다.\n\n전체 5개 테스트가 통과했습니다.' },
      review: {
        think: '사용자가 지정한 Codex에 할인 계산 검토를 읽기 전용으로 맡긴다.',
        instruction: 'src/cart.js의 subtotal·applyCoupon 변경을 검토하고, 문제가 될 만한 점만 짧게 알려 줘.',
        match: 'subtotal·applyCoupon 변경을 검토',
        answer: 'Codex의 검토 결과를 정리했습니다.\n\n- 수량 계산과 0원 하한은 문제없다고 봤습니다.\n- **정률 쿠폰은 소수점 원 단위가 생길 수 있어** 반올림 위치를 정해야 한다는 지적이 있었습니다.\n\n반올림 정책은 따로 정해 주시면 반영하겠습니다.',
        codexThink: '두 함수의 경계값을 본다: 수량 없음, 쿠폰이 합계보다 큼, 정률 쿠폰의 소수점.',
        codexAnswer: '검토 결과\n- subtotal: qty가 없으면 1로 보는 처리 적절함\n- applyCoupon: 정액 쿠폰 0원 하한 적절함\n- 주의: 정률 쿠폰은 25650.5원처럼 소수가 나올 수 있음. 반올림 위치를 정할 것'
      },
      rounding: {
        claudeThink: '표시용 금액과 결제 금액이 달라지면 안 된다.',
        claude: '**결제 직전 한 번만** 반올림하는 것을 권합니다.\n\n- 상품별로 반올림하면 합계가 1~2원씩 어긋납니다.\n- `total()`이 마지막에 `Math.round`를 하고, 화면 표시는 그 값을 그대로 씁니다.',
        claude2Think: 'Codex가 남긴 알림(SDK는 정수만 받음)을 반영한다.',
        claude2: '정리하면 `total()` 끝에서 `Math.round`로 한 번만 반올림하고, 결제에는 그 정수를 넘깁니다. 상품별 금액은 반올림하지 않습니다.',
        codexNote1: '참고: payment-sdk는 정수 원 단위만 받습니다(소수를 넘기면 오류).',
        codexNote2: '테스트에 25650.5원 같은 경계값을 넣어 두면 좋겠습니다.',
        codex2: '동의합니다. 반올림 규칙(사사오입)은 `ROUNDING` 상수로 두고 테스트에 경계값을 추가하는 것을 권합니다.',
        codex: '- 결제 SDK가 정수만 받으므로 `total()`에서 반올림해 정수로 넘기는 게 안전합니다.\n- 반올림 방식(사사오입/내림)은 정책으로 정해 상수로 두세요.',
        agyThink: '세금 계산이 붙을 경우까지 고려한다.',
        agy: '부가세를 따로 계산할 계획이 있다면 **세금 계산 뒤에** 반올림해야 합니다. 지금 구조라면 `total()` 끝에서 한 번 반올림하는 안에 동의합니다.'
      },
      readme: {
        old: '작은 쇼핑몰의 장바구니 계산 모듈입니다.\n',
        add: '\n## 설치\n\n```\nnpm install\n```\n\n## 테스트\n\n```\nnpm test          # 단위 테스트\nnpm run coverage  # 커버리지 리포트\n```\n',
        answer: 'README.md에 「설치」와 「테스트」 절을 추가했습니다. `npm test`로 확인했고 5개 모두 통과합니다.',
        old2: '## 설치\n\n', new2: '## 설치\n\nNode 24 이상이 필요합니다.\n\n',
        answer2: '「설치」 절 첫 줄에 Node 24 이상이 필요하다고 적었습니다.'
      },
      outdated: {
        think: 'package.json의 dependencies를 보고 npm outdated로 최신 버전과 비교한다.',
        answer: '오래된 의존성이 2개 있습니다.\n\n| 패키지 | 현재 | 범위 안 최신 | 최신 |\n|---|---|---|---|\n| payment-sdk | 3.1.0 | 3.4.2 | 4.0.1 |\n| dayjs | 1.11.10 | 1.11.13 | 1.11.13 |\n\n`payment-sdk` 4.x는 주 버전이 바뀌어 결제 호출 방식이 달라질 수 있으니 3.4.2까지만 올리는 것을 권합니다.'
      },
      deploy: { out: 'STAGING_TOKEN 이 없습니다', fail: 'stream disconnected before completion: 응답이 끊겼습니다 (재시도 5회 실패)' },
      csv: {
        code: "// 주문 내역을 CSV 문자열로 바꾼다\nfunction toCsv(orders) {\n  const head = '주문번호,날짜,합계';\n  const rows = orders.map(o => [o.id, o.date, o.total].join(','));\n  return [head, ...rows].join('\\n');\n}\n\nmodule.exports = { toCsv };\n",
        answer: '`src/export.js`에 `toCsv(orders)` 초안을 만들었습니다. 쉼표가 들어간 값의 따옴표 처리는 아직 없습니다.'
      },
      csvStop: {
        think: 'toCsv가 값을 그대로 이어 붙인다. 쉼표·큰따옴표·줄바꿈이 든 값만 감싸면 된다.',
        say: '값에 쉼표가 있으면 큰따옴표로 감싸고, 값 안의 큰따옴표는 두 번 쓰도록 `toCsv`를 고치는 중입니다.',
        answer: '따옴표 처리를 넣었습니다.'
      },
      old: { answer: '메모를 정리했습니다. 더 쓰지 않는 실험이라 대화는 숨겨 두셔도 됩니다.' },
      coverage: { think: '커버리지 명령은 package.json의 coverage 스크립트를 쓴다.', desc: '테스트 커버리지 리포트 생성', answer: '커버리지 리포트를 만들었습니다. `src/cart.js`는 줄·분기·함수 모두 100%입니다.' },
      setting: { answer: '새 세션 기준을 40만 토큰으로 바꿨습니다. 다음 턴부터 적용됩니다.' },
      merge: { branch: '쿠폰 하한 처리', answer: '분기를 합쳤습니다.' },
      running: {
        think: '결제 재시도는 src/payment.js에 있다. 네트워크 오류와 카드 거절을 구분하는지 본다.',
        none: '(일치 없음)',
        say: '재시도 로직이 아직 없습니다. 오류 종류별로 재시도 여부를 나누는 안을 정리하고 있습니다.',
        answer: '재시도 로직 검토를 마쳤습니다.'
      },
      changelog: {
        desc: '최근 커밋 목록',
        text: '# 변경 기록\n\n## 1.2.0\n\n- 장바구니 합계가 수량을 반영하도록 고침\n- 정액 쿠폰이 합계보다 크면 0원\n- README에 설치·테스트 방법 추가\n',
        answer: '`CHANGELOG.md`를 만들었습니다. 최근 커밋 120개 가운데 사용자에게 보이는 변경 세 가지를 1.2.0 항목에 적었습니다.',
        note: 'shop-docs 폴더에 CHANGELOG.md를 만들었습니다. README의 설치 절 아래에서 이 파일로 링크해 주시면 좋겠습니다.',
        answer2: '「README 설치 안내」 대화에 알림을 남겼습니다. 그 대화의 다음 턴이 이 알림을 읽습니다.'
      },
      review2: { answer: '검토했습니다. 설치·테스트 절 모두 실제 스크립트와 맞습니다. 고칠 점 없습니다.' },
      termAsk: { say: '터미널에서 git push를 실행하겠습니다.', message: 'git push가 저장소의 사용자 이름과 비밀번호를 묻습니다. 옆 패널의 터미널에 직접 입력해 주세요.',
        answer: '원격 저장소에 올렸습니다.' },
      termOut: { say: 'README의 테스트 절에 적힌 대로 npm test를 실행하겠습니다.', answer: '`npm test`로 테스트 5개가 모두 통과했습니다. README의 테스트 절과 맞습니다.' },
      agents: { think: '함수와 테스트를 하나씩 맞춰 보는 일은 하위 에이전트에 맡기면 이 대화의 컨텍스트를 아낄 수 있다.', desc: '테스트가 없는 함수 찾기',
        prompt: 'src/cart.js의 함수마다 test 폴더에 그 함수를 시험하는 테스트가 있는지 확인하고, 테스트가 없는 경우를 알려 주세요.',
        say: 'src/cart.js의 함수 목록부터 뽑고 테스트 파일과 맞춰 보겠습니다.', found: '`total`에는 쿠폰 없이 부르는 경우의 테스트가 없습니다. 나머지 두 함수는 테스트가 있습니다.',
        answer: '하위 에이전트가 src/cart.js의 함수 3개를 확인했습니다. `subtotal`과 `applyCoupon`에는 테스트가 있고, `total`은 쿠폰 없이 부르는 경우를 시험하지 않습니다. 그 테스트를 추가할까요?' },
      fallback: who => `${who}가 요청을 확인했습니다.`
    },
    D: {
      commit: '처음 올림', docsReadme: '# shop 문서\n',
      attach: { png: '장바구니-오류화면.png', csv: '주문-샘플.csv', csvText: '주문번호,날짜,합계\nA-1001,2026-12-01,28500\n' },
      composerText: '첨부한 화면과 샘플 주문으로 합계를 다시 확인해 주세요.',
      group: '쇼핑몰 서비스', adminGroup: '관리자 도구', clashGroups: ['주문 관리', '결제 관리'], clashFolders: ['주문서', '결제창'],
      global: '답은 한국어로, 바꾼 파일과 확인한 방법을 마지막에 적는다.',
      folderInstr: '금액은 원 단위 정수로 다룬다. 테스트는 npm test로 확인한다.',
      names: { fix: '장바구니 합계 버그 수정', rounding: '반올림 정책 의견 모으기', readme: 'README 설치 안내', outdated: '의존성 점검', deploy: '스테이징 배포', csv: 'CSV 내보내기 초안', old: '예전 실험 메모', docs: '변경 기록 정리' },
      reviewRole: '쿠폰 할인 검토',
      relay: {
        received: '전달받았습니다. 0원 아래로 내려가지 않는지 확인하겠습니다.',
        question: '쿠폰과 주문액이 같은 경우도 확인할까요?',
        reply: '네. 같은 금액일 때도 0원으로 표시되는지 확인해 주세요.',
        original: '주문액보다 큰 쿠폰은 결제액을 0원으로 처리하라고 전해 주세요.',
        guidance: '주문액보다 큰 쿠폰도 확인해 주세요. 결제 금액이 음수가 되면 안 됩니다.',
        answer: '확인했습니다. 5,000원 주문에 6,000원 쿠폰을 적용하면 결제 금액은 0원입니다.',
      },
      role: { name: '구현 담당', prompt: '작은 단위로 고치고 매번 테스트를 돌린다.' },
      schedule: { name: '아침 테스트 점검', text: 'npm test를 돌리고 실패한 테스트가 있으면 원인을 요약해 줘.' }, digest: '일일 다이제스트',
      team: { name: '구현과 검토', a: { name: '구현', prompt: '요청을 구현한다' }, b: { name: '검토', prompt: '바뀐 부분을 검토한다' } },
      search: '메모',
      // the helper sessions Codex starts by itself in 「README 설치 안내」 (capture.js writeHelpers; b is started by a)
      helpers: {
        a: { name: '설치절-검토', task: 'README의 설치 절이 package.json의 스크립트와 맞는지 확인하라. 고치지 말고 다른 점만 보고하라.', say: 'package.json과 README.md를 먼저 읽겠습니다.',
          reply: '시험-실행 결과: 테스트 12개 통과, 실패 없음.', final: '설치 절의 명령은 package.json과 맞습니다. Node 24 이상이 필요하다는 문장만 빠져 있습니다.' },
        b: { name: '시험-실행', task: 'npm test를 돌리고 결과만 알려라.', final: '테스트 12개 통과, 실패 없음.' },
        c: { name: '예제-확인', task: 'README의 실행 예제를 그대로 따라 해 보고 틀린 곳을 고쳐라.', say: '예제 명령을 차례로 실행합니다.', final: '예제의 테스트 명령을 npm test로 고쳤습니다.' }
      },
      // pieces of the demo conversations the shots look for (a card that contains this text)
      m: {
        fixUser: '수량을 반영', fixReq: '원인을 찾아서', fixAnswer: '원인은', couponReq: '할인 쿠폰 계산에도',
        coverage: '커버리지', coverageThink: '커버리지 명령', deploy: '스테이징', rounding: '금액 반올림', rounding2: '정수 원 단위',
        codexReview: '검토 결과', reviewSum: '검토 결과를 정리', reviewed: '검토했습니다', changelogReq: 'CHANGELOG.md)을 만들어',
        csvStop: '따옴표로 감싸', couponAnswer: '쿠폰 테스트 3개', agentsAnswer: '하위 에이전트가 src/cart.js'
      }
    }
  };
}

// ---------------------------------------------------------------- English ----------------------------------------------------------------
function english() {
  const CART_V1 = `// Cart total calculation
function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price, 0);
}

function applyCoupon(total, coupon) {
  if (!coupon) return total;
  if (coupon.type === 'percent') return total - total * coupon.value / 100;
  return total - coupon.value;
}

function total(items, coupon) {
  return applyCoupon(subtotal(items), coupon);
}

module.exports = { subtotal, applyCoupon, total };
`;

  const TEST_V1 = `const test = require('node:test');
const assert = require('node:assert');
const { subtotal, total } = require('../src/cart');

const items = [
  { name: 'Mug', price: 8000, qty: 2 },
  { name: 'Coffee beans 200g', price: 12500, qty: 1 }
];

test('subtotal multiplies by quantity', () => {
  assert.strictEqual(subtotal(items), 28500);
});

test('percent coupon 10%', () => {
  assert.strictEqual(total(items, { type: 'percent', value: 10 }), 25650);
});
`;

  const TEST_FAIL = `▶ subtotal multiplies by quantity
  ✖ subtotal multiplies by quantity (1.2ms)
    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

    20500 !== 28500

▶ percent coupon 10%
  ✖ percent coupon 10% (0.4ms)
    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

    18450 !== 25650

ℹ tests 2
ℹ pass 0
ℹ fail 2`;
  const TEST_PASS = `✔ subtotal multiplies by quantity (0.9ms)
✔ percent coupon 10% (0.3ms)
ℹ tests 2
ℹ pass 2
ℹ fail 0
ℹ duration_ms 48.1`;
  const TEST_PASS5 = `✔ subtotal multiplies by quantity (0.8ms)
✔ percent coupon 10% (0.3ms)
✔ a fixed coupon is taken off the total (0.2ms)
✔ a coupon larger than the total gives 0 (0.2ms)
✔ no coupon leaves the total as it is (0.1ms)
ℹ tests 5
ℹ pass 5
ℹ fail 0
ℹ duration_ms 52.7`;

  const COUPON_TEST = `const test = require('node:test');
const assert = require('node:assert');
const { applyCoupon } = require('../src/cart');

test('a fixed coupon is taken off the total', () => {
  assert.strictEqual(applyCoupon(30000, { type: 'amount', value: 5000 }), 25000);
});

test('a coupon larger than the total gives 0', () => {
  assert.strictEqual(applyCoupon(3000, { type: 'amount', value: 5000 }), 0);
});

test('no coupon leaves the total as it is', () => {
  assert.strictEqual(applyCoupon(30000, null), 30000);
});
`;

  return {
    CART_V1, TEST_V1, TEST_FAIL, TEST_PASS, TEST_PASS5, COUPON_TEST,
    README: '# shop-cart\n\nThe cart calculation module of a small online shop.\n',
    ROUNDING_MD: '# Rounding amounts\n\n`total()` rounds **only once**, at the end. The calculation is in [src/cart.js](../src/cart.js).\n\n## Rules\n\n- Item amounts are not rounded.\n- The payment SDK gets whole won.\n- Rounding is half up.\n\n| Case | Total | Charged |\n|---|---:|---:|\n| Percent coupon 10% | 25650.5 | 25651 |\n| No coupon | 28500 | 28500 |\n\n## Example\n\n```js\nconst amount = Math.round(total(items, coupon));\n```\n',
    DEPLOY: `const target = process.argv[2];\nif (!process.env.STAGING_TOKEN) { console.error('STAGING_TOKEN is not set'); process.exit(1); }\nconsole.log('deploy to', target);\n`,
    REQ: {
      fix: "The cart total doesn't seem to account for quantity. Please find the cause and fix it.",
      coupon: 'Please add tests for the discount coupon calculation too. If a coupon is larger than the total, the total should be 0.',
      review: 'Have Codex review this change and sum up the result.',
      directReview: 'Can we round just once, right before payment?',
      rounding: "Where is the best place to round amounts? Give me your own views. Don't change the code.",
      rounding2: 'Then settle on rounding just once, to whole won, right before payment.',
      readme: 'Please write up how to install and how to run the tests in the README.',
      readme2: 'Add to the install section that Node 24 or later is required.',
      outdated: 'Please check whether any of the payment module dependencies are out of date.',
      deploy: 'Please run the deploy script on the staging server.',
      csv: 'Please draft a feature that exports the order history as CSV.',
      csvStop: 'In the order history CSV, please put quotes around values that contain a comma.',
      old: 'Please tidy up the old experiment notes.',
      coverage: 'Run all the tests and make a coverage report.',
      setting: 'Change the new-session threshold to 400k tokens.',
      merge: 'Merge the coupon fix from the branch into the project folder.',
      running: 'Please review the retry logic for failed payments.',
      changelog: 'Please create a changelog (CHANGELOG.md) in the docs folder, based on the recent commits.',
      manySteps: 'Check the 500 cart examples and run the tests.',
      changelog2: 'Let the conversation that edits the README know that I made a changelog.',
      termAsk: 'Please push the fix to the remote repository.',
      termOut: 'Run the tests and check that they run the way the README test section says.',
      // a Claude subagent (taken late too: this turn is added to "Fix the cart total bug")
      agents: 'Use a subagent to find functions that have no tests.'
    },
    SITE: { lang: 'en', title: 'Cart · shop-cart', products: 'Products', cart: 'Cart', badge: 'dev server', heading: 'Your cart', count: '3 items',
      items: [['Mug', 'White · 350 ml'], ['Coffee beans 200g', 'Colombia · whole bean']], won: n => '₩' + n.toLocaleString('en-US'),
      subtotal: 'Subtotal', coupon: 'Coupon WELCOME10 (10%)', ship: 'Shipping', free: 'Free', total: 'Total', pay: 'Check out',
      note: 'Amounts are rounded once, to whole won, right before payment.' },
    AREAS: ['cart', 'coupon', 'payment', 'shipping fee', 'order history', 'docs', 'tests', 'build'],
    VERBS: ['tidy up the total', 'add edge-case tests', 'polish error messages', 'split out settings', 'remove duplicate code', 'add input checks'],
    S: {
      fix: {
        think: 'The total is probably computed by subtotal in src/cart.js. Run the tests first to see whether it is really wrong.',
        test: 'Run the tests', retest: 'Run the tests again',
        say: 'Found the cause: subtotal adds up the prices but does not multiply by the quantity (qty). I will fix it and run the tests again.',
        answer: 'The cause was that `subtotal` in `src/cart.js` **added up the prices without multiplying by the quantity**.\n\n- Fixed: `sum + item.price` → `sum + item.price * (item.qty ?? 1)`\n- An item without a quantity counts as 1.\n- Both `npm test` tests pass.'
      },
      coupon: { answer: 'Added 3 coupon tests in `test/coupon.test.js`.\n\n1. A fixed coupon is taken off the total.\n2. A coupon larger than the total gives **0 won** (fixed with `Math.max(0, …)`).\n3. Without a coupon the total comes back unchanged.\n\nAll 5 tests pass.' },
      review: {
        think: 'Assign the read-only check to the Codex worker selected by the user.',
        instruction: 'Review the subtotal/applyCoupon changes in src/cart.js and tell me briefly only what could be a problem.',
        match: 'Review the subtotal/applyCoupon changes',
        answer: "I summed up Codex's review.\n\n- It found the quantity calculation and the 0-won floor fine.\n- It pointed out that **a percent coupon can leave fractions of a won**, so we need to decide where to round.\n\nTell me the rounding policy and I will apply it.",
        codexThink: 'Check the edge cases of both functions: no quantity, a coupon larger than the total, fractions from a percent coupon.',
        codexAnswer: 'Review notes\n- subtotal: treating a missing qty as 1 is fine\n- applyCoupon: the 0-won floor for fixed coupons is fine\n- Watch out: a percent coupon can give fractions such as 25650.5 won. Decide where to round'
      },
      rounding: {
        claudeThink: 'The amount shown and the amount charged must never differ.',
        claude: 'I suggest rounding **only once, right before payment**.\n\n- Rounding each item makes the total drift by 1–2 won.\n- Let `total()` apply `Math.round` at the end, and show that value on screen as it is.',
        claude2Think: 'Take in the note Codex left (the SDK accepts integers only).',
        claude2: 'In short: round once with `Math.round` at the end of `total()` and pass that integer to payment. Item amounts are not rounded.',
        codexNote1: 'Note: payment-sdk accepts whole won only (a fraction raises an error).',
        codexNote2: 'It would help to put an edge case such as 25650.5 won into the tests.',
        codex2: 'Agreed. I suggest keeping the rounding rule (round half up) in a `ROUNDING` constant and adding edge cases to the tests.',
        codex: '- The payment SDK accepts integers only, so rounding in `total()` and passing an integer is the safe choice.\n- Decide the rounding method (half up / down) as a policy and keep it in a constant.',
        agyThink: 'Also consider the case where tax is calculated.',
        agy: 'If you plan to calculate VAT separately, round **after the tax calculation**. With the current structure I agree with rounding once at the end of `total()`.'
      },
      readme: {
        old: 'The cart calculation module of a small online shop.\n',
        add: '\n## Install\n\n```\nnpm install\n```\n\n## Tests\n\n```\nnpm test          # unit tests\nnpm run coverage  # coverage report\n```\n',
        answer: 'Added "Install" and "Tests" sections to README.md. Checked with `npm test`: all 5 pass.',
        old2: '## Install\n\n', new2: '## Install\n\nRequires Node 24 or later.\n\n',
        answer2: 'Added a first line to the "Install" section saying that Node 24 or later is required.'
      },
      outdated: {
        think: 'Read the dependencies in package.json and compare them with the latest versions using npm outdated.',
        answer: 'Two dependencies are out of date.\n\n| Package | Current | Latest in range | Latest |\n|---|---|---|---|\n| payment-sdk | 3.1.0 | 3.4.2 | 4.0.1 |\n| dayjs | 1.11.10 | 1.11.13 | 1.11.13 |\n\n`payment-sdk` 4.x is a new major version and may change how payments are called, so I suggest going no further than 3.4.2.'
      },
      deploy: { out: 'STAGING_TOKEN is not set', fail: 'stream disconnected before completion: the response was cut off (5 retries failed)' },
      csv: {
        code: "// Turns the order history into a CSV string\nfunction toCsv(orders) {\n  const head = 'order_id,date,total';\n  const rows = orders.map(o => [o.id, o.date, o.total].join(','));\n  return [head, ...rows].join('\\n');\n}\n\nmodule.exports = { toCsv };\n",
        answer: 'Drafted `toCsv(orders)` in `src/export.js`. Values that contain a comma are not quoted yet.'
      },
      csvStop: {
        think: 'toCsv joins the values as they are. Only values with a comma, a double quote or a line break need quotes.',
        say: 'Changing `toCsv` so that a value with a comma is put in double quotes and a double quote inside a value is written twice.',
        answer: 'Added the quoting.'
      },
      old: { answer: 'I tidied up the notes. The experiment is no longer used, so you can hide this conversation.' },
      coverage: { think: 'The coverage command is the coverage script in package.json.', desc: 'Generate the test coverage report', answer: 'Made the coverage report. `src/cart.js` has 100% line, branch and function coverage.' },
      setting: { answer: 'Changed the new-session threshold to 400k tokens. It applies from the next turn.' },
      merge: { branch: 'coupon floor', answer: 'Merged the branch.' },
      running: {
        think: 'Payment retries live in src/payment.js. Check whether network errors and card declines are told apart.',
        none: '(no matches)',
        say: 'There is no retry logic yet. I am drafting a plan that decides whether to retry by the kind of error.',
        answer: 'Finished reviewing the retry logic.'
      },
      changelog: {
        desc: 'Recent commits',
        text: '# Changelog\n\n## 1.2.0\n\n- The cart total now accounts for quantity\n- A fixed coupon larger than the total gives 0 won\n- README: how to install and run the tests\n',
        answer: 'Created `CHANGELOG.md`. Of the last 120 commits, I listed the three changes users can see under 1.2.0.',
        note: 'I created CHANGELOG.md in the shop-docs folder. It would be good to link to it below the install section of the README.',
        answer2: 'Left a note in the "README install guide" conversation. Its next turn will read the note.'
      },
      review2: { answer: 'Reviewed. Both the install and the test sections match the actual scripts. Nothing to fix.' },
      termAsk: { say: 'Running git push in the terminal.', message: 'git push is asking for your user name and password for the repository. Please type them in the terminal in the side pane.',
        answer: 'Pushed to the remote repository.' },
      termOut: { say: 'Running npm test as the README test section says.', answer: 'All 5 tests passed with `npm test`, as the README test section says.' },
      agents: { think: 'Matching each function against the tests is work a subagent can do without filling this conversation\'s context.', desc: 'Find functions without tests',
        prompt: 'For each function in src/cart.js, check whether the test folder has a test for it, and list the cases without one.',
        say: 'Listing the functions in src/cart.js first, then matching them against the test files.', found: '`total` has no test for a call without a coupon. The other two functions have tests.',
        answer: 'The subagent checked the 3 functions in src/cart.js. `subtotal` and `applyCoupon` have tests; `total` is not tested for a call without a coupon. Shall I add that test?' },
      fallback: who => `${who} got the request.`
    },
    D: {
      commit: 'Initial commit', docsReadme: '# shop docs\n',
      attach: { png: 'cart-error-screen.png', csv: 'order-sample.csv', csvText: 'order_id,date,total\nA-1001,2026-12-01,28500\n' },
      composerText: 'Please check the total again with the attached screen and the sample order.',
      // Claude Code names a memory folder after the path with every character but a Latin letter or a digit turned into "-": Korean-only
      // names of the same length collide (the Korean world), and so do names that differ only in a space and a hyphen (this one)
      group: 'Shop service', adminGroup: 'Admin tools', clashGroups: ['Order management', 'Payment management'], clashFolders: ['shop admin', 'shop-admin'],
      global: 'Answer in English. End with the files you changed and how you checked them.',
      folderInstr: 'Handle amounts as whole won (integers). Check with npm test.',
      names: { fix: 'Fix the cart total bug', rounding: 'Views on rounding', readme: 'README install guide', outdated: 'Dependency check', deploy: 'Staging deploy', csv: 'CSV export draft', old: 'Old experiment notes', docs: 'Write the changelog' },
      reviewRole: 'Coupon review',
      relay: {
        received: 'Understood. I’ll check that the total never drops below zero.',
        question: 'Should I test a coupon equal to the order total too?',
        reply: 'Yes. Please check that the total is zero in that case too.',
        original: 'Tell the lead to keep the total at zero if the coupon is worth more than the order.',
        guidance: 'Check a coupon worth more than the order. The total must stay at zero.',
        answer: 'Confirmed. A $60 coupon on a $50 order brings the total to $0.',
      },
      role: { name: 'Implementer', prompt: 'Fix things in small steps and run the tests every time.' },
      schedule: { name: 'Morning test check', text: 'Run npm test and, if any test fails, sum up why.' }, digest: 'Daily digest',
      team: { name: 'Build and review', a: { name: 'Build', prompt: 'Implement the request' }, b: { name: 'Review', prompt: 'Review what changed' } },
      search: 'notes',
      helpers: {
        a: { name: 'install-review', task: 'Check that the README install section matches the scripts in package.json. Do not fix anything; report only what differs.', say: 'Reading package.json and README.md first.',
          reply: 'test-runner result: 12 tests passed, none failed.', final: 'The install commands match package.json. Only the sentence that Node 24 or later is required is missing.' },
        b: { name: 'test-runner', task: 'Run npm test and report only the result.', final: '12 tests passed, none failed.' },
        c: { name: 'example-check', task: 'Follow the run examples in the README as written and fix what is wrong.', say: 'Running the example commands one by one.', final: 'Changed the example test command to npm test.' }
      },
      m: {
        fixUser: 'account for quantity', fixReq: 'find the cause', fixAnswer: 'The cause was', couponReq: 'discount coupon calculation',
        coverage: 'coverage', coverageThink: 'coverage command', deploy: 'staging server', rounding: 'round amounts', rounding2: 'whole won',
        codexReview: 'Review notes', reviewSum: "summed up Codex's review", reviewed: 'Reviewed.', changelogReq: 'changelog (CHANGELOG.md)',
        csvStop: 'put quotes around', couponAnswer: 'Added 3 coupon tests', agentsAnswer: 'The subagent checked the 3 functions'
      }
    }
  };
}

// ---------------------------------------------------------------- both ----------------------------------------------------------------
const FIX_OLD = 'return items.reduce((sum, item) => sum + item.price, 0);';
const FIX_NEW = 'return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);';

// a tiny picture to attach in the composer shot (a 2×2 PNG)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');

function world(lang) {
  const L = lang === 'en' ? english() : korean();
  const { ui } = require('./ui')(lang === 'en' ? 'en' : 'ko');
  const { REQ, S, D } = L;
  REQ.userChoice = lang === 'en' ? 'Check the cart totals and prepare a test report.' : '장바구니 합계를 점검하고 테스트 보고서를 만들어 주세요.';
  REQ.sendTip = lang === 'en' ? 'Tell the cart reviewer about the coupon test.' : '장바구니 검토자에게 쿠폰 테스트 결과를 알려 주세요.';
  REQ.command = lang === 'en' ? 'Review the coupon rules and rounding before release.' : '출시 전에 쿠폰 규칙과 반올림 처리를 검토해 줘.';
  const workers = [
    { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', difficulty: 'complex',
      role: lang === 'en' ? 'Rule review' : '규칙 검토',
      reason: lang === 'en' ? 'Trace how discounts interact across multiple items.' : '여러 상품에 할인이 함께 적용되는 경로를 추적해야 합니다.',
      instruction: lang === 'en' ? 'Check how src/cart.js applies coupons to multiple items.' : 'src/cart.js에서 여러 상품에 쿠폰이 적용되는 순서를 확인해 줘.' },
    { agent: 'codex', model: 'gpt-6-luna', effort: 'medium', difficulty: 'standard',
      role: lang === 'en' ? 'Rounding tests' : '반올림 시험',
      reason: lang === 'en' ? 'Check boundary cases against the expected totals.' : '경계값에서 예상 합계와 실제 결과를 대조하는 작업입니다.',
      instruction: lang === 'en' ? 'Check rounding cases in test/coupon.test.js.' : 'test/coupon.test.js에서 반올림 사례를 검토해 줘.' },
  ];

  // a long command output (more than 3,000 characters), so the work record shows only its head and tail
  const LONG_LOG = Array.from({ length: 120 }, (_, i) => {
    const h = (0x9f3a1c7 + i * 0x2b4d1).toString(16).slice(-7);
    return `${h} ${L.AREAS[i % L.AREAS.length]}: ${L.VERBS[(i * 5) % L.VERBS.length]} (#${210 - i})`;
  }).join('\n');

  const FILES = {
    'package.json': JSON.stringify({ name: 'shop-cart', version: '1.2.0', private: true, scripts: { test: 'node --test', coverage: 'node --test --experimental-test-coverage', 'deploy:staging': 'node scripts/deploy.js staging' }, dependencies: { 'payment-sdk': '^3.1.0', dayjs: '^1.11.10' } }, null, 2) + '\n',
    'src/cart.js': L.CART_V1,
    'src/payment.js': `const sdk = require('payment-sdk');\n\nasync function pay(order) {\n  return sdk.charge({ amount: order.total, currency: 'KRW' });\n}\n\nmodule.exports = { pay };\n`,
    'test/cart.test.js': L.TEST_V1,
    'README.md': L.README,
    'docs/rounding.md': L.ROUNDING_MD,
    'scripts/deploy.js': L.DEPLOY
  };

  // ---- the side pane's terminal: what the scripted terminal (demo-pty.js) prints, written to pty.json by capture.js ----
  // Git and npm print English in either language; the test names are the run language's (the demo project's own tests).
  const green = s => `\x1b[32m${s}\x1b[39m`, red = s => `\x1b[31m${s}\x1b[39m`, dim = s => `\x1b[90m${s}\x1b[39m`;
  const passLines = L.TEST_PASS5.split('\n');
  const NPM_HEAD = '\n> shop-cart@1.2.0 test\n> node --test\n\n';
  const REMOTE = 'https://git.example.com';
  const PTY = {
    shell: {
      'git status -s': [` ${red('M')} README.md\n ${red('M')} src/cart.js\n${red('??')} src/export.js\n${red('??')} test/coupon.test.js\n`],
      'npm test': [NPM_HEAD, { wait: 250 }, passLines.map(l => (l.startsWith('✔') ? green(l) : dim(l))).join('\n') + '\n']
    },
    run: {
      'git push origin main': [`Username for '${REMOTE}': `, { read: 'echo' }, `Password for '${REMOTE}': `, { read: 'hide' },
        'Enumerating objects: 11, done.\nCounting objects: 100% (11/11), done.\nWriting objects: 100% (7/7), 1.21 KiB | 1.21 MiB/s, done.\n', `To ${REMOTE}/shop/shop-cart.git\n   3f2a1c9..8b7e4d2  main -> main\n`]
    }
  };
  // the page of the demo site (a cart preview such as a dev server would show), in the run's language
  function sitePage() {
    const T = L.SITE, rows = [[T.items[0], 8000, 2], [T.items[1], 12500, 1]];
    const sub = rows.reduce((s, r) => s + r[1] * r[2], 0), off = Math.round(sub * 0.1);
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const line = ([[name, sub2], price, qty], i) => `<li><span class="pic p${i}"></span><span class="nm"><b>${esc(name)}</b><small>${esc(sub2)}</small></span><span class="q"><button>−</button><span>${qty}</span><button>+</button></span><span class="am">${T.won(price * qty)}</span></li>`;
    return `<!doctype html><html lang="${T.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(T.title)}</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.5 "Segoe UI","Malgun Gothic",system-ui,sans-serif;background:#f5f6f8;color:#1d2330}
header{display:flex;align-items:center;gap:18px;padding:12px 24px;background:#fff;border-bottom:1px solid #e3e6ec}
.brand{font-weight:700;font-size:17px;letter-spacing:-.2px}.brand i{display:inline-block;width:10px;height:10px;border-radius:3px;background:#2f7d4f;margin-right:7px}
nav{display:flex;gap:16px;color:#5a6272;font-size:14px}nav b{color:#1d2330}.dev{margin-left:auto;font-size:12px;color:#8a6d1a;background:#fbf1d3;border-radius:10px;padding:2px 9px}
main{max-width:620px;margin:26px auto;padding:0 18px}h1{font-size:22px;margin:0 0 4px}.cnt{color:#6b7385;font-size:13px;margin-bottom:14px}
ul{list-style:none;margin:0;padding:0;background:#fff;border:1px solid #e3e6ec;border-radius:10px}li{display:flex;align-items:center;gap:14px;padding:14px 16px}li+li{border-top:1px solid #eef0f4}
.pic{width:48px;height:48px;border-radius:8px;flex:none}.p0{background:linear-gradient(135deg,#e9edf3,#cfd6e2)}.p1{background:linear-gradient(135deg,#c79a6b,#7a5034)}
.nm{flex:1;display:flex;flex-direction:column}.nm small{color:#7a8295;font-size:12px}.q{display:flex;align-items:center;gap:8px}.q button{width:26px;height:26px;border:1px solid #d5d9e2;background:#fff;border-radius:6px;font-size:14px;color:#3b4252}
.am{width:96px;text-align:right;font-weight:600}.sum{margin-top:14px;background:#fff;border:1px solid #e3e6ec;border-radius:10px;padding:14px 16px}
.sum div{display:flex;justify-content:space-between;padding:3px 0;color:#4a5263}.sum .off{color:#2f7d4f}.sum .tot{border-top:1px solid #eef0f4;margin-top:8px;padding-top:10px;color:#1d2330;font-weight:700;font-size:17px}
.pay{display:block;width:100%;margin-top:14px;padding:12px;border:0;border-radius:8px;background:#2f7d4f;color:#fff;font-size:15px;font-weight:600}p{color:#7a8295;font-size:12px;text-align:center}
</style></head><body><header><span class="brand"><i></i>shop-cart</span><nav><span>${esc(T.products)}</span><b>${esc(T.cart)} (3)</b></nav><span class="dev">${esc(T.badge)}</span></header>
<main><h1>${esc(T.heading)}</h1><div class="cnt">${esc(T.count)}</div><ul>${rows.map(line).join('')}</ul>
<div class="sum"><div><span>${esc(T.subtotal)}</span><span>${T.won(sub)}</span></div><div class="off"><span>${esc(T.coupon)}</span><span>−${T.won(off)}</span></div><div><span>${esc(T.ship)}</span><span>${esc(T.free)}</span></div>
<div class="tot"><span>${esc(T.total)}</span><span>${T.won(sub - off)}</span></div></div><button class="pay">${esc(T.pay)}</button><p>${esc(T.note)}</p></main></body></html>`;
  }

  function scenarios(project) {
    // the text of the server's own merge card (live-view.js, branch merge), in the run's language
    const mergeCard = [ui('{0} 분기 \'{1}\'을 이 폴더에 합칩니다: {2}', 'Codex', S.merge.branch, project), ui('바뀌는 파일 {0}개: {1}', 2, 'src/cart.js, test/coupon.test.js'),
      ui('시험·보안·설정 파일 포함: {0}', 'test/coupon.test.js'), ui('허용하면 구문·보안 검사와 (있으면) 시험을 거친 뒤 파일을 씁니다.')].join('\n');
    return [
      { match: REQ.userChoice, agent: 'codex', model: 'gpt-6.3-astra', steps: [
        { notice: lang === 'en' ? 'The totals match. I’m checking refunds while you choose a report format.' : '합계가 일치합니다. 보고서 형식을 고르시는 동안 환불 내역을 확인하겠습니다.' },
        { questions: [{ title: lang === 'en' ? 'How should I organize the report?' : '보고서를 어떻게 정리할까요?',
          options: lang === 'en' ? ['Summarize by test case', 'List each order'] : ['테스트 항목별로 요약', '주문별로 상세히 기록'] }] },
        { exec: 'npm test', out: '12 passed' }, { hold: 'user-choice' }
      ], answer: lang === 'en' ? 'The report is ready.' : '보고서를 만들었습니다.' },
      { match: REQ.sendTip, agent: 'claude', steps: [{ conversation: D.names.fix,
        note: lang === 'en' ? 'The coupon test passed for all 12 orders.' : '주문 12건 모두 쿠폰 적용 검사를 통과했습니다.' }],
        answer: lang === 'en' ? 'I sent the result.' : '검사 결과를 전했습니다.' },
      { match: REQ.command, agent: 'claude', steps: [{ workers, guidance: D.relay.guidance }], answer: lang === 'en' ? 'Both checks passed.' : '두 항목을 확인했습니다.' },
      ...workers.map((w, i) => ({ match: w.instruction, agent: w.agent, guidanceReply: i === 0 ? D.relay.answer : '',
        steps: [...(i === 0 ? [{ hold: 'lead-step' }, { read: 'src/cart.js' }, { exec: 'npm test', out: '12 passed' }] : []),
          { hold: 'lead-demo' }], answer: lang === 'en' ? 'Checked.' : '확인했습니다.' })),
      { match: REQ.fix, agent: 'claude', steps: [
        { think: S.fix.think },
        { grep: 'subtotal', path: 'src', out: 'src/cart.js:2:function subtotal(items) {\nsrc/cart.js:13:  return applyCoupon(subtotal(items), coupon);' },
        { read: 'src/cart.js' },
        { exec: 'npm test', desc: S.fix.test, out: L.TEST_FAIL, code: 1, ms: 900 },
        { say: S.fix.say },
        { edit: 'src/cart.js', old: FIX_OLD, new: FIX_NEW },
        { exec: 'npm test', desc: S.fix.retest, out: L.TEST_PASS, ms: 700 }
      ], answer: S.fix.answer, usage: { input: 2400, output: 1300, cache: 38000 } },

      { match: REQ.coupon, agent: 'claude', steps: [
        { read: 'src/cart.js' },
        { edit: 'src/cart.js', old: '  return total - coupon.value;', new: '  return Math.max(0, total - coupon.value);' },
        { write: 'test/coupon.test.js', text: L.COUPON_TEST },
        { exec: 'npm test', desc: S.fix.test, out: L.TEST_PASS5, ms: 800 }
      ], answer: S.coupon.answer },

      { match: REQ.review, agent: 'claude', steps: [
        { think: S.review.think },
        { workers: [{ slot: 1, instruction: S.review.instruction, permission: 'readonly' }] }
      ], answer: S.review.answer },
      { match: S.review.match, agent: 'codex', steps: [
        { think: S.review.codexThink },
        { read: 'src/cart.js' },
        { exec: 'npm test', out: L.TEST_PASS5, ms: 600 }
      ], answer: S.review.codexAnswer },
      { match: REQ.directReview, agent: 'codex', steps: [], answer: lang === 'en'
        ? 'Yes. Rounding each item separately can change the total.'
        : '네. 상품마다 따로 반올림하면 합계가 달라질 수 있습니다.' },

      // usage: the context sizes of these turns are what the context usage menu shows for 「반올림 정책 의견 모으기」 (chat-context-usage):
      // Claude 122.4K of 1M (12%), Codex about 62K of 258.4K (24%), Antigravity 90K of about 1M (9%, an estimate). All stay under the
      // new-session threshold (200K), so every turn resumes its session.
      { match: REQ.rounding, agent: 'claude', steps: [{ think: S.rounding.claudeThink }], answer: S.rounding.claude, usage: { input: 2600, output: 1100, cache: 96000 } },
      { match: REQ.rounding2, agent: 'claude', steps: [{ wait: 7800 }, { think: S.rounding.claude2Think }], answer: S.rounding.claude2, usage: { input: 3200, output: 900, cache: 118000 } },
      { match: REQ.rounding2, agent: 'codex', steps: [
        { note: S.rounding.codexNote1 },
        { note: S.rounding.codexNote2 },
        { wait: 3500 }
      ], answer: S.rounding.codex2, usage: { input: 3100, output: 950, cache: 58000 } },
      { match: REQ.rounding, agent: 'codex', steps: [], answer: S.rounding.codex, usage: { input: 2900, output: 800, cache: 41000 } },
      { match: REQ.rounding, agent: 'antigravity', steps: [{ think: S.rounding.agyThink }], answer: S.rounding.agy, usage: { input: 4000, output: 700, cache: 86000 } },

      { match: REQ.readme, agent: 'codex', steps: [
        { read: 'README.md' },
        { edit: 'README.md', old: S.readme.old, new: S.readme.old + S.readme.add },
        { exec: 'npm test', out: L.TEST_PASS5, ms: 600 }
      ], answer: S.readme.answer },
      { match: REQ.readme2, agent: 'codex', steps: [
        { edit: 'README.md', old: S.readme.old2, new: S.readme.new2 }
      ], answer: S.readme.answer2 },

      { match: REQ.outdated, agent: 'antigravity', steps: [
        { think: S.outdated.think },
        { read: 'package.json' },
        { exec: 'npm outdated', out: 'Package      Current  Wanted  Latest  Location\npayment-sdk    3.1.0   3.4.2   4.0.1  node_modules/payment-sdk\ndayjs        1.11.10 1.11.13 1.11.13  node_modules/dayjs', code: 1, ms: 900 }
      ], answer: S.outdated.answer },

      { match: REQ.deploy, agent: 'codex', steps: [
        { exec: 'npm run deploy:staging', out: '> shop-cart@1.2.0 deploy:staging\n> node scripts/deploy.js staging\n\n' + S.deploy.out, code: 1, ms: 700 }
      ], fail: S.deploy.fail },

      { match: REQ.csv, agent: 'claude', steps: [
        { write: 'src/export.js', text: S.csv.code }
      ], answer: S.csv.answer },
      // stopped by the user while it works (capture.js seed: POST /api/stop once it has said its first sentence)
      { match: REQ.csvStop, agent: 'claude', steps: [
        { think: S.csvStop.think },
        { read: 'src/export.js' },
        { say: S.csvStop.say },
        { wait: 120000 }
      ], answer: S.csvStop.answer },

      { match: REQ.old, agent: 'claude', steps: [], answer: S.old.answer },

      { match: REQ.agents, agent: 'claude', steps: [
        { think: S.agents.think },
        { agent: { type: 'Explore', description: S.agents.desc, prompt: S.agents.prompt, model: 'claude-haiku-5-5', ms: 74000, steps: [
          { say: S.agents.say },
          { grep: 'function ', path: 'src', out: 'src/cart.js:2:function subtotal(items) {\nsrc/cart.js:6:function applyCoupon(total, coupon) {\nsrc/cart.js:12:function total(items, coupon) {' },
          { read: 'test/cart.test.js' },
          { read: 'test/coupon.test.js' },
          { say: S.agents.found }
        ] } }
      ], answer: S.agents.answer, usage: { input: 2100, output: 900, cache: 52000 } },

      { match: REQ.coverage, agent: 'claude', steps: [
        { think: S.coverage.think },
        { ask: 'Bash', input: { command: 'npm run coverage', description: S.coverage.desc }, then: 'ℹ start of coverage report\nℹ file        | line % | branch % | funcs %\nℹ src/cart.js |  100.00 |   100.00 |  100.00\nℹ end of coverage report' }
      ], answer: S.coverage.answer },

      { match: REQ.setting, agent: 'claude', steps: [
        { settings: 'contextResetTokens', value: 400000 }
      ], answer: S.setting.answer },

      // '분기 합치기' is the tool name the server itself gives this card (live-view.js); it is the same in every language
      { match: REQ.merge, agent: 'claude', steps: [
        { ask: '분기 합치기', input: { description: mergeCard, branch: '5c1e9a40-2f7b-4d1a-9b8e-3a6f0c2d7e11', folder: project, files: ['src/cart.js', 'test/coupon.test.js'] } }
      ], answer: S.merge.answer },

      { match: REQ.running, agent: 'claude', steps: [
        { think: S.running.think },
        { read: 'src/payment.js' },
        { grep: 'retry', path: 'src', out: S.running.none },
        { say: S.running.say },
        { hold: 'running' }
      ], answer: S.running.answer },

      { match: REQ.changelog, agent: 'claude', steps: [
        { exec: 'git -C ..\\shop-cart log --oneline -120', desc: S.changelog.desc, out: LONG_LOG, ms: 400 },
        { write: 'CHANGELOG.md', text: S.changelog.text }
      ], answer: S.changelog.answer },
      { match: REQ.changelog2, agent: 'claude', steps: [
        { note: S.changelog.note, conversation: D.names.readme }
      ], answer: S.changelog.answer2 },

      { match: REQ.manySteps, agent: 'claude', fast: true, steps: [
        ...Array.from({ length: 500 }, (_, i) => ({ read: 'examples/cart-' + (i + 1) + '.json', out: JSON.stringify({ example: i + 1, quantity: 2 }) })),
        { exec: 'node scripts/check-examples.js', desc: lang === 'en' ? 'Check the cart examples' : '장바구니 예제 확인', out: lang === 'en' ? '500/500 examples passed' : '예제 500/500개 통과', ms: 80 },
        { exec: 'npm test', desc: S.fix.test, out: L.TEST_PASS5, ms: 120 },
        { exec: 'git status --short', desc: lang === 'en' ? 'Check for changes' : '변경 파일 확인', out: '', ms: 80 }
      ], answer: lang === 'en' ? 'All 500 examples and all five tests passed. No files changed.' : '예제 500개와 테스트 5개가 모두 통과했습니다. 바뀐 파일은 없습니다.' },

      // the server writes the mark of an automatic review in the window's language (live-view.js maybeAutoReview)
      { match: lang === 'en' ? '[Auto review]' : '[자동 검토]', agent: 'claude', steps: [{ read: 'README.md' }], answer: S.review2.answer },

      // the side pane's terminal shots (shots.js side-pane-terminal-ask, side-pane-terminal-output). The first runs git push in a
      // terminal tab through the window's terminal tool and asks the user to type (it waits there until the shot stops the turn);
      // the second is a Codex turn through app-server whose npm test output comes line by line and stays at work until the shot
      // releases it (capture.js { release: 'termout' }).
      { match: REQ.termAsk, agent: 'claude', steps: [
        { say: S.termAsk.say },
        { terminal: 'run', command: 'git push origin main', timeout_sec: 2 },
        { terminal: 'ask_user', message: S.termAsk.message, timeout_sec: 600 }
      ], answer: S.termAsk.answer },
      { match: REQ.termOut, agent: 'codex', steps: [
        { say: S.termOut.say },
        { exec: 'npm test', stream: [NPM_HEAD, ...passLines.filter(l => l.startsWith('✔')).map(l => l + '\n')], chunkMs: 200, holdAt: 'termout',
          tail: passLines.filter(l => !l.startsWith('✔')).join('\n') + '\n' }
      ], answer: S.termOut.answer }
    ];
  }

  function writeProject(project) {
    for (const [rel, text] of Object.entries(FILES)) {
      const f = path.join(project, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
    }
    const att = path.join(path.dirname(project), 'attach');
    fs.mkdirSync(att, { recursive: true });
    fs.writeFileSync(path.join(att, D.attach.png), PNG);
    fs.writeFileSync(path.join(att, D.attach.csv), D.attach.csvText);
  }

  const fallback = who => S.fallback(who === 'claude' ? 'Claude' : who === 'codex' ? 'Codex' : 'Antigravity');
  // what the side pane shots wait for on the screen: the last line of npm test in a shell, and the last test name Codex's command prints
  D.term = { shellDone: 'duration_ms', execLast: passLines.filter(l => l.startsWith('✔')).pop().replace(/^✔ /, '').replace(/ \(.*$/, ''), push: 'Username for', site: L.SITE.title };
  return { lang: lang === 'en' ? 'en' : 'ko', REQ, D, PTY, sitePage, scenarios, writeProject, fallbacks: { claude: fallback('claude'), codex: fallback('codex'), antigravity: fallback('antigravity') } };
}

module.exports = { world };
