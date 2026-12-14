# 작성자의 실제 사용 환경

[English](../en/environment.md) | **한국어**

> 기준: 2026-12-10 · 1.4.0

이 문서는 ACC Studio를 만든 사람이 날마다 쓰는 구성을 그대로 적습니다. PC 한 대에서 서버와 세 CLI가 돌고, NAS는 프로그램 사본·대화 기록·자료와 추가 백업을 맡습니다. 다른 문서에 나오는 측정값(백업 시간·크기 등)은 모두 이 PC 기준입니다.

## 목차

- [한눈에 보기](#한눈에-보기)
- [구성도](#구성도)
- [무엇이 어디에 있는지](#무엇이-어디에-있는지)
- [PC](#pc)
- [세 CLI와 로그인](#세-cli와-로그인)
- [서버를 늘 켜 두는 방법](#서버를-늘-켜-두는-방법)
- [실행 사본과 개발 저장소](#실행-사본과-개발-저장소)
- [설정 덮어쓰기 파일(option-a.local.json)](#설정-덮어쓰기-파일option-alocaljson)
- [훅 등록](#훅-등록)
- [NAS](#nas)
- [집 밖에서 접속](#집-밖에서-접속)
- [백업](#백업)
- [웹판과 데스크톱 저장소](#웹판과-데스크톱-저장소)
- [NAS 없이 PC 한 대만 쓰는 경우와 무엇이 다른지](#nas-없이-pc-한-대만-쓰는-경우와-무엇이-다른지)
- [이 환경에서 확인하지 못한 것](#이-환경에서-확인하지-못한-것)
- [관련 문서](#관련-문서)
- [근거 코드](#근거-코드)

## 한눈에 보기

- **PC 한 대가 중심입니다.** Windows 11 Pro PC에서 서버(`live-view.js`)와 Claude Code CLI, Codex CLI, Antigravity CLI(`agy`)가 모두 돕니다. 모델 턴은 전부 이 PC에서 실행됩니다.
- **서버는 늘 켜져 있습니다.** Windows에 로그인하면 시작 프로그램이 자동 실행 루프를 띄우고, 루프가 서버를 `47831` 포트로 `--lan --proxy`를 붙여 실행합니다. 서버가 끝나면 루프가 다시 띄웁니다.
- **NAS는 보조입니다.** Synology NAS의 공유 폴더를 PC에 드라이브 문자로 연결해 두고, 프로그램 실행 사본·대화 기록·자료 보관소·추가 백업을 그곳에 둡니다. 작업 기록 DB처럼 자주 쓰는 데이터는 PC 로컬 디스크에 둡니다.
- **밖에서는 HTTPS 역방향 프록시로 들어옵니다.** NAS의 역방향 프록시가 PC 서버로 요청을 넘기고, 비밀번호로 로그인합니다. 예비 경로로 Tailscale이 깔려 있습니다. 휴대폰 브라우저로도 씁니다.
- **API 키는 쓰지 않습니다.** 세 CLI는 구독 로그인만 쓰고, 자동 실행 루프가 API 키 환경변수를 지운 뒤 서버를 띄웁니다. 서버도 시작할 때 API 과금 환경변수를 한 번 더 지웁니다.

설계 방향은 "이 PC 한 대가 기본이고 NAS는 더할 수 있는 선택 사항"입니다. 저장소의 기본 실행(`npm start`)은 NAS 없이 모든 기록을 프로그램 폴더 안에 둡니다. 작성자 환경은 그 위에 NAS를 더한 형태입니다.

## 구성도

```mermaid
flowchart LR
  subgraph OUT["집 밖"]
    phone["휴대폰·노트북 브라우저"]
  end
  subgraph NAS["Synology NAS"]
    rp["역방향 프록시 (HTTPS)"]
    share["공유 폴더<br/>· 프로그램 실행 사본<br/>· 대화 기록 handoff/<br/>· 접속 비밀번호 파일"]
    docker["Docker 폴더<br/>· NAS 조정 서버 컨테이너<br/>· 자료 보관소 materials<br/>· NAS 카탈로그<br/>· 추가 백업 위치"]
  end
  subgraph PC["Windows 11 PC"]
    loop["자동 실행 루프<br/>(시작 프로그램 vbs → PowerShell)"]
    server["서버 live-view.js<br/>포트 47831 --lan --proxy"]
    cli["Claude Code CLI · Codex CLI · agy"]
    local["로컬 디스크<br/>· 작업 기록 DB (SQLite)<br/>· 분기 저장소 jj · Dolt<br/>· 금고 마스터 키<br/>· 기본 백업 위치"]
    browser["이 PC의 브라우저<br/>(로그인 없이 열림)"]
  end
  phone -- "HTTPS + 비밀번호" --> rp
  phone -. "예비: Tailscale" .-> server
  rp -- "HTTP 전달" --> server
  browser --> server
  loop -- "실행·재실행" --> server
  server -- "턴 실행" --> cli
  server <-- "드라이브 문자로 연결 (RaiDrive)" --> share
  server -- "자료·카탈로그·추가 백업" --> docker
  server --> local
  cli -- "훅이 턴을 기록" --> share
```

## 무엇이 어디에 있는지

경로는 자리표시로 적습니다. `<실행 사본>`은 NAS 공유 폴더 안의 프로그램 폴더, `<로컬 데이터>`는 `%LOCALAPPDATA%\agentchat-vcs-local`, `<NAS Docker 폴더>`는 NAS의 Docker 프로젝트 폴더입니다.

| 무엇 | 어디 | 비고 |
|---|---|---|
| 서버와 화면 코드 | `<실행 사본>` (NAS) | PC에는 드라이브 문자로 보입니다. 서버는 PC에서 이 파일을 읽어 실행합니다. |
| 대화 기록 `handoff.jsonl` | `<실행 사본>\handoff\` (NAS) | 세 CLI의 훅이 턴을 여기에 적습니다. |
| 상태 파일(대화 이름·⚙ 설정·예약·사용량·로그인 세션 등) | `<실행 사본>\handoff\state\` (NAS) | |
| 접속 비밀번호 파일 | `<실행 사본>\access\password.txt` (NAS) | 비밀번호 파일 방식으로 씁니다. [security.md](security.md) |
| 작업 기록 DB `work-versions.sqlite` | `<로컬 데이터>\handoff\state\` (PC) | 작업 기록·파일 변경·턴 맥락. |
| 프로젝트 영역 | `<로컬 데이터>\projects\` (PC) | |
| 분기 저장소(jj·Dolt) | `<로컬 데이터>\handoff\state\` 아래 (PC) | |
| 금고 마스터 키 | `<로컬 데이터>\handoff\agentchat-secrets\master.key` (PC) | 작업 기록 상태 폴더의 한 단계 위. |
| 자료 보관소 | `<NAS Docker 폴더>\data\materials` (NAS) | |
| NAS 카탈로그 | `<NAS Docker 폴더>\data\nas-catalog` (NAS) | |
| 자동 백업 기본 위치 | `<로컬 데이터>\backups` (PC) | [backup.md](backup.md) |
| 자동 백업 추가 위치 | NAS 폴더 | 「추가 위치」로 설정. |
| 자동 실행 루프·재시작 대기 스크립트·자동 실행 중지 파일(`acc-studio-autostart-stop.cmd`)·서버 로그 | `%USERPROFILE%\.agents-bridge\agent-chat\` (PC) | 저장소에 없습니다. |
| 시작 프로그램 항목 | Windows 시작 프로그램 폴더의 `acc-studio-autostart.vbs` (PC) | 저장소에 없습니다. |
| 훅 설정 | `%USERPROFILE%\.claude\settings.json`, `.codex\hooks.json`, `.gemini\config\hooks.json` (PC) | [getting-started.md](getting-started.md#훅-등록하기-공유-기록) |
| CLI 실행 파일 | `%USERPROFILE%\.local\bin\claude.exe`, npm 전역 폴더 안의 `codex.exe`, `%LOCALAPPDATA%\agy\bin\agy.exe` (PC) | 서버가 이 위치를 먼저 찾습니다. |

작업 기록 쪽 상태 폴더(PC)와 대화 쪽 상태 폴더(NAS)가 다르다는 점에 주의합니다. 로그인 비밀번호와 로그인 세션은 대화 쪽 상태 폴더를 쓰고, 금고와 백업 설정은 작업 기록 쪽 상태 폴더를 씁니다. 기본 실행에서는 두 폴더가 같습니다.

## PC

| 항목 | 값 |
|---|---|
| 운영체제 | Windows 11 Pro |
| CPU | 논리 프로세서 128개 |
| 메모리 | 128GB |
| Node.js | v24.21.0 |
| git | 2.52.0 |
| jj | 0.48.0 |
| Dolt | 2.8.0 |
| GitHub CLI (gh) | 2.105.0 |
| Python | 3.14.2 |
| Tailscale | 1.104.5 |

옆 패널의 터미널 탭은 `node-pty`가 설치되어 있지 않아 Codex CLI의 `codex app-server`로 돌고, 브라우저 탭은 이 PC의 Microsoft Edge를 씁니다([옆 패널](side-pane.md)).

jj와 Dolt는 PATH에 없지만 서버가 사용자 설치 폴더(WinGet 패키지 폴더 등)를 따로 찾아 씁니다. 위 버전은 서버의 도구 탐지 코드(`src/studio/ops/studio-bins.js`)로 읽은 값입니다.

## 세 CLI와 로그인

| CLI | 버전 (2026-12-09) | 로그인 |
|---|---|---|
| Claude Code CLI (`claude`) | 2.1.339 | 구독 로그인 |
| Codex CLI (`codex`) | 0.172.0 | 구독 로그인. 사용량 화면의 요금제 표시는 `pro` |
| Antigravity CLI (`agy`) | 1.5.26 | 구독 로그인 |

- API 키 환경변수는 설정하지 않습니다. 자동 실행 루프는 서버를 띄우기 전에 `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `CODEX_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `AZURE_OPENAI_API_KEY`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`를 지웁니다. 서버도 시작할 때 API 과금 환경변수 16개(`src/server/launch-guard.js`의 `BILLING_ENV`)를 지우는데, 이 목록에는 위 변수 가운데 `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `AZURE_OPENAI_API_KEY`를 뺀 8개가 모두 들어 있습니다. 이 세 개는 루프만 지웁니다([operations.md](operations.md#과금-주의)).
- Claude CLI는 서버가 하루 한 번 스스로 업데이트합니다. 2026-11-04부터 12-08까지는 이 기능이 없어 2.1.318에 머물렀습니다([operations.md](operations.md#claude-cli-자동-업데이트와-모델-이름)).
- Claude와 Antigravity의 요금제 이름은 서버가 받는 값에 없어 적지 않습니다.

## 서버를 늘 켜 두는 방법

저장소에는 자동 실행 도구가 없습니다. 작성자는 PC에 따로 둔 스크립트 세 개로 서버를 늘 켜 둡니다. 이 스크립트들은 저장소에 넣지 않고 문서로만 안내합니다. 워커 모드용이 아니라 PC 서버를 늘 켜 두는 용도입니다.

1. **시작 프로그램의 vbs(`acc-studio-autostart.vbs`)** — Windows 로그인 때 실행됩니다. 창을 숨긴 채 PowerShell로 자동 실행 루프를 띄우는 세 줄짜리 파일입니다.
2. **자동 실행 루프(`agent-chat-autostart.ps1`)** — 서버를 `node <실행 사본>\live-view.js 47831 --lan --proxy`로 실행하고, 끝나면 다시 띄웁니다. 서버가 종료 코드 0으로 끝나면(「서버 다시 시작」) 약 2초 뒤, 그 밖의 종료면 10~60초 뒤 다시 띄웁니다. 루프는 서버에 자기 프로세스 번호를 `AGENT_CHAT_LOOP_PID`로 넘깁니다. 서버는 이 값으로 루프가 살아 있는지 보고, 없으면 「서버 다시 시작」을 거절합니다.
3. **재시작 대기 스크립트(`restart-waiter.ps1`)** — 코드를 반영한 뒤 "한가해지면 다시 시작"을 맡깁니다. 10초마다 `GET /api/meta`의 `busy`를 보고, 60초 동안 계속 비어 있으면 `POST /api/restart`를 보냅니다. 거절(409)되면 다시 기다리고, 3시간이 지나면 포기합니다.

루프의 자세한 동작(중복 실행 방지, NAS 드라이브 대기, 로그 위치)과 직접 만들 때 지킬 점은 [operations.md](operations.md#서버를-늘-켜-두기)에 있습니다.

## 실행 사본과 개발 저장소

- **실행 사본**은 NAS 공유 폴더에 있고, PC에는 RaiDrive로 드라이브 문자가 붙어 있습니다. 서버는 이 사본을 읽어 PC에서 실행합니다.
- **개발**은 PC의 개발 저장소에서 합니다. 고친 파일을 실행 사본의 같은 하위 폴더(`src\server\` 등)에 복사한 뒤 서버를 다시 시작합니다. 대화창 화면 파일(`web\chat.html` 등)도 서버가 시작할 때 읽어 두므로 다시 시작해야 반영됩니다. 다시 시작하면 열려 있던 창에 「⟳ 새 버전 · 새로고침」이 뜹니다([operations.md](operations.md#다시-시작한-뒤의-화면)).
- 실행 사본 맨 위에는 저장소에 없는 한 줄짜리 파일이 있습니다. `live-view.js`는 `src/server/live-view`를, `handoff.js`·`handoff-agy.js`는 `hooks/` 아래 같은 이름의 파일을 불러옵니다. 예전 폴더 구조일 때 등록해 둔 훅·자동 실행 경로를 그대로 쓰기 위한 것입니다. 새로 설치하는 사람은 필요 없습니다. 저장소 기준 경로(`bin/server.js`, `hooks/handoff.js`)를 쓰면 됩니다.
- 실행 사본에는 PC에서 손으로 여는 `.cmd` 파일도 세 개 있습니다: `acc-studio-open.cmd`(이 PC에서만), `acc-studio-open-lan.cmd`(같은 네트워크), `acc-studio-open-proxy.cmd`(역방향 프록시를 거친 외부망). 포트가 이미 쓰이면 브라우저만 열고, 아니면 서버를 띄웁니다. 이것도 저장소에 없습니다.

## 설정 덮어쓰기 파일(option-a.local.json)

서버는 시작할 때 프로그램 폴더의 `option-a.local.json`을 읽어, 그 안의 `env` 값을 아직 정해지지 않은 환경변수에만 채웁니다(`src/server/live-view.js` 맨 앞). 이 파일은 `.gitignore`에 들어 있습니다. 작성자의 실행 사본에 있는 값은 다음 종류입니다.

| 환경변수 | 작성자 값(일반화) | 뜻 |
|---|---|---|
| `PORT` | `47831` | 실행 인수로도 주므로 같은 값입니다. |
| `WORK_VERSION_STATE_DIR` | `<로컬 데이터>\handoff\state` (PC) | 작업 기록 DB와 금고·백업 설정의 상태 폴더. |
| `WORK_VERSION_AREA` | `<로컬 데이터>\projects` (PC) | 프로젝트 영역. |
| `WORK_VERSION_LIBRARY` | `<NAS Docker 폴더>\data\materials` (NAS) | 자료 보관소. |
| `NAS_CATALOG_DIR` | `<NAS Docker 폴더>\data\nas-catalog` (NAS) | NAS 카탈로그. |
| `WORK_ALLOW_ANY_FOLDER` | `1` | 아무 폴더에서나 작업을 허용. |
| `WORK_ALLOW_REMOTE` | `1` | 로그인한 다른 기기도 작업 기록 화면을 열 수 있음. |
| `WORK_TRACK_ONLY` | `1` | 등록한 프로젝트 폴더에서만 작업 기록을 남김. |

대화 기록 위치(`AGENTS_HANDOFF_LOG`)는 정하지 않으므로 기본값인 `<실행 사본>\handoff\handoff.jsonl`(NAS)이 됩니다. 처음 열 때의 작업 폴더도 이 파일로 정하지 않고(`AGENTS_DEFAULT_CWD` 없음) ⚙ 「창을 처음 열었을 때」 → 「작업 폴더」에 정해 둡니다. 둘 다 없으면 코드의 기본값인 사용자 홈 폴더가 쓰입니다([settings.md](settings.md#1-2-창을-처음-열었을-때)). 각 변수의 자세한 뜻은 [settings-env.md](settings-env.md)에 있습니다.

`npm run start:pc`(`bin/option-a.js`)도 비슷한 배치를 만들지만, 작성자는 이 실행기를 쓰지 않고 위 덮어쓰기 파일과 `live-view.js 47831 --lan --proxy`로 실행합니다.

## 훅 등록

세 CLI 모두 사용자 설정 파일에 훅을 손으로 등록해 두었습니다. 훅은 실행 사본의 스크립트를 가리킵니다.

- Claude: `~/.claude/settings.json`의 `hooks`에 `Stop`, `SessionStart`(matcher `startup|resume`), `UserPromptSubmit` 세 개.
- Codex: `~/.codex/hooks.json`에 같은 세 개. Codex 설정 파일 `config.toml`에는 이 훅들을 신뢰한다는 기록(`[hooks.state]`)이 함께 있습니다.
- Antigravity: `~/.gemini/config/hooks.json`에 `SessionStart`, `PreInvocation`, `Stop` 세 개. 명령 줄에 한글 경로를 넣지 않으려고 `%USERPROFILE%\.agents-bridge\`에 ASCII 경로의 작은 스크립트를 두고, 그 스크립트가 실행 사본의 `handoff-agy.js`를 불러옵니다.

등록 방법과 형식은 [getting-started.md](getting-started.md#훅-등록하기-공유-기록)에 있습니다.

## NAS

- Synology NAS입니다. PC에는 RaiDrive로 공유 폴더가 드라이브 문자로 연결됩니다.
- NAS에서는 Docker로 NAS 쪽 조정 서버(`CLUSTER_ROLE=nas-coordinator`, `deploy/docker-compose.yml`)를 돌립니다. 같은 Docker 폴더 아래에 자료 보관소와 NAS 카탈로그를 둡니다.
- PC 서버는 그 폴더들을 드라이브 연결로 직접 읽고 씁니다. 2026-12-09에 PC 서버의 `/api/cluster/status`를 보니 연결된 워커는 0대였습니다. PC 서버가 NAS 조정 서버를 거쳐 일하는 구성은 아닙니다. 클러스터 구성은 [cluster.md](cluster.md)에 있습니다.
- NAS 드라이브가 연결되지 않으면 실행 사본을 읽을 수 없어 서버가 뜨지 않습니다. 자동 실행 루프는 드라이브가 나타날 때까지 기다리고, 3분이 지나면 화면에 안내 메시지를 한 번 띄웁니다.

## 집 밖에서 접속

- **주 경로:** Synology의 역방향 프록시(HTTPS)가 바깥 주소로 온 요청을 PC 서버의 `47831` 포트로 넘깁니다. 서버는 `--proxy`로 떠 있어, 프록시가 덧붙인 `X-Forwarded-For`의 마지막 값을 방문자 주소로 써 틀린 비밀번호를 셉니다. HTTPS로 전달되면 로그인 쿠키에 `Secure`를 붙입니다. 전달 헤더가 붙은 요청은 다른 기기로 보고 비밀번호를 요구합니다. 믿는 프록시는 기본값(사설망 주소 전부)이고 `AGENTCHAT_TRUSTED_PROXIES`는 쓰지 않습니다. 설정 순서는 [remote-access.md](remote-access.md#nas-역방향-프록시로)에 있습니다.
- **예비 경로:** Tailscale을 PC에 깔아 두었습니다. 서버가 `--lan`으로 모든 주소에서 듣고 있으므로 Tailscale 주소로도 열 수 있고, 이때도 비밀번호를 묻습니다.
- **로그인 방식:** 비밀번호 파일 방식(`authMode: token`)입니다. 이 PC의 창은 비밀번호 없이 열립니다.
- **휴대폰:** 휴대폰 브라우저로 같은 주소를 열어 씁니다.

자세한 것은 [security.md](security.md)에 있습니다.

## 백업

- 기본 위치는 PC의 `<로컬 데이터>\backups`이고, NAS 폴더가 「추가 위치」입니다.
- 백업 시점 하나는 약 30MB, 처음 한 번은 조각 묶음 약 290MB가 더 쓰였습니다(2026-12-09, 이 PC에서 측정).
- 백업 암호화는 꺼 두었습니다.

자세한 것은 [backup.md](backup.md)에 있습니다.

## 웹판과 데스크톱 저장소

- **[데스크톱 저장소](https://github.com/timmy518/acc-studio-desktop)** — Windows 앱과 내장 서버를 함께 관리합니다. 이 저장소의 `main`에서 [Windows 설치 파일](desktop.md)을 빌드합니다.
- **웹판 공개 저장소(`timmy518/acc-studio`)** — 개발 폴더의 자동 푸시 목적지입니다. 개발 저장소 폴더가 프로젝트로 등록되어 있어, 그 폴더에서 돈 턴이 끝나면 바뀐 파일을 자동으로 커밋해 이 저장소로 푸시합니다([projects.md](projects.md#7-자동-푸시)). 이 프로젝트는 `/cluster`에서 「공개 저장소에도 푸시」를 허용해 두었고, 푸시마다 공개 푸시 검사를 거칩니다([projects.md](projects.md#78-푸시-전-비밀값-검사)). 같은 규칙의 개인정보 점검은 `npm run check`로도 돌립니다([security.md](security.md#푸시-전-점검)).
- **비공개 보관 저장소** — 공개 전 이력(커밋 82개)을 보관만 하는 별도의 비공개 저장소입니다. 더는 푸시하지 않습니다.

## NAS 없이 PC 한 대만 쓰는 경우와 무엇이 다른지

| 항목 | 작성자 환경 | PC 한 대 (`npm start`) |
|---|---|---|
| 프로그램 위치 | NAS 공유 폴더(드라이브 연결) | PC의 아무 폴더 |
| 대화 기록·상태 파일 | NAS | `<프로그램 폴더>\handoff\` |
| 작업 기록 DB | PC 로컬 디스크 | `<프로그램 폴더>\handoff\state\` |
| 자료 보관소·NAS 카탈로그 | NAS Docker 폴더 | 자료 보관소는 `WORK_VERSION_LIBRARY`를 정하지 않으면 없음. NAS 카탈로그는 상태 폴더 아래 `nas-catalog` |
| 백업 | PC 기본 + NAS 추가 위치 | `<프로그램 폴더>\backups`만. 추가 위치는 원하면 다른 디스크·USB 등으로 지정 |
| 포트 | 47831 (실행 인수) | 47862 (아무것도 주지 않을 때의 기본값) |
| 다른 기기 접속 | `--lan --proxy`, NAS 역방향 프록시 | 기본은 이 PC만. 필요하면 `--lan`, 밖에서는 VPN이나 터널 |
| 서버 상시 실행 | 자동 실행 루프 | 없음. 터미널에서 직접 실행 |
| 「서버 다시 시작」 | 동작 | 버튼이 보이지 않거나(접속 패널이 없음) 거절됨 |
| NAS 드라이브가 끊길 때 | 서버가 뜨지 않음 | 해당 없음 |

PC 한 대 구성의 설치 순서는 [getting-started.md](getting-started.md)에, 나중에 NAS를 더하는 방법은 [getting-started.md](getting-started.md#나중에-nas를-더하기)에 있습니다.

## 이 환경에서 확인하지 못한 것

- macOS와 Linux에서 PC 서버를 돌려 본 적이 없습니다. 코드에 Windows 전용 경로 탐색과 기능이 있습니다(CLI 위치, 「다른 앱에서 열기」 등).
- Safari와 Firefox에서 화면을 본 기록이 없습니다. 작성자는 PC 브라우저와 휴대폰 브라우저로 쓰며, 브라우저 종류별로 따로 확인하지는 않았습니다.
- 해시 방식 로그인(`login-auth.json`)은 이 PC 서버에서 쓰지 않습니다. 비밀번호 파일 방식만 매일 씁니다.
- Antigravity가 실행 중인 턴에 다른 모델의 질문을 받는 경로는 실제 턴으로 시험하지 않았습니다.
- 서버가 NAS 조정 서버의 워커로 일하는 구성(`npm run worker`)은 이 환경에서 쓰지 않습니다.
- 옆 패널 터미널의 `node-pty` 경로는 이 PC에 `node-pty`가 없어 돌려 보지 못했습니다. Codex CLI 경로만 실제로 확인했습니다.
- 옆 패널 브라우저에 실제 한글 입력기로 손으로 치는 입력, 휴대폰 키보드와 터치 조작은 확인하지 못했습니다.

## 관련 문서

- [getting-started.md](getting-started.md) — 설치와 초기 설정
- [operations.md](operations.md) — 운영과 문제 해결
- [security.md](security.md) — 로그인·외부 접속·암호 금고
- [backup.md](backup.md) — 자동 백업과 복원
- [cluster.md](cluster.md) — 다기기 클러스터와 NAS Docker
- [settings-env.md](settings-env.md) — 환경변수·실행 인수·설정 파일
- [projects.md](projects.md) — 프로젝트 등록과 자동 푸시

## 근거 코드

- `src/server/live-view.js` — 로컬 설정 파일 읽기와 기본 경로
- `src/server/server-listeners.js` — `PORT`, `--lan`, `--proxy`, `--tunnel-port`
- `src/server/cli-runtime.js` — `CLAUDE_BIN`, `CODEX_BIN`, `AGY_BIN`
- `src/server/restart-guard.js` — `AGENT_CHAT_LOOP_PID`
- `src/server/window-status.js` — `/api/meta`
- `src/server/history-routes.js` — `/api/usage`
- `src/server/launch-guard.js` — 서버가 시작할 때 지우는 API 과금 환경변수
- `bin/option-a.js` — PC 실행기의 경로 배치
- `src/backup/backup-incremental.js` — 기본 백업 위치(`defaultLocalBackupDir`)
- `src/auth/secret-vault.js` — 마스터 키 위치
- `src/studio/ops/studio-bins.js` — 선택 도구 탐지
- `deploy/docker-compose.yml`, `deploy/start-nas.js` — NAS 조정 서버
- `hooks/handoff.js`, `hooks/handoff-agy.js` — 훅
- 저장소 밖(작성자 PC, 읽어서 확인): 자동 실행 루프, 재시작 대기 스크립트, 시작 프로그램 vbs, 자동 실행 중지 스크립트, 세 CLI의 훅 설정 파일, 실행 사본의 `option-a.local.json`
- 실행 결과: `claude --version`, `codex --version`, `agy --version`, `node --version`, 운영 서버 `GET /api/meta`·`/api/usage`·`/api/cluster/status` (2026-12-09)
