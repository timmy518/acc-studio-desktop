# docs-shots: 문서용 화면 그림 만들기

[English](README.md) | **한국어**

`node scripts/docs-shots/capture.js --only desktop-*`는 데스크톱 실행 파일에 내장하는 한영 연결 화면을 Chrome에서 엽니다. 연결 정보는 시연용입니다. 설치 전과 완료 화면은 .NET Framework의 C# 컴파일러로 실제 Windows 창과 촬영 코드만 빌드해 찍습니다. 설치 기능과 배포 파일은 포함하지 않습니다. 화면의 글자를 검사한 뒤에만 그림을 기록합니다. 이 항목들만 찍으면 시연용 대화 서버와 가상 드라이브를 만들지 않습니다.

문서에 넣는 화면 그림 `docs/images/<ko|en>/dark/<이름>.png`와 언어별 그림 목록 `docs/images/<ko|en>/catalog.md`를 처음부터 다시 만드는 도구입니다. 한국어 화면과 영어 화면을 각각 찍습니다. 창의 화면 테마는 하나(1.4.0부터)라서 그림도 이름마다 한 장이고, 폴더 이름 `dark`는 문서의 링크가 그 경로를 쓰기 때문에 예전 그대로 둡니다. 실제 모델을 부르지 않고, 이 PC의 실제 대화 기록도 읽지 않습니다.

## 전제

- Windows 10/11
- Google Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`, 다른 곳이면 환경변수 `CHROME_BIN`)
- Node 24 이상 (내장 WebSocket과 `node:sqlite`를 씁니다. 외부 패키지는 필요 없습니다)
- `git`이 PATH에 있을 것 (시연 프로젝트를 git 저장소로 만들고, 스냅샷이 git 트리를 씁니다)
- 포트 47881이 비어 있을 것
- 드라이브 문자 W:~P: 중 하나가 비어 있을 것 (아래 「무엇을 하는가」 참고)

## 쓰는 법

저장소 맨 위 폴더에서:

```
node scripts/docs-shots/capture.js                    두 언어 전부
node scripts/docs-shots/capture.js --lang en          한 언어만 (ko | en | all, 기본 all)
node scripts/docs-shots/capture.js --only chat-overview,versions-*   일부만 (이름 끝의 *는 앞부분 일치)
node scripts/docs-shots/capture.js --out <폴더>       docs/images 대신 <폴더>/<언어>/에 씀 (저장소의 그림을 건드리지 않고 시험해 볼 때)
node scripts/docs-shots/capture.js --keep             끝난 뒤 마지막 언어의 시연 서버를 띄워 둠 (Ctrl+C로 끝냄)
node scripts/docs-shots/capture.js --reuse --only …   --keep으로 띄워 둔 서버에 다시 찍기만 함 (시연 자료를 다시 만들지 않아 빠름)
node scripts/docs-shots/capture.js --catalog-only     그림은 그대로 두고 그림 목록만 다시 씀 (shots.js나 shots.en.js의 글을 고쳤을 때)
node scripts/docs-shots/capture.js --lang-report      언어 검사에 떨어진 그림도 찍고, 떨어진 내용을 목록으로 남김 (전수 조사용. --out과 함께 쓰기)
```

- 출력: 그림마다 `docs/images/<언어>/dark/<이름>.png`, 언어마다 `docs/images/<언어>/catalog.md` 하나와 언어 검사 기록 `docs/images/<언어>/lang-check.json`(아래 「언어 검사」). 그림 목록은 매번 `shots.js`(한국어)와 `shots.en.js`(영어)에서 다시 씁니다.
- 걸리는 시간: 이 PC에서 언어마다 약 9분(시연 자료 만들기 약 50초와 그림 102장)입니다. 옵션 없이 돌리면 한국어를 끝낸 뒤 영어를 찍습니다. 한 번에 10분 넘게 돌릴 수 없는 곳에서는 `--only`로 나눠 찍어도 됩니다(나눌 때마다 시연 자료를 새로 만듭니다).
- `--only` 없이 돌리면 `shots.js`에 더는 없는 그림 파일을 그 언어의 폴더에서 지우고, 예전 라이트 테마 폴더(`docs/images/<언어>/light`)도 지웁니다.
- 준비 단계가 무언가를 찾지 못하거나 기다림이 시간을 넘기면 `  !` 줄을 찍고, 끝에 그런 그림을 「with warnings」로 모아 알려 줍니다. 그림은 찍혔어도 뜻이 달라졌을 수 있으니 열어 봅니다.
- `--reuse`는 띄워 둔 서버와 같은 언어로만 찍습니다(`--lang`을 다르게 주면 거절합니다). 해시 비밀번호 그림(`server: 'hash'`)은 서버를 다시 띄워야 해서 `--reuse`로는 찍을 수 없습니다.
- `--catalog-only`도 `--lang`과 `--out`을 따릅니다.
- 끝나면 서버와 Chrome을 끄고, 드라이브 문자와 임시 폴더를 지웁니다. 실패한 그림이 있으면 종료 코드 2입니다(언어 검사에 떨어진 그림도 실패로 셉니다).
- `--keep`으로 띄운 서버는 브라우저로 `http://127.0.0.1:47881`을 열어 직접 둘러볼 수 있습니다.

## 무엇을 하는가

언어마다 다음을 차례로 합니다.

1. `%TEMP%\agentchat-docs-shots` 폴더를 비어 있는 드라이브 문자(보통 `W:`)에 `subst`로 붙입니다. 그림에 나오는 경로가 `W:\shop-cart`처럼 짧고, 사용자 폴더 이름이 드러나지 않게 하려는 것입니다.
2. `W:\_demo`에 상태 폴더·공유 기록·가짜 CLI와 그 언어의 시나리오(`scenarios.json`)를, `W:\shop-cart`에 가상의 작은 Node 프로젝트(장바구니 합계 계산과 설계 메모 `docs/rounding.md`)를 만듭니다. 비밀번호 폴더는 실제 설치와 같은 배치로 `W:\acc-studio\access`에 둡니다(저장소 자신의 `access` 폴더에는 쓰지 않습니다. 쓰고 있는 비밀번호가 들어 있을 수 있어서입니다). 창의 언어 설정(`settings.lang`)과 `AGENTCHAT_LANG`을 그 언어로 정합니다.
3. `demo-server.js`로 서버(`src/server/live-view.js`)를 포트 47881에 띄웁니다. 이 래퍼는 컴퓨터 이름을 `DEMO-PC`로, 계정 이름을 `demo`로, 네트워크 주소를 `192.0.2.20`으로 바꿉니다. 또 `AGENTCHAT_PROJECTS_SEED`를 없는 파일로 정해, 이 PC의 `projects.local.json`이 있어도 시연 서버의 등록부에 들어가지 않게 합니다. 서버의 환경변수도 꼭 필요한 것만 남기고 홈 폴더를 `W:\_demo\home`으로 돌립니다(이 PC의 Claude·Codex 세션 목록을 가져오지 않게).
4. `capture.js`의 `seed()`가 서버 API로 시연 대화를 만듭니다: Claude 버그 수정·쿠폰 테스트·Codex에게 위임, 세 모델에 함께 보낸 질문과 알림(컨텍스트 사용률 그림의 값이 이 대화의 턴들에서 나옵니다), Codex README 수정과 Claude 자동 검토, Antigravity 의존성 점검, 실패한 Codex 턴, 고정한 대화와 그 대화에서 작업 중에 「중단」으로 멈춘 턴(가짜 Claude가 답 일부를 보낸 뒤 `/api/stop`), 숨긴 대화, 등록하지 않은 폴더(`W:\shop-docs`)의 대화(긴 명령 출력, 다른 대화에 남긴 알림), 고정 지시문, 예약, 팀, 프로젝트 묶음.
   모델의 행동은 `world.js`의 시나리오대로 `demo-cli.js`(가짜 claude/codex/agy)가 흉내 냅니다. 파일 수정·명령 출력·승인 요청·설정 변경·위임·알림이 실제 서버 경로로 들어갑니다. 서버가 Claude 모델의 컨텍스트 창 크기를 읽는 `claude -p /context`에도 모델 호출 없이 답합니다.
   보조 세션 그림(`chat-child-sessions`, `chat-child-log`)의 자료는 `seed()`가 아니라 찍기 직전에 만듭니다. 준비 단계 `{ helpers: 'readme' }`가 「README 설치 안내」의 Codex 세션 아래에 보조 세션 세 개의 Codex 세션 파일(rollout)을 `W:\_demo\home\.codex\sessions`에 쓰고, `{ helpers: null }`이 찍은 뒤 지웁니다(이름과 글은 `world.js`의 `D.helpers`). 그래서 다른 그림에는 보조 세션이 나오지 않습니다.
5. 헤드리스 Chrome을 DevTools 프로토콜(CDP)로 몰아 `shots.js`의 그림을 차례로 찍습니다. 그림마다 브라우저 저장소를 비운 깨끗한 페이지에서 준비 단계를 거친 뒤 찍습니다.
6. 승인 카드·실행 중 카드처럼 「지금 진행 중」이어야 하는 그림(`live: true`)은 뒤쪽에 찍고, 그때 기다리는 턴을 띄웁니다. 그다음에 `late: true`인 그림을 찍습니다. 다른 그림에 나오면 안 되는 턴을 시연 대화에 더하는 그림(옆 패널의 터미널 입력 요청, 다른 대화의 입력 대기, Codex 실행 출력)이고, 찍기 전에 기다리던 턴을 먼저 끝냅니다.
7. `server: 'hash'`인 그림(해시 비밀번호 로그인)은 맨 끝에 찍습니다. 그 전에 시연 비밀번호를 해시(`login-auth.json`)로 저장하고 서버를 한 번 다시 띄웁니다.
8. 그 언어의 그림 목록을 쓰고, 서버를 끄고 드라이브 문자와 임시 폴더를 지운 뒤 다음 언어로 넘어갑니다.

## 영어 화면과 영어 글

- 영어 그림은 화면도 시연 내용도 영어입니다. 화면은 창의 언어 설정으로, 시연 대화·파일·프로젝트 이름은 `world.js`의 영어 세계(`world('en')`)로 바뀝니다. 영어 세계는 한국어 세계를 문장마다 옮긴 것이라 두 언어판 문서가 같은 장면을 설명합니다.
- 화면 글자를 찾는 단계는 한국어 글자를 직접 쓰지 않고 `ui.js`의 `ui('한국어 키')`로 그 실행 언어의 글자를 얻습니다(영어 사전 `web/i18n/en.json`, `src/i18n/en.json`). 단계가 찾은 키에 영어가 없으면 실행이 끝날 때 목록으로 알려 줍니다.
- `ui.js`는 사전의 두 표식을 제품과 같이 읽습니다. `'{0} {0|step|steps}'`처럼 쓴 번역은 수에 맞는 낱말을 고르고(`ui()`는 `src/server/i18n.js`의 `fill`을 그대로 써서 채우므로 `ui('바뀌는 파일 {0}개: {1}', 2, …)`는 `2 files change: …`), `uiRe()`는 두 낱말 어느 쪽에나 맞습니다. 키에 붙은 메모(`'고정{#묶음}'`)는 화면에 나오지 않습니다(영어 `Pinned`, 한국어 `고정`).
- 창이 모델에게 쓰는 글도 영어입니다. 1.6.1부터 서버가 알림의 머리, 위임 작업, 자동 검토와 그 기본 지시문, 「모델에 전달한 맥락」 앞쪽의 창 안내, 「에이전트 구성」에 기록되는 기본값을 창의 언어로 씁니다. 그 전에는 영어 그림에도 이것들이 한국어로 남았습니다.
- 영어 그림 목록의 글(제목, 설명, 만든 방법)은 `shots.en.js`에서 읽습니다. 항목이나 칸이 없으면 한국어 글로 대신 쓰고, 목록을 쓸 때 빠진 칸 수를 경고합니다. `tests/docs-check-test.js`는 그림마다 영어 글이 있는지 확인합니다.
- 프로젝트 메모리 폴더가 겹치는 그림(`chat-panel-projects-clash`)은 `world.js`의 `D.clashFolders`를 씁니다. 한국어는 길이가 같은 한글 이름 폴더, 영어는 공백과 하이픈만 다른 이름(`shop admin`, `shop-admin`)이고, 둘 다 같은 규칙으로 겹칩니다.

## 언어 검사

그림마다 찍기 바로 전에 언어를 검사합니다(`lang-scan.js`, 페이지 안에서 돎).

- **영어 그림에는 한글이 보이면 안 됩니다.** 그림 영역에 그려진 것을 봅니다: 글자, 입력 칸의 값이나 자리 표시 글, 선택 상자에 보이는 선택지. 글자의 일부라도 그림 영역과 그 글자를 자르는 모든 상자(스크롤 영역, `overflow`) 안에 있고, 보이는 상태(`display: none`, `visibility: hidden`, 불투명도 0, 투명한 색이 아님)면 셉니다. 다른 요소 밑에 가려졌는지는 보지 않고, 페이지 안의 그림은 읽지 못합니다(브라우저 탭의 시연 사이트는 `world.js` `sitePage()`의 원문으로 검사합니다).
- **두 언어 모두:** 창이 그 실행 언어여야 합니다(`window.I18N.lang`).
- 어떤 언어의 이름을 그 언어로 쓴 것(언어 고르기의 「한국어」)은 늘 허용합니다. 그림의 주제상 꼭 남아야 하는 글은 그 그림의 `langAllow`(정확한 문자열이나 RegExp)에 적을 수 있습니다. 시연이나 서버가 영어로 쓸 수 있는 글에는 쓰지 않습니다.
- 떨어진 그림은 **쓰지 않습니다.** 찾은 글과 위치(`Korean in the picture: "…" (div#list > div.card …)`)를 찍고 그 그림을 실패로 세며, 예전 그림은 그대로 둡니다. 원인을 고칩니다: `world.js`의 시연 글(두 세계 모두), 그림의 `intercept` 응답, 화면이나 서버의 글(화면 글자는 `T()`, 모델에게 쓰는 글은 `live-view.js`의 `byLang`).
- `--lang-report`는 그래도 그림을 찍고, 찾은 것을 모두 `<출력>/<언어>/lang-report.json`에 씁니다. `--out`과 함께 쓰면 그림 전체를 한 번에 조사할 수 있습니다.
- 통과한 그림은 SHA-256으로 `docs/images/<언어>/lang-check.json`에 기록됩니다(`--only`로 찍으면 그 그림만 고치고, 전체 촬영은 없어진 그림을 뺍니다). `npm run docs:check`는 이 기록에 없거나 기록과 다른 그림을 오류로 알리므로, 검사를 거치지 않았거나 떨어졌거나 손으로 고친 그림이 모르는 새 문서에 들어가지 않습니다.

## 그림을 더하는 법

`shots.js`에 항목을 하나 더합니다. 필드는 파일 맨 위 주석에 있습니다. 요점:

```js
{ name: 'chat-something',            // 파일 이름 (영문 소문자와 -). 문서도 같은 이름을 씀
  title: '무슨 화면', desc: '무엇이 찍혔는지 구체적으로',   // 한국어 그림 목록에 들어감
  url: '/#c=@fix',                   // @fix = seed()가 만든 대화의 root (fix·rounding·readme·outdated·deploy·csv·old·docs)
  width: 1366, height: 860,          // 페이지 크기
  prep: [{ click: '#toolsBtn' }, { click: '#usageBtn', wait: 900 }],   // 누를 것·열 것
  clip: '#drawer > .panel' }         // 이 요소만 잘라 찍음 (없으면 화면 전체)
```

그리고 `shots.en.js`에 같은 이름으로 영어 글을 넣습니다.

```js
'chat-something': { title: 'Which screen', desc: 'What exactly is in the picture' },
```

- 단계에서 화면 글자로 요소를 고를 때는 `ui('한국어 키')`나 `uiRe()`를, 시연 내용으로 고를 때는 `D.m.*`처럼 `world.js`가 주는 값을 씁니다. 한국어 글자를 그대로 쓰면 영어 화면에서 찾지 못합니다.
- 확대 그림(패널·카드)은 `clip`으로 그 영역만 자릅니다.
- 그림에는 아무것도 덧그리지 않습니다. README 맨 위 그림을 포함해 번호 원·동그라미·강조 테두리를 넣지 않습니다(사용자 지시, 2026-12-10). 각 부분은 문서의 글로 설명하고, 보여 줘야 하는 부분은 그 부분의 확대 그림을 따로 찍습니다. `capture.js`는 `marks`가 있는 그림을 거부합니다.
- 그림은 그 언어판의 언어로 찍습니다(사용자 지시, 2026-12-11). 한국어가 보이는 영어 그림은 쓰지 않습니다(「언어 검사」 참고). 새 그림에 보이는 글은 모두 그 실행의 세계나 화면 언어에서 나와야 합니다.
- 화면 테마는 하나입니다. `capture.js`는 예전의 `themes` 표시가 남은 그림과 같은 이름이 두 번 나오는 목록을 거부합니다.
- 가짜 CLI로 만들 수 없는 화면은 `intercept: { '/api/경로': 응답 }`으로 페이지가 받는 응답을 바꿔 채웁니다. 응답 안의 글은 `lang === 'en' ? … : …`처럼 실행 언어에 맞춥니다. 그렇게 만든 그림은 그림 목록에 「가로채기」로 표시됩니다. 서버 경로로 상황만 흉내 낸 그림은 `how: '재현: …'`을 적고, 영어는 `shots.en.js`의 `how`에 적습니다.
- 새 시연 상황이 필요하면 `world.js`의 한국어 세계와 영어 세계 양쪽에 요청 글(`REQ`)과 문장을, `scenarios()`에 시나리오를, `capture.js`의 `seed()`에 보내는 순서를 더합니다.
- 고친 뒤 빨리 확인하려면 `--keep`으로 한 번 띄워 두고 `--reuse --only 이름`으로 다시 찍습니다.

환경변수 `DOCS_SHOTS_DEBUG=1`을 주면 그림마다 여는 주소, 준비 단계, 자르는 영역, `eval` 결과를 찍어 줍니다.

찍은 그림은 두 언어 모두 직접 열어서 글자가 읽히는지, 겹치거나 잘린 데가 없는지 확인합니다.

### 옆 패널의 탭

옆 패널(`web/side-pane.js`) 그림은 준비 단계 `{ pane: 종류, args, ready, readyJs }`로 탭을 엽니다. 답 안의 파일 링크를 누를 때와 같이 페이지의 `SidePane.open(종류, args, { focus, show })`를 부르고, `args` 안의 `'@conv'`·`'@cwd'`는 고른 대화의 root와 작업 폴더로, `'@term:<shell|run|exec>'`는 그 종류에서 가장 최근에 실행 중인 터미널의 id로, `'@browser'`는 마지막 `{ browserOpen }` 단계가 연 서버 탭으로 바뀝니다. 그 뒤 보이는 탭 안에 `ready` 선택자가 나타나고, `readyJs`(식. `h`가 그 탭의 영역)를 주었으면 그것이 참이 될 때까지 기다립니다. 등록되지 않은 종류(그 시연에서 기능이 꺼져 있음)면 `  !` 줄로 알립니다. `shots.js`에서는 도우미를 씁니다.

```js
prep: paneFile('src/cart.js')                                   // 파일 탭 (작업 폴더 기준 경로)
prep: paneFile('docs/rounding.md', { view: 'source' })          // 연 뒤 보기 단추 하나를 누름 (source | preview | diff)
prep: sidePane('termout', { id: '@term:exec' }, TERM_READY, { readyJs: termShows('…') })   // 다른 종류: 종류, args, ready, 선택 사항
```

터미널 그림(`side-pane-terminal`, `side-pane-terminal-ask`, `side-pane-terminal-output`)은 이 PC에 셸·node-pty·Codex가 없어도 찍힙니다. `capture.js`가 시연 서버의 `AGENT_CHAT_TERMINAL_PROVIDER`를 `demo-pty.js`로 정하기 때문입니다. 이것은 프로세스를 띄우지 않고 정해진 글만 내는 가짜 터미널로, PowerShell처럼 보이고(`PS W:\shop-cart> `) `world.js`의 `PTY`(`W:\_demo\pty.json`에 씀)대로 출력합니다. 사용자가 연 셸에서는 `git status -s`와 `npm test`, 모델이 실행한 명령으로는 `git push origin main`의 프롬프트입니다. 단계 `{ termInput }`·`{ waitTerm }`·`{ closeTerms }`가 터미널에 입력하고, 출력을 기다리고, 찍은 뒤 모든 터미널을 닫습니다(실행 중인 터미널이 남으면 뒤의 옆 패널 그림에 탭으로 다시 나옵니다). 입력 요청 그림은 가짜 Claude의 자동 턴이 창의 터미널 도구를 부르는 장면이고(시나리오의 `{ terminal: 'run' | 'ask_user' }`, 실제 `/api/agent/terminal` 경로), 「실행 출력」 그림은 app-server 방식으로 돈 Codex 턴입니다(그 그림에서만 `codexRunner: 'appserver'`). 이때 `demo-cli.js`가 `codex app-server`처럼 답하며 명령 출력을 한 줄씩 보내고, 그림의 `{ release: 'termout' }`까지 기다립니다.

브라우저 그림(`side-pane-browser`)에는 Google Chrome 또는 Chromium이 있어야 합니다. 시연 서버가 직접 화면 없이 띄우고, 프로필은 `W:\_demo\state\browser-profile`에 따로 둡니다(홈 폴더를 `W:\_demo\home`으로 돌려도 지장이 없습니다). 여는 페이지는 `capture.js`가 이 PC 안에서만(루프백) 내는 시연 사이트(`startSite`, `world.js` `sitePage()`의 장바구니 페이지, 실행 언어)이고, 주소창이 `http://localhost:5173/`로 보이도록 포트 5173을 씁니다. 그 포트가 쓰이고 있으면 다른 포트를 쓰고 `  !` 줄로 알립니다. 그림은 그림 스트림이 탭 폭 그대로의 화면을 보내고 페이지 제목이 들어온 뒤 1.5초를 더 기다려 찍고, 서버 탭은 모든 창에 보이므로 찍은 뒤 닫습니다(`{ browserClose: true }`). `{ browserOpen }`은 그때 화면에 고른 대화의 탭으로 엽니다(옆 패널은 탭을 대화마다 따로 보여 줍니다).

## 알아 둘 함정

- 헤드리스 Chrome은 창 폭이 500px보다 좁으면 500px로 그린 뒤 자릅니다. 폭은 `Emulation.setDeviceMetricsOverride`로 정합니다(`cdp.js`).
- 최상위 창을 스크롤한 뒤 찍으면 검게 나옵니다. 페이지 안의 스크롤 영역(`#scroll` 등)을 스크롤합니다(`prep`의 `scroll`).
- `/#c=a`에서 `/#c=b`로 가면 해시만 바뀌어 페이지가 다시 읽히지 않습니다. `cdp.js`는 매번 빈 페이지를 거쳐 엽니다.
- 화면 언어는 서버 하나에 한 값이라, 한 시연 서버에서 두 언어를 섞어 찍을 수 없습니다. 그래서 언어마다 시연 자료를 새로 만들고 서버를 따로 띄웁니다.
- 네이티브 선택 상자(`<select>`)의 펼친 목록과 브라우저의 확인 창은 화면 그림에 나오지 않습니다.
- 중지·실패한 턴의 카드는 진행 카드(`#live`)가 아니라 대화 목록 안(`#list .card.ended.stopped`, `.failed`)에 그 턴의 기록으로 다시 그려집니다. 찍을 때는 그 카드를 기다립니다.

## 문서에 그림 넣기

문서에는 문서와 같은 언어의 그림 한 장(`images/<언어>/dark/<이름>.png`)을 블록으로, 제 크기대로 넣습니다. 쪽 폭보다 좁은 그림은 그 픽셀 폭으로, 넓은 그림은 쪽 폭 전체로 나옵니다. 블록은 손으로 쓰지 않고 도구로 만듭니다.

```
node scripts/docs/embed.js               옛 형식 그림 줄을 블록으로, 예전 라이트·다크 한 쌍 블록과 라이트 그림을 가리키는
                                         블록을 다크 그림 한 장짜리 블록으로 바꾸고, 언어 전환 줄을 넣음
node scripts/docs/embed.js --relayout    그림 폭이 바뀐 뒤 블록의 폭을 다시 계산
npm run docs:check                       두 언어판의 구조·링크·그림을 검사
```

- 한국어 문서에 `![설명](../images/<이름>.png)` 한 줄을 쓰고 `embed.js`를 돌리면 `images/ko/dark` 블록이 됩니다. 영어 문서도 같은 방식으로 `images/en/dark` 블록이 됩니다.
- 그림을 더하거나 바꾸면 한국어판과 영어판 문서에 같은 순서로 넣습니다. `npm run docs:check`는 그림 순서가 다르거나, 그림이 없거나(두 언어 모두), `docs/images`의 PNG를 어느 문서나 그림 목록도 쓰지 않거나, 라이트 테마의 흔적(라이트·다크 한 쌍 블록, `light` 폴더의 그림, 라이트 그림을 가리키는 블록)이 남아 있거나, 그림이 그 언어의 `lang-check.json`에 없거나 기록과 다르면 오류로 알립니다.
- 이 설명서를 고칠 때도 한국어판(`README.ko.md`)과 영어판(`README.md`)을 함께 고치고 `npm run docs:stamp`로 기록합니다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `capture.js` | 언어마다 전체 순서(드라이브·서버·시연 자료·촬영·정리)와 언어별 그림 목록 쓰기 |
| `shots.js` | 그림 목록(선언형)과 한국어 그림 목록의 글 |
| `shots.en.js` | 영어 그림 목록의 글(그림 이름별) |
| `world.js` | 가상 프로젝트 파일, 요청 글, 가짜 모델의 시나리오 (한국어 세계와 영어 세계) |
| `ui.js` | 실행 언어의 화면 글자(영어 사전에서 찾음. 수·메모 표식은 제품과 같이 다룸) |
| `lang-scan.js` | 그림의 언어 검사(찍기 전에 페이지 안에서 돎)와 그 결과가 실행 언어에서 뜻하는 것 |
| `demo-cli.js` | 가짜 claude/codex/agy (시나리오를 실제 CLI 출력 형식으로 흉내) |
| `demo-server.js` | 컴퓨터 이름 등을 중립값으로 바꾸고 등록부 시드를 막은 뒤 서버를 띄우는 래퍼 |
| `cdp.js` | 헤드리스 Chrome과 DevTools 프로토콜 |
