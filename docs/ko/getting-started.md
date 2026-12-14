# 설치와 초기 설정

[English](../en/getting-started.md) | **한국어**

> 기준: 2026-12-11 · 1.6.1

이 문서를 처음부터 따라 하면 프로그램을 받아 첫 대화를 보내고 작업 기록을 보는 데까지 갑니다. 처음 쓰는 사람이 직접 손봐야 하는 부분(훅 등록)과 필요하면 바꾸는 것(기본 작업 폴더, 프로젝트 목록 미리 넣기)도 숨기지 않고 적습니다. 실행 방식 네 가지의 차이와 다른 기기에서 접속하는 방법, 업데이트와 삭제도 다룹니다.

**Windows 앱** 설치는 [데스크톱 안내](desktop.md)를 참고하세요. 이 문서는 데스크톱 저장소에 포함된 서버를 소스에서 실행하는 방법을 설명합니다.

## 목차

- [준비물](#준비물)
- [받기와 설치](#받기와-설치)
  - [jj와 Dolt 함께 설치](#jj와-dolt-함께-설치)
- [첫 실행](#첫-실행)
- [처음 쓰는 사람이 직접 손봐야 하는 것](#처음-쓰는-사람이-직접-손봐야-하는-것)
- [훅 등록하기 (공유 기록)](#훅-등록하기-공유-기록)
- [첫 대화 보내기](#첫-대화-보내기)
- [작업 기록 보기](#작업-기록-보기)
- [실행 방식 네 가지](#실행-방식-네-가지)
- [격리 시험판으로 먼저 해 보기](#격리-시험판으로-먼저-해-보기)
- [다른 기기에서 접속하기](#다른-기기에서-접속하기)
- [NAS 없이 쓰기](#nas-없이-쓰기)
- [나중에 NAS를 더하기](#나중에-nas를-더하기)
- [업데이트하기](#업데이트하기)
- [지우기](#지우기)
- [관련 문서](#관련-문서)
- [근거 코드](#근거-코드)

## 준비물

### Node.js

- **Node.js 24와 npm**이 필요합니다. 서버는 Node에 들어 있는 `node:sqlite`를 씁니다. 작성자는 v24.21.0을 쓰고, NAS용 Docker 이미지도 `node:24`입니다. 시험한 것은 24뿐이라 더 낮은 버전은 막아 두었습니다. Node 24보다 낮으면 서버와 `bin/` 아래 실행 파일이 필요한 버전을 알려 주고 바로 끝납니다(종료 코드 1). `package.json`의 `engines`에도 `"node": ">=24"`로 적혀 있어, 낮은 버전으로 `npm ci`를 하면 npm이 경고합니다.
- 확인: `node --version`

### 모델 CLI (하나 이상)

이 프로그램은 모델을 직접 부르지 않고, 이 PC에 설치된 CLI를 실행합니다. 쓰려는 모델의 CLI를 설치하고 구독 계정으로 로그인해 둡니다. 설치 방법은 각 CLI의 공식 안내를 따릅니다.

| CLI | 버전 확인 | 로그인 상태 확인 | 로그인 |
|---|---|---|---|
| Claude Code CLI (`claude`) | `claude --version` | `claude auth status` | `claude auth login` |
| Codex CLI (`codex`) | `codex --version` | `codex login status` | `codex login` |
| Antigravity CLI (`agy`) | `agy --version` | `agy usage` (계정 한도가 나오는지) | agy의 안내를 따릅니다(이 문서에서 확인하지 못함) |

`agy models`로 모델 목록이 나오면 서버도 같은 명령으로 Antigravity 모델 목록을 읽을 수 있습니다.

**CLI를 찾는 위치.** 서버는 다음 위치를 먼저 보고, 없으면 이름(`claude`, `codex`, `agy`)만으로 실행합니다.

| CLI | 먼저 보는 위치 | 직접 지정 |
|---|---|---|
| Claude | `%USERPROFILE%\.local\bin\claude.exe` (또는 `claude`) | 환경변수 `CLAUDE_BIN` |
| Codex | `%APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe` | 환경변수 `CODEX_BIN` |
| Antigravity | `%LOCALAPPDATA%\agy\bin\agy.exe` | 환경변수 `AGY_BIN` |

위치에서 찾지 못하면 일부 기능이 꺼집니다. 코드는 실제 파일이 있는지로 "이 PC에 그 CLI가 있다"를 판단합니다. 예를 들어 Claude 한도 읽기·모델 이름 읽기·자동 업데이트는 `CLAUDE_BIN` 파일이 있어야 돌고, Codex·Antigravity는 파일이 없으면 위임 대상에서 빠집니다. Antigravity는 사용량 패널의 한도 표시, 「…에게 검토시키기」 버튼, 「여러 모델」 목록에서도 빠집니다(입력줄의 「Antigravity」 버튼 자체는 남습니다). 다른 곳에 설치했다면 세 환경변수에 실행 파일의 전체 경로를 넣고 서버를 띄웁니다. 서버가 실제로 쓰는 경로는 시작할 때 콘솔에 `claude: …`, `codex: …`, `antigravity: …`로 찍힙니다.

**API 키 환경변수는 서버가 지웁니다.** `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CODEX_API_KEY` 같은 변수가 있으면 CLI가 구독 대신 키로 과금할 수 있습니다. 그래서 서버는 시작할 때 이런 API 과금 환경변수 16개를 자기 환경에서 지우고, 지운 이름을 콘솔에 한 줄로 적습니다(값은 적지 않습니다). 서버가 띄우는 CLI는 이 변수를 물려받지 않습니다. 일부러 키로 쓰려면 `AGENTCHAT_ALLOW_API_KEYS=1`을 주고 띄웁니다. 다만 CLI에 API 키로 로그인해 두었다면 서버가 막지 못하니, 위 표의 명령(`codex login status` 등)으로 각 CLI가 구독 계정으로 로그인돼 있는지 확인하세요. 지우는 변수 목록은 [settings-env.md](settings-env.md#5-4-모델-cli)에, 자세한 것은 [operations.md](operations.md#과금-주의)에 있습니다.

### 선택 도구

설치돼 있으면 자동으로 찾아 씁니다. 없어도 대화는 됩니다.

| 도구 | 쓰이는 곳 |
|---|---|
| `git` | 작업 폴더의 변경 파일 목록, 스냅샷, 프로젝트 자동 푸시 |
| `jj` (Jujutsu) | 작업 기록의 분기 저장소. 없으면 `npm ci`가 프로그램 폴더에 함께 설치합니다([jj와 Dolt 함께 설치](#jj와-dolt-함께-설치)) |
| `dolt` | 작업 기록의 표 데이터 분기. 없으면 `npm ci`가 프로그램 폴더에 함께 설치합니다 |
| `gh` (GitHub CLI) | GitHub 저장소 연결 |
| `python` | 모델 작업의 계산 명령 |
| `tailscale` | 클러스터 화면의 Tailscale 기기 표시 |
| `node-pty` (npm 꾸러미) | [옆 패널](side-pane.md#무엇으로-도는가)의 터미널 탭. `package.json`에 없는 선택 설치이고, 프로그램 폴더에서 `npm install node-pty`로 넣은 뒤 서버를 다시 시작합니다. 없어도 Codex CLI가 있으면 `codex app-server`로 터미널이 돌고(모델 호출·한도 사용 없음), 둘 다 없으면 터미널 탭이 나오지 않습니다 |
| Microsoft Edge 또는 Google Chrome | [옆 패널](side-pane.md#무엇으로-도는가-브라우저)의 브라우저 탭과 모델의 `browser` 도구. Edge를 먼저 찾고, 없으면 Chrome을 씁니다. Windows에는 보통 Edge가 들어 있습니다 |

서버는 `npm ci`가 설치한 프로그램 폴더의 `tools\bin`을 가장 먼저 찾고, 그다음 PATH와 Windows의 흔한 사용자 설치 폴더를 찾습니다(`%USERPROFILE%\.local\bin`, `%APPDATA%\npm`, `%LOCALAPPDATA%\Microsoft\WinGet\Links`와 WinGet 패키지 폴더, `%LOCALAPPDATA%\Programs\dolt`, `C:\Program Files\Git\cmd`, `C:\Program Files\GitHub CLI`, `C:\Program Files\Tailscale` 등). 다른 곳에 있으면 환경변수 `STUDIO_BIN_<이름>`(예: `STUDIO_BIN_JJ`)에 전체 경로를 넣습니다. 서버가 무엇을 찾았는지는 「도구 ▾」 → 「다기기 클러스터 · NAS · 프로젝트」 화면(`/cluster`)에서 볼 수 있습니다.

## 받기와 설치

```bash
git clone https://github.com/timmy518/acc-studio-desktop.git
cd acc-studio-desktop
npm ci
```

`npm ci`는 순수 JavaScript 패키지 세 개(`acorn`, `mysql2`, `pg`)를 설치하고(네이티브 컴파일은 없습니다), 끝에 작업 기록의 선택 도구 jj와 Dolt를 함께 설치합니다.

### jj와 Dolt 함께 설치

`npm ci`(또는 `npm install`)가 끝날 때 `scripts/install-tools.js`가 돌아 Jujutsu(`jj`) 0.48.0과 Dolt 2.8.0을 프로그램 폴더의 `tools\bin`에 넣습니다. NAS용 Docker 이미지와 같은 버전입니다. 서버는 이 폴더를 가장 먼저 찾으므로 따로 설정할 것은 없습니다. 두 도구가 없어도 대화와 작업 기록은 되고, 있으면 작업 기록의 jj·Dolt 기능(분기 저장소, 표 데이터 분기)을 씁니다([version-control.md](version-control.md)).

- **어디서 받나**: 각 도구의 공식 GitHub 릴리스(`jj-vcs/jj`, `dolthub/dolt`)에서 이 PC에 맞는 파일(Windows·macOS·Linux, x64·arm64)을 받습니다. Windows x64에서는 jj 약 11MB, Dolt 약 39MB를 받고, 풀면 `jj.exe`가 약 32MB, `dolt.exe`가 약 123MB입니다. Dolt는 Windows용 ARM판이 없어 Windows on ARM에서는 x64판을 받습니다(Windows 11이 에뮬레이션으로 실행합니다).
- **검증**: 받은 파일의 SHA-256이 `scripts/tools.json`에 적힌 값(GitHub가 릴리스 파일마다 공개하는 값)과 같을 때만 풀어서 설치합니다. 다르면 아무것도 설치하지 않습니다. 설치한 뒤 `jj --version`, `dolt version`을 한 번 실행해 확인합니다.
- **관리자 권한과 PATH**: 필요 없고, PATH도 바꾸지 않습니다. 그래서 터미널에서 `jj`를 직접 치려면 따로 설치하거나 `tools\bin`을 PATH에 넣습니다.
- **이미 있으면**: 이 PC에 이미 있는 도구(PATH, 위의 기본 설치 위치, `STUDIO_BIN_<이름>`)는 받지 않고 그것을 씁니다. `tools\bin`에 같은 버전이 있어도 받지 않으므로, 두 번째 `npm ci`부터는 아무것도 받지 않습니다.
- **콘솔에 찍히는 것** (예):

  ```
  ACC Studio tools: Jujutsu (jj) 0.48.0, Dolt 2.8.0 into C:\…\acc-studio-desktop\tools\bin
    jj: downloading jj-v0.48.0-x86_64-pc-windows-msvc.zip (10.9 MB)
    jj: installed C:\…\acc-studio-desktop\tools\bin\jj.exe (jj 0.48.0-…)
    dolt: found at C:\…\dolt.exe; left alone (npm run tools -- --force installs ACC Studio's own copy)
  ```

- **실패해도**: 내려받기가 막히면(방화벽, 프록시, 오프라인) 그 도구 줄에 `could not install: …`와 나중에 `npm run tools`로 다시 하라는 안내가 찍히고, `npm ci` 자체는 성공으로 끝납니다.
- **건너뛰기**: `AGENTCHAT_SKIP_TOOLS=1`이면 받지 않습니다. CI(환경변수 `CI`가 있을 때)에서도 받지 않습니다. `npm ci --ignore-scripts`는 이 단계를 아예 돌리지 않습니다.
- **손으로 다시**: `npm run tools`가 같은 일을 다시 합니다. 이미 있는 도구 대신 ACC Studio의 사본을 쓰려면 `npm run tools -- --force`, 한 도구만이면 `npm run tools -- --only jj`입니다. 손으로 돌렸을 때 실패하면 종료 코드 1로 끝납니다.
- **설치 기록**: `tools\versions.json`에 도구마다 버전, 받은 파일, SHA-256, 설치 시각이 남습니다. `tools\`는 `.gitignore`에 들어 있어 커밋되지 않습니다. 다른 폴더에 두려면 `AGENTCHAT_TOOLS_DIR`(절대 경로)를 설치할 때와 서버에 똑같이 줍니다([settings-env.md](settings-env.md#5-3-작업-기록자체-버전관리)).
- **서버가 쓰는 중이면**: 서버가 `jj.exe`·`dolt.exe`를 쓰고 있어 바꾸지 못하면, ACC Studio를 끄고 `npm run tools`를 다시 하라는 안내가 나옵니다.

## 첫 실행

```bash
npm start
```

- `npm start`는 `node bin/server.js`이고, 이 파일은 `src/server/live-view.js`를 그대로 실행합니다.
- 포트를 주지 않으면 **47862**를 씁니다. 포트를 바꾸려면 `npm start -- 47831`처럼 숫자를 붙이거나 환경변수 `PORT`를 씁니다.
- 실행 인수가 없으면 `127.0.0.1`에서만 듣습니다. 이 PC의 브라우저만 열 수 있습니다.

정상으로 뜨면 콘솔에 다음 같은 줄이 나옵니다.

```
ACC Studio: http://127.0.0.1:47862  (기록: <프로그램 폴더>\handoff\handoff.jsonl)
claude: …
codex: …
antigravity: … (ACP)
기본 폴더: …
```

브라우저에서 `http://127.0.0.1:47862/`를 엽니다. 이 PC에서 연 창은 비밀번호를 묻지 않습니다.

같은 포트에서 이미 서버가 돌고 있으면 새 서버는 "이 PC에서 이미 47862 포트로 서버가 돌고 있어 새로 띄우지 않습니다"라고 쓰고 종료 코드 3으로 끝납니다([operations.md](operations.md#포트-확인과-종료-코드)).

`npm start`로 띄우면 기록은 모두 프로그램 폴더 안에 생깁니다.

| 무엇 | 위치 |
|---|---|
| 대화 기록 | `<프로그램 폴더>\handoff\handoff.jsonl` |
| 상태 파일, 작업 기록 DB | `<프로그램 폴더>\handoff\state\` |
| 금고 마스터 키 | `<프로그램 폴더>\handoff\agentchat-secrets\master.key` (처음 비밀값을 저장할 때 생김) |
| 접속 비밀번호 파일 | `<프로그램 폴더>\access\password.txt` (옆에 설명 파일 `README.txt`) |
| 자동 백업 | `<프로그램 폴더>\backups\agentchat-backup\` |

## 처음 쓰는 사람이 직접 손봐야 하는 것

꼭 해야 하는 것은 3번 훅 등록 하나입니다. 1번과 2번은 기본값으로도 막히지 않으니 필요할 때만 손봅니다.

### 1. 처음 열 때의 작업 폴더

- 정해지는 순서: ⚙ 설정의 「창을 처음 열었을 때」 → 「작업 폴더」에 넣은 폴더(있을 때) → 환경변수 `AGENTS_DEFAULT_CWD` → 사용자 홈 폴더(`%USERPROFILE%`). 앞의 것이 없는 폴더를 가리키면 건너뛰고 다음 것을 씁니다. 건너뛸 때는 서버 콘솔에 `기본 작업 폴더를 건너뜁니다(폴더가 없음): …`를 한 번 적습니다.
- 그래서 새로 설치해도 첫 요청이 폴더 때문에 거절되지 않습니다. 실제로 쓰일 폴더는 시작할 때 콘솔의 `기본 폴더:` 줄과 입력창 아래 ⌂ 칸에 나옵니다. ⌂ 칸에 직접 넣은 폴더가 없으면 보낼 때 「폴더가 없습니다: …」로 거절됩니다(이어 가는 대화는 그 대화가 마지막으로 쓴 폴더가 아직 있으면 그곳에서 대신 실행합니다).
- 바꾸는 곳: 홈 폴더가 아닌 곳에서 일하려면 화면 오른쪽 위 ⚙ → 「창을 처음 열었을 때」 → 「작업 폴더」에 쓰려는 폴더의 절대 경로를 넣습니다. 바꾸면 바로 서버에 저장되고, 없는 폴더는 받지 않습니다. 서버를 띄울 때 `AGENTS_DEFAULT_CWD`를 주어도 됩니다.
- `npm run start:pc`와 `npm run lab`은 각자 기본 폴더(`projects\default`, `lab-data\projects\demo`)를 만들어 `AGENTS_DEFAULT_CWD`로 지정합니다.

### 2. 프로젝트 목록 미리 넣기 (선택)

- 프로젝트 등록부는 비어 있는 채로 시작합니다. 작성자의 프로젝트 목록은 저장소에 없습니다. 프로젝트 등록은 [projects.md](projects.md)에 있습니다.
- 내 프로젝트 목록을 미리 넣으려면 프로그램 폴더에 `projects.local.json`(git에 올라가지 않는 파일)을 둡니다. 서버가 처음 시작할 때 한 번 그 안의 프로젝트 묶음을 넣고(실행 기록 `projects-seed-v1`), 대화 지정(`userAssign`, `nameAssign`)은 처음 한 번 하는 기록 정정 때 적용합니다. 이 한 번은 파일이 없어도 끝난 것으로 기록되므로, 파일은 서버를 처음 띄우기 전에 두어야 합니다. 형식은 `src/projects/local-seed.js` 머리 주석에 있고, 폴더를 만들지는 않습니다. 다른 위치의 파일을 쓰려면 환경변수 `AGENTCHAT_PROJECTS_SEED`에 경로를 넣습니다.
- 지우는 법: 「도구 ▾」 → 「프로젝트」에서 각 묶음의 폴더 줄마다 「빼기」를 눌러 폴더를 모두 뺀 뒤 「삭제」를 누릅니다. 폴더가 남아 있거나 지정된 대화·하위 프로젝트가 있으면 지워지지 않습니다. 하위 프로젝트(목록에 「상위: …」로 표시)가 있으면 하위 쪽을 먼저 지웁니다. 한 번 넣은 묶음은 지워도 다시 넣지 않습니다.

### 3. 훅 등록

공유 기록을 쓰려면 각 CLI에 훅을 손으로 등록해야 합니다. 서버는 CLI 설정 파일에 훅을 자동으로 쓰지 않습니다. 다음 절에서 설명합니다.

## 훅 등록하기 (공유 기록)

### 훅이 하는 일

- **대화 화면의 기록은 공유 기록(`handoff.jsonl`)에서만 읽습니다.** 이 PC에서 도는 턴을 공유 기록에 적는 것은 훅입니다. 서버 코드에는 이 PC에서 돈 턴을 직접 공유 기록에 쓰는 부분이 없습니다(원격 워커가 돌린 턴만 서버가 직접 씁니다).
- 훅은 턴이 끝날 때 사용자 요청과 모델 답을 공유 기록에 적고, 세션 시작과 요청 직전에는 다른 모델이 그동안 남긴 기록을 맥락으로 넣어 줍니다.
- 이 창 밖에서 쓰는 CLI 세션(터미널, 데스크톱 앱)도 훅을 거치므로, 그 대화도 창의 목록과 기록에 함께 나타납니다.

### 훅이 없으면

코드로 보면 다음이 안 됩니다. 훅 없이 실제로 돌려 보지는 않았습니다.

- 턴이 진행되는 동안의 카드는 보이지만, 끝난 뒤 대화 화면에 그 기록이 남지 않습니다.
- 다른 모델로 바꿔 이어 갈 때 넘겨주는 이전 대화, 자동 제목, 대화 요약처럼 공유 기록을 읽는 기능이 비거나 동작하지 않습니다.
- 다른 모델이 한 일을 다음 턴 맥락으로 받지 못합니다.

### 훅 파일

| 파일 | 대상 | 등록 |
|---|---|---|
| `hooks/handoff.js` | Claude, Codex | `--agent claude` 또는 `--agent codex`, `--event stop`·`start`·`prompt` |
| `hooks/handoff-agy.js` | Antigravity | 첫 인수 `session-start`·`pre-invocation`·`stop` |
| `hooks/handoff-project.js` | 위 두 훅이 불러 쓰는 모듈 | 등록하지 않습니다 |

훅은 기본으로 자기 위치 기준 `<프로그램 폴더>\handoff\`에 씁니다. 서버가 띄운 CLI는 서버의 환경변수를 물려받으므로, 서버에 `AGENTS_HANDOFF_DIR`가 있으면(`npm run start:pc`, `npm run lab`) 그 폴더에 씁니다.

### Claude

`%USERPROFILE%\.claude\settings.json`의 `hooks`에 세 개를 넣습니다. 작성자 환경의 형식은 다음과 같습니다.

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff.js --agent claude --event stop", "timeout": 10 } ] }
    ],
    "SessionStart": [
      { "matcher": "startup|resume", "hooks": [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff.js --agent claude --event start", "timeout": 10 } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff.js --agent claude --event prompt", "timeout": 10 } ] }
    ]
  }
}
```

### Codex

`%USERPROFILE%\.codex\hooks.json`에 같은 세 개를 `--agent codex`로 넣습니다. 작성자 환경에서는 각 항목에 같은 명령을 `commandWindows`로도 적었습니다.

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff.js --agent codex --event stop", "commandWindows": "node <프로그램 폴더>/hooks/handoff.js --agent codex --event stop", "timeout": 10 } ] }
    ],
    "SessionStart": [
      { "matcher": "startup|resume", "hooks": [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff.js --agent codex --event start", "commandWindows": "node <프로그램 폴더>/hooks/handoff.js --agent codex --event start", "timeout": 10 } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff.js --agent codex --event prompt", "commandWindows": "node <프로그램 폴더>/hooks/handoff.js --agent codex --event prompt", "timeout": 10 } ] }
    ]
  }
}
```

작성자의 Codex 설정 파일(`config.toml`)에는 이 훅들을 신뢰한다는 기록(`[hooks.state]`)이 있습니다. Codex가 처음 한 번 훅을 신뢰할지 물을 수 있지만, 그 과정은 확인하지 못했습니다.

### Antigravity

`%USERPROFILE%\.gemini\config\hooks.json`에 넣습니다(`hooks/handoff-agy.js` 첫머리 주석이 이 파일을 가리킵니다). 작성자 환경의 형식은 다음과 같습니다.

```json
{
  "agents-handoff": {
    "SessionStart":  [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff-agy.js session-start", "timeout": 20 } ],
    "PreInvocation": [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff-agy.js pre-invocation", "timeout": 20 } ],
    "Stop":          [ { "type": "command", "command": "node <프로그램 폴더>/hooks/handoff-agy.js stop", "timeout": 20 } ]
  }
}
```

`PreInvocation` 훅은 실행 중인 Antigravity 턴에 다른 모델의 질문을 넘기는 길로도 쓰입니다([agent-tools.md](agent-tools.md)).

**경로에 한글이 있을 때.** 작성자는 훅 명령 줄을 ASCII로만 쓰려고, ASCII 경로에 한 줄짜리 스크립트(`require('<프로그램 폴더>/hooks/handoff-agy.js')`)를 두고 그 스크립트를 등록했습니다. 프로그램 폴더 경로에 한글이 있으면 같은 방법을 쓸 수 있습니다.

### 확인

훅을 등록한 뒤 그 CLI로 아무 질문이나 한 번 하고 `<프로그램 폴더>\handoff\handoff.jsonl`에 줄이 늘었는지 봅니다. 공유 폴더에 쓸 수 없을 때 `handoff.js`는 작업 폴더의 `.agents\handoff.jsonl`에 먼저 적고 나중에 합칩니다. 기록하지 않고 버린 턴은 `<프로그램 폴더>\handoff\skipped.log`에 남습니다.

## 첫 대화 보내기

<p align="center">
  <img src="../images/ko/dark/chat-new.png" alt="대화를 고르지 않은 대화창(「＋ 새 대화」를 누른 상태)" width="100%">
</p>

*아래 입력줄에 모델 버튼, 모델·강도·권한 선택, ⌂ 작업 폴더 칸, 「보내기」가 있습니다.*

1. **모델 고르기.** 입력창 위 줄에서 「Claude」, 「GPT (Codex)」, 「Antigravity」 중 하나를 누릅니다. 「여러 모델」은 같은 글을 여러 모델에 한꺼번에 보냅니다. 옆의 「모델」과 「강도」는 「기본」으로 두면 ⚙ 설정의 모델별 기본값을 씁니다.
2. **권한 고르기.** 「권한」에서 「안전 · 명령은 물어봄」을 고릅니다. 처음에는 이것을 권합니다. 「자동 · 위험한 것만 검토」, 「권한 무시 · 아무것도 묻지 않음」, 「읽기만」, 「계획만」의 차이는 [permissions.md](permissions.md)에 있습니다.
3. **작업 폴더 확인.** 입력창 아래 ⌂ 칸이 모델이 일할 폴더입니다. 칸이 보이지 않으면 입력창 오른쪽의 「권한·폴더 ▾」를 눌러 펼칩니다. 절대 경로를 넣거나 목록에서 고릅니다.
4. **보내기.** 입력창에 요청을 쓰고 「보내기」를 누르거나 Enter를 칩니다. 줄바꿈은 Shift+Enter입니다. 이때부터 그 CLI의 구독 한도를 씁니다.
5. **승인 카드.** 「안전」 권한에서 모델이 명령을 실행하려 하면 대화에 승인 카드가 뜹니다. 기본 버튼은 「허용」, 「이 작업에서 같은 도구 계속 허용」, 「거부」입니다. 10분 안에 답하지 않으면 거부됩니다. 자세한 것은 [permissions.md](permissions.md)에 있습니다.
6. **답.** 진행 중에는 카드에 진행 상황과 도구 사용이 흐르고, 끝나면 답이 대화에 남습니다(훅을 등록했을 때). 왼쪽 목록에 새 대화가 생깁니다.

화면의 각 부분은 [screens.md](screens.md)에, 기능 전체는 [features.md](features.md)에 있습니다.

## 작업 기록 보기

- 「도구 ▾」 → 「작업 기록 · 턴별 변경 이력」을 누르면 `/versions` 화면이 열립니다. 턴마다 요청·답과 바뀐 파일, 파일의 전후 차이를 봅니다.
- **`npm start`에서는 아무 폴더나 기록되지 않습니다.** 이 실행은 "등록한 폴더만 기록"(`WORK_TRACK_ONLY=1`)으로 켜집니다. 기록되는 폴더는 프로젝트로 등록한 폴더, `work-context.json`이 있는 폴더, 프로젝트 영역(`<상태 폴더>\projects\`) 바로 아래 폴더입니다. 등록은 [projects.md](projects.md)에 있습니다.
- 작업 기록의 쓰임새는 [version-control.md](version-control.md)에 있습니다.

## 실행 방식 네 가지

옛 README 4장은 옛 파일 이름(`node live-view.js 47831`, `node start-option-a.js`, `node start-lab.js`, `node start-worker.js`)을 씁니다. 지금은 `bin/` 아래 파일을 `npm` 명령으로 실행합니다.

| 명령 | 실행 파일 | 기본 주소 | 데이터 위치 | 다른 기기 접속 | 쓰는 경우 |
|---|---|---|---|---|---|
| `npm start` | `bin/server.js` | `127.0.0.1:47862` | `<프로그램 폴더>\handoff\` | 인수로 켬(`--lan`, `--proxy`) | 기본. PC 한 대에서 쓸 때 |
| `npm run start:pc` | `bin/option-a.js` | `0.0.0.0:47862` (`PORT`로 바꿈) | `%LOCALAPPDATA%\agentchat-vcs-local\` (`AGENTCHAT_LOCAL_DATA`로 바꿈) | 항상 `--lan --proxy` | 데이터를 프로그램 폴더 밖에 두고, NAS를 붙일 때 |
| `npm run lab` | `bin/lab.js` | `127.0.0.1:47862` (고정) | `<프로그램 폴더>\lab-data\` | 없음 | 처음 시험, 기존 세션과 섞이지 않게 해 볼 때 |
| `npm run worker` | `bin/worker.js` | 서버 없음 | `%LOCALAPPDATA%\agentchat-worker\` | 해당 없음 | NAS 조정 서버에 이 PC를 일꾼으로 붙일 때 |

각각의 특징은 다음과 같습니다.

- **`npm start`** — 서버를 띄웁니다. 실행 인수를 붙일 수 있습니다: `npm start -- 47831 --lan --proxy`.
- **`npm run start:pc`** — 데이터 폴더와 기본 프로젝트 폴더(`projects\default`)를 만들고, `AGENTCHAT_NAS_ROOT`가 가리키는 폴더가 있으면 자료 보관소·NAS 카탈로그·추가 백업 위치를 그쪽에 둡니다. 상태 폴더에 해시 방식 비밀번호(`login-auth.json`)가 있으면 해시 방식으로 켭니다. **항상 `--proxy`를 붙이므로** 앞에 프록시가 없으면 주의가 필요합니다([security.md](security.md#--lan과---proxy)).
- **`npm run lab`** — 프로그램 폴더 안의 `lab-data\`에 따로 기록하고, 이 PC의 Claude·Codex 세션 파일을 가져오지 않습니다(`WORK_ISOLATE_IMPORTS=1`). 포트는 47862로 고정되어 바꿀 수 없습니다. 모든 폴더에서 작업 기록을 남깁니다.
- **`npm run worker`** — 화면이 없습니다. 처음 한 번 `npm run worker -- --coordinator http://<NAS 주소>:47862 --token <클러스터 토큰>`처럼 조정 서버 주소와 토큰(또는 `--vault-state`, `--master-key`)을 주면 설정을 저장하고, 다음부터는 `npm run worker`만으로 붙습니다. 자세한 것은 [cluster.md](cluster.md)에 있습니다.

네 방식 모두 시작할 때 Node 버전을 확인하고(24 미만이면 끝냄), API 과금 환경변수를 지웁니다(`AGENTCHAT_ALLOW_API_KEYS=1`이면 둠).

`npm start`, `npm run start:pc`, `npm run lab`은 기본 포트가 모두 47862라 둘 이상을 함께 띄우면 뒤에 띄운 것이 종료 코드 3으로 끝납니다. 함께 쓰려면 `npm start -- <포트>`나 `PORT`로 나눕니다(`lab`은 고정이므로 다른 쪽을 바꿉니다).

고르는 기준:

- 처음이면 `npm run lab`으로 예제를 해 본 뒤 `npm start`로 옮깁니다.
- PC 한 대에서 자기 폴더로 쓰려면 `npm start`.
- 프로그램 폴더와 데이터를 나누고 NAS를 붙이려면 `npm run start:pc`, 또는 작성자처럼 `npm start`에 `option-a.local.json`을 더합니다([environment.md](environment.md#설정-덮어쓰기-파일option-alocaljson)).
- NAS에서 Docker로 조정 서버를 돌리고 PC를 일꾼으로 붙이려면 `npm run worker`.

## 격리 시험판으로 먼저 해 보기

`npm run lab`은 기존 세션을 건드리지 않고 시험할 수 있게 예제 폴더를 만들어 둡니다.

1. `npm run lab`을 실행하고 `http://127.0.0.1:47862/`를 엽니다. ⌂ 작업 폴더가 `<프로그램 폴더>\lab-data\projects\demo`인지 확인합니다. 이 폴더에는 처음 실행 때 다음 파일이 생깁니다.
   - `sum.js` — `add(a, b)`가 뺄셈(`a - b`)을 합니다(일부러 틀림).
   - `test.js` — `add(2, 3)`이 5인지 확인합니다.
   - `example.txt`, `work-context.json` — 예제 프로젝트 설정. 요구사항 자료(`guide.txt`: "add(a,b)는 두 정수의 합을 반환")가 자료 보관소에 함께 생깁니다.
2. 로그인한 CLI의 모델을 고르고 "테스트를 실행하고 add(2, 3)이 5가 되도록 고쳐 줘"라고 보냅니다. 이 단계에서 CLI 한도를 씁니다. 승인 카드가 뜨면 명령과 작업 폴더를 확인하고 허용합니다.
3. 끝나면 「도구 ▾」 → 「작업 기록 · 턴별 변경 이력」에서 그 턴을 엽니다. 요청·답, 바뀐 파일 목록, `sum.js`의 전후 차이가 보입니다. 이 턴의 시작 전이나 완료 후 상태에서 분기를 만들어 다시 실험할 수 있습니다([version-control.md](version-control.md)).
4. 자기 프로젝트로 옮길 때는 「도구 ▾」 → 「다기기 클러스터 · NAS · 프로젝트」(`/cluster`)의 「실제 프로젝트 등록 · 고유코드(project_id) · GitHub/NAS 연계」에 폴더의 절대 경로를 넣고 「프로젝트 등록·갱신」을 누릅니다. 그 폴더에서 실행한 첫 턴의 시작 상태가 첫 기준선이 됩니다([projects.md](projects.md)).

예제 파일은 `lab-data\projects\demo` 폴더가 없을 때만 만듭니다. 처음 상태로 돌리려면 서버를 끄고 `lab-data` 폴더를 지운 뒤 다시 실행합니다.

## 다른 기기에서 접속하기

- **같은 네트워크(Wi-Fi·LAN):** `npm start -- 47862 --lan`처럼 `--lan`을 붙이면 모든 주소에서 듣습니다. 콘솔에 "다른 기기에서 열기(같은 네트워크): http://<PC 주소>:47862"가 찍힙니다. 다른 기기는 비밀번호를 한 번 넣으면 30일 동안 로그인이 유지됩니다.
- **밖에서:** Tailscale 앱, Tailscale Funnel, NAS 역방향 프록시 중에서 고릅니다. 연결 프로그램은 각 서비스의 공식 앱을 직접 받아 씁니다. 길마다 서버 시작 인수와 설정 순서는 [remote-access.md](remote-access.md)에 있습니다.
  - 이 PC에서 도는 터널(Tailscale Serve·Funnel, cloudflared 등)은 `--tunnel-port=47864`처럼 터널 포트를 열고 그 포트로 보냅니다. 터널 포트로 들어온 요청은 늘 비밀번호를 묻습니다.
  - 다른 기기에서 도는 역방향 프록시(NAS 등)는 `--lan --proxy`로 띄웁니다. `--proxy`는 앞에 프록시가 있을 때만 켭니다.
- **비밀번호:** 서버를 처음 띄우면(접속 옵션과 상관없이) `<프로그램 폴더>\access\password.txt`에 무작위 비밀번호가 생깁니다. `--lan`, `--proxy`, `--tunnel-port` 중 하나로 띄운 서버라면 이 PC의 창에서 「도구 ▾」 → 「접속」을 열어 보고 복사하고 새로 만들 수 있습니다. 파일 첫 줄을 고쳐 원하는 비밀번호로 바꿔도 됩니다.

해시 방식 비밀번호, 실패 잠금, `--proxy`의 주의점은 [security.md](security.md)에 있습니다.

## NAS 없이 쓰기

NAS는 없어도 됩니다. `npm start`는 모든 기록을 프로그램 폴더 안에 두고, 자동 백업도 아무 설정 없이 `<프로그램 폴더>\backups`에 쌓습니다. 디스크 고장까지 대비하려면 「도구 ▾」 → 「자동 백업 · 암호 금고」(`/backup`)에서 다른 디스크·USB·클라우드 동기화 폴더를 「추가 위치」로 더합니다([backup.md](backup.md)).

## 나중에 NAS를 더하기

NAS 공유 폴더를 PC에 드라이브나 경로로 연결한 뒤, 다음을 NAS로 보낼 수 있습니다.

| 보낼 것 | 방법 |
|---|---|
| 자동 백업 추가 위치 | `/backup` 화면에서 「추가 위치」 지정, 또는 서버 환경변수 `NAS_BACKUP_DIR` (화면에서 저장하면 화면 설정이 이깁니다) |
| 자료 보관소 | `WORK_VERSION_LIBRARY` |
| NAS 카탈로그 | `NAS_CATALOG_DIR` |
| 위 셋을 한꺼번에 | `npm run start:pc`에 `AGENTCHAT_NAS_ROOT=<NAS 연결 경로>`. 그 아래 `data\materials`, `data\nas-catalog`, `backups`를 씁니다 |
| 대화 기록 | `AGENTS_HANDOFF_LOG`(또는 프로그램 폴더 자체를 NAS에 두기) |

작업 기록 DB(SQLite)는 PC 로컬 디스크에 두는 것을 권합니다. 작성자도 작업 기록 DB는 PC에, 대화 기록은 NAS에 둡니다([environment.md](environment.md)). 이 변수들을 매번 주기 번거로우면 프로그램 폴더에 `option-a.local.json`을 만들어 `{"env": {...}}`로 적어 둡니다. 서버가 시작할 때 아직 정해지지 않은 변수에만 채웁니다. 변수 목록은 [settings-env.md](settings-env.md)에, NAS Docker 구성은 [cluster.md](cluster.md)에 있습니다.

## 업데이트하기

1. 진행 중인 턴이 없을 때 서버를 끕니다(터미널에서 Ctrl+C, 또는 자동 실행 루프가 있으면 「서버 다시 시작」).
2. 프로그램 폴더에서 `git pull` 후 `npm ci`. 새 버전이 jj·Dolt의 고정 버전을 올렸으면 `npm ci`가 `tools\bin`의 사본을 그 버전으로 바꿉니다(이 PC에 따로 설치한 도구는 그대로 둡니다).
3. 서버를 다시 띄웁니다. 열려 있던 창에는 「⟳ 새 버전 · 새로고침」이 뜹니다. 누르면 쓰던 글과 고른 대화를 그대로 두고 새로고침합니다.

데이터 폴더(`handoff\`, `backups\`, `lab-data\`, `access\`)는 `.gitignore`에 들어 있어 `git pull`이 건드리지 않습니다([security.md](security.md#커밋하면-안-되는-파일)). 1.3.0 이하에서 올리면 비밀번호 폴더 `접속용 비밀번호\`는 서버가 처음 시작할 때 `access\`로 옮기고 비밀번호는 그대로 씁니다([security.md](security.md#비밀번호-파일-방식)).

## 지우기

서버를 끈 뒤 프로그램 폴더를 지우면 `npm start`·`npm run lab`의 기록과 `npm ci`가 받은 jj·Dolt(`tools\`)도 함께 지워집니다. 다음은 프로그램 폴더 밖에 남으니 필요하면 따로 지웁니다.

| 남는 것 | 위치 |
|---|---|
| `npm run start:pc`의 데이터와 백업 | `%LOCALAPPDATA%\agentchat-vcs-local\` (또는 `AGENTCHAT_LOCAL_DATA`) |
| `npm run worker`의 설정과 금고 | `%LOCALAPPDATA%\agentchat-worker\` |
| 백업 추가 위치에 쌓인 백업 | 지정한 폴더의 `agentchat-backup\` |
| 각 CLI에 등록한 훅 | `.claude\settings.json`, `.codex\hooks.json`, `.gemini\config\hooks.json`의 해당 항목 |
| 훅이 잠시 쓰는 대기 파일 | 임시 폴더의 `agents-handoff\` |
| 보조 호출의 작업 폴더(대화 기록 폴더 옆에 만들 수 없을 때) | 임시 폴더의 `agent-chat-helper\` |
| 공유 폴더에 못 쓸 때 훅이 남긴 기록 | 각 작업 폴더의 `.agents\handoff.jsonl` |
| 창이 띄운 CLI 세션 기록 | 각 CLI의 세션 폴더(예: `.claude\projects`, `.codex\sessions`) |

## 관련 문서

- [environment.md](environment.md) — 작성자의 실제 사용 환경
- [screens.md](screens.md) — 화면 안내
- [permissions.md](permissions.md) — 권한과 승인 카드
- [version-control.md](version-control.md) — 작업 기록
- [projects.md](projects.md) — 프로젝트 등록과 자동 푸시
- [backup.md](backup.md) — 자동 백업과 복원
- [settings-env.md](settings-env.md) — 환경변수·실행 인수·설정 파일
- [security.md](security.md) — 로그인·외부 접속·암호 금고
- [cluster.md](cluster.md) — 다기기 클러스터와 NAS Docker
- [operations.md](operations.md) — 운영과 문제 해결

## 근거 코드

- `package.json` — `npm` 명령
- `bin/server.js`, `bin/option-a.js`, `bin/lab.js`, `bin/worker.js` — 실행 방식
- `src/server/live-view.js` — 로컬 설정 파일, 기본 경로, 서비스 연결
- `src/server/server-listeners.js` — 포트·주소, 중복 실행 확인과 시작 로그
- `src/server/cli-runtime.js` — 모델 CLI 위치 (`CLAUDE_BIN`, `CODEX_BIN`, `AGY_BIN`)
- `src/server/history-routes.js` — `/api/entries`
- `src/server/window-settings.js` — 기본 작업 폴더 선택(`defaultCwd`)
- `src/server/model-catalog.js` — `hasAgentAvailable`
- `src/studio/ops/studio-bins.js` — 선택 도구 탐지(프로그램 폴더의 `tools\bin`을 먼저)
- `scripts/install-tools.js`, `scripts/tools.json` — `npm ci`가 jj·Dolt를 함께 설치(버전, 받을 파일, SHA-256)
- `src/server/launch-guard.js` — Node 버전 확인, API 과금 환경변수 지우기
- `src/projects/local-seed.js`, `src/projects/project-registry.js`, `src/projects/records-migration.js` — 미리 넣는 프로젝트 목록(`projects.local.json`)
- `src/versions/work-versions.js` — 기록 대상 폴더(`isTrackedFolder`)
- `src/backup/backup-incremental.js` — 기본 백업 위치
- `hooks/handoff.js`, `hooks/handoff-agy.js`, `hooks/handoff-project.js` — 훅
- `web/chat.html` — 입력줄, ⚙ 설정, 「프로젝트」, 승인 카드 버튼
- `web/cluster.html` — 프로젝트 등록 칸
- `.gitignore`
- 실행 결과: `claude auth --help`, `codex login --help`, `agy --help`, `agy models` (2026-12-09)
