# 환경변수·실행 인수·설정 파일

[English](../en/settings-env.md) | **한국어**

> 2026-12-15 기준 · 1.9.5

화면에 없는 설정을 모았습니다. 서버를 띄우는 명령과 인수, 코드가 읽는 환경변수 전부, 프로그램이 만들고 읽는 설정 파일과 상태 파일의 위치를 적었습니다. 화면에서 바꾸는 설정은 [settings.md](settings.md)에 있습니다.

## 목차

- [1. 실행 명령](#1-실행-명령)
- [2. 서버 실행 인수](#2-서버-실행-인수)
- [3. 실행 방식별로 자동으로 정해지는 값](#3-실행-방식별로-자동으로-정해지는-값)
- [4. 보조 명령의 인수](#4-보조-명령의-인수)
- [5. 환경변수: 사용자가 정하는 것](#5-환경변수-사용자가-정하는-것)
- [6. 환경변수: 서버가 턴에 넣어 주는 내부용](#6-환경변수-서버가-턴에-넣어-주는-내부용)
- [7. option-a.local.json](#7-option-alocaljson)
- [8. 설정 파일과 상태 파일](#8-설정-파일과-상태-파일)
- [9. CLI 쪽 훅 설정](#9-cli-쪽-훅-설정)
- [10. 커밋하면 안 되는 파일](#10-커밋하면-안-되는-파일)
- [관련 문서](#관련-문서)
- [근거 코드](#근거-코드)

이 문서의 자리표시: `<프로그램 폴더>`는 저장소를 받은 폴더, `<사용자>`는 Windows 사용자 이름, `<상태 폴더>`·`<기록 폴더>`는 8장에서 정의합니다.

## 1. 실행 명령

`package.json`의 스크립트와 `bin/` 아래 파일입니다. 모두 `<프로그램 폴더>`에서 실행합니다. 설치와 첫 실행 순서는 [getting-started.md](getting-started.md)를 보세요.

| 명령 | 실제로 도는 파일 | 하는 일 |
|---|---|---|
| `npm start` | `bin/server.js` → `src/server/live-view.js` | 기본 실행. 기록과 상태를 모두 `<프로그램 폴더>/handoff/` 아래에 둡니다. 포트 기본 47862, 이 PC(127.0.0.1)에서만 접속 |
| `npm run start:pc` | `bin/option-a.js` | PC 권장 구성. 상태를 `%USERPROFILE%\AppData\Local\agentchat-vcs-local`에 두고, NAS가 연결돼 있으면 자료·카탈로그·추가 백업 위치를 NAS로 잡습니다. `--lan --proxy`를 켜고 띄웁니다 |
| `npm run lab` | `bin/lab.js` | 격리 시험판. `<프로그램 폴더>/lab-data/`만 쓰고, PC의 Claude·Codex 세션 목록을 가져오지 않습니다. 포트 47862 고정, 이 PC에서만 접속 |
| `npm run worker` | `bin/worker.js` | 다른 PC를 NAS 코디네이터의 원격 워커로 붙입니다([cluster.md](cluster.md)) |
| `npm run backup -- <명령>` | `bin/backup.js` → `src/backup/backup-state.js` | 수동 백업 만들기·검증·복원(4-1절) |
| `npm run check` | `scripts/privacy-check.js`, `tests/page/page-test.js`, `scripts/docs/check.js` | 푸시 전 비밀값·개인정보 검사, 웹 페이지 구문 검사와 문서 짝 검사. 모델을 부르지 않습니다 |
| `npm test` | `node --test tests/…` | 핵심 시험 21개 파일. 임시 폴더에서 돌고 모델을 부르지 않습니다(약 30초) |
| `npm run test:all` | `scripts/run-all-tests.js` | 모든 시험을 하나씩 차례로 돌립니다(약 7분). 인수로 일부만 고릅니다(예: `npm run test:all -- window`, 목록은 `-- --list`) |
| `npm run docs:check` | `scripts/docs/check.js` | 한국어판·영어판 문서의 짝, 구조, 링크, 그림을 검사합니다 |
| `npm run docs:stamp` | `scripts/docs/check.js --stamp` | 문서 짝마다 두 파일의 해시를 `docs/i18n-sync.json`에 기록합니다 |
| `npm run docs:embed` | `scripts/docs/embed.js` | 문서의 그림 줄을 그림 블록으로 바꿉니다 |
| (스크립트 없음) `node bin/ops-health.js` | `src/studio/ops/studio-ops-health.js` | 작업 기록 저장소의 쓰이지 않는 객체 정리(4-2절) |
| (스크립트 없음) `node bin/gateway.js <spec.json>` | `src/studio/ops/studio-gateway.js` | 에이전트 작업공간용 외부 작업자 게이트웨이. `lab-data`만 대상으로 하며, spec 파일의 `port`(기본 47863)와 `host`(기본 127.0.0.1)로 엽니다. 시험용입니다 |
| (스크립트 없음) `node deploy/start-nas.js` | NAS Docker 이미지의 시작 명령 | NAS 코디네이터 실행(3장, [cluster.md](cluster.md)) |
| (스크립트 없음) `node deploy/vault-cli.js` | 암호 금고·로그인 비밀번호 관리(4-3절) | |

**포트에 주의하세요.** 인수 없이 `npm start`를 실행하면 `47862`로 뜹니다. 47831로 쓰려면 `npm start -- 47831`처럼 포트를 넘깁니다. `npm run start:pc`와 `npm run lab`도 기본 47862라서, 둘을 함께 띄우려면 `start:pc` 쪽에 `PORT`를 다른 값으로 줘야 합니다(`lab`은 포트를 바꿀 수 없습니다).

## 2. 서버 실행 인수

`npm start -- <인수>` 또는 `node bin/server.js <인수>`로 넘깁니다. 인수는 이 네 가지뿐입니다.

| 인수 | 효과 | 환경변수 대응 | 우선순위 |
|---|---|---|---|
| 숫자 (예: `47831`) | 그 포트로 엽니다 | `PORT` | 숫자 인수 > `PORT` > 47862 |
| `--lan` | 모든 네트워크 주소(0.0.0.0)에서 연결을 받습니다. 같은 네트워크의 다른 기기가 접속할 수 있고, 그 기기는 비밀번호로 로그인해야 합니다 | `LIVE_VIEW_HOST=0.0.0.0` 또는 `::` | 둘 중 하나만 있어도 켜집니다 |
| `--proxy` | 앞에 역방향 프록시가 있다고 봅니다. 믿는 프록시(`AGENTCHAT_TRUSTED_PROXIES`)에서 온 요청은 접속 주소를 `X-Forwarded-For`의 마지막 값에서 읽고, 프록시가 https로 전달하면 쿠키에 Secure를 붙입니다. 전달 헤더가 붙은 요청은 이 인수와 상관없이 늘 다른 기기로 봅니다 | `LIVE_VIEW_PROXY=1` | 둘 중 하나만 있어도 켜집니다 |
| `--tunnel-port=<포트>` | `127.0.0.1:<포트>`에서 한 번 더 듣고, 이 포트로 들어온 요청은 모두 다른 기기로 봅니다. 이 PC에서 도는 터널(Tailscale Serve·Funnel 등)을 이 포트로 보냅니다. 값은 `=`로 붙여 씁니다 | `AGENTCHAT_TUNNEL_PORT` | 인수가 이깁니다. 띄어 쓰거나 맞지 않는 값이면 서버가 시작하지 않습니다 |

- `--lan` 없이 `LIVE_VIEW_HOST`에 다른 주소를 주면 그 주소에서만 받습니다.
- 앞에 프록시가 없는데 `--proxy`를 켜면, 같은 네트워크의 기기가 헤더로 주소를 꾸며 주소별 로그인 잠금을 피할 수 있습니다. 프록시를 쓸 때만 켜고, 프록시 주소를 `AGENTCHAT_TRUSTED_PROXIES`에 적어 좁히세요. 접속 보안은 [security.md](security.md), 밖에서 접속하는 길은 [remote-access.md](remote-access.md)가 다룹니다.

## 3. 실행 방식별로 자동으로 정해지는 값

`start:pc`, `lab`, NAS 실행은 서버를 띄우기 전에 환경변수를 정해 둡니다. "강제"는 사용자가 같은 환경변수를 줘도 덮어쓴다는 뜻입니다.

| 값 | `npm start` | `npm run start:pc` | `npm run lab` | NAS (`deploy/start-nas.js`) |
|---|---|---|---|---|
| 데이터 루트 | `<프로그램 폴더>` | `AGENTCHAT_LOCAL_DATA`, 없으면 `%USERPROFILE%\AppData\Local\agentchat-vcs-local` (Windows 밖: `~/.local/share/agentchat-vcs-local`) | `<프로그램 폴더>/lab-data` | `NAS_DATA_DIR`, 없으면 `<프로그램 폴더>/nas-data` (Docker: `/data`) |
| 기록 폴더 | `<프로그램 폴더>/handoff` | `<데이터 루트>/handoff` (강제) | `<데이터 루트>/handoff` (강제) | `<데이터 루트>/handoff` (강제) |
| 상태 폴더 | `<기록 폴더>/state` | `<기록 폴더>/state` (강제) | 같음 (강제) | 같음 (강제) |
| 작업 기록 작업공간 | `<상태 폴더>/projects` | `<데이터 루트>/projects` (강제) | 같음 (강제) | 같음 (강제) |
| 자료 보관 폴더 | 없음 | NAS가 있으면 `<NAS 루트>/data/materials`, 없으면 `<데이터 루트>/materials` | `<데이터 루트>/materials` | `<데이터 루트>/materials` |
| NAS 카탈로그 | `<상태 폴더>/nas-catalog` | NAS가 있으면 `<NAS 루트>/data/nas-catalog`, 없으면 `<데이터 루트>/nas-catalog` | 기본 | `<데이터 루트>/nas-catalog` |
| 기본 작업 폴더 | 사용자 홈 폴더 | `<데이터 루트>/projects/default` | `<데이터 루트>/projects/demo` (예제 파일 포함) | `<데이터 루트>/projects` 안의 첫 폴더 |
| 접속 비밀번호 폴더 | `<프로그램 폴더>/access` | `<데이터 루트>/access` | `<데이터 루트>/access` | `<데이터 루트>/access` |
| 포트 | 인수 > `PORT` > 47862 | `PORT` > 47862 | 47862 (고정) | `PORT` > 47862 |
| 받는 주소 | 127.0.0.1 | `--lan` (강제) | 127.0.0.1 (강제) | `--lan` (강제) |
| 프록시 모드 | 끔 | 켬 (강제) | 끔 (강제) | `LIVE_VIEW_PROXY`를 따름(Compose 파일은 1) |
| 로그인 방식 | 해시 파일이 있으면 해시, 없으면 비밀번호 파일 | 같음 | 같음 | 해시 (강제) |
| 클러스터 역할 | coordinator | coordinator (`CLUSTER_ROLE` 지움) | coordinator | nas-coordinator (강제) |
| 원격 창에서 작업 기록·클러스터 | 허용 | 허용 | 허용 | 허용 (강제) |
| 새 상태 파일의 제목 붙이기·자동 스냅샷 | 제목 켬 | 둘 다 끔 | 둘 다 끔 | 둘 다 끔 |
| 자동 백업 처음 설정 | 이 PC 기본 위치 | 이 PC 기본 위치 + NAS가 있으면 `<NAS 루트>/backups`(또는 `AGENTCHAT_NAS_BACKUP_DIR`)를 추가 위치로, 암호화 끔 | 이 PC 기본 위치 | `/backups`(또는 `NAS_DEFAULT_BACKUP_MOUNT`)가 있으면 그곳을 이 PC 위치로, 암호화 끔 |
| 등록한 폴더만 기록(`WORK_TRACK_ONLY`) | 켬 | 꺼짐(작업공간 경로를 정하므로) | 꺼짐 | 꺼짐 |

- 실행 방식이 지우는 환경변수: `start:pc`는 `AGENT_CHAT_JOB`, `AGENT_CHAT_PORT`, `LIVE_VIEW_TOKEN`, `AGENTS_HANDOFF_SKIP`, `CLUSTER_ROLE`를 지웁니다. `lab`은 `CLUSTER_ROLE` 대신 `AGENT_CHAT_LOOP_PID`, `LIVE_VIEW_PROXY`를 지웁니다. API 과금 환경변수는 실행 방식과 상관없이 서버가 시작할 때 지웁니다(5-4절, `AGENTCHAT_ALLOW_API_KEYS=1`이면 둠).
- `start:pc`는 NAS에 이미 해시 로그인 파일(`<NAS 루트>/data/handoff/state/login-auth.json`)이 있고 이 PC에 없으면 한 번 복사해 옵니다.
- NAS 실행은 클러스터 토큰을 `CLUSTER_TOKEN` → 금고 → 새로 만들기 순으로 정해 금고에 넣습니다. 로그인 비밀번호가 없으면 `LIVE_VIEW_TOKEN`(6자 이상)을 처음 비밀번호로 해시해 저장하고, 그것도 없으면 무작위 값으로 정한 뒤 `vault-cli.js set-password`로 바꾸라고 안내합니다. 이어서 `LIVE_VIEW_TOKEN`을 지웁니다.

## 4. 보조 명령의 인수

### 4-1. 백업 (`npm run backup -- …`)

| 명령 | 인수 | 하는 일 |
|---|---|---|
| `create` | `--state <폴더>` (없으면 `AGENTS_STATE_DIR`, 그것도 없으면 `<프로그램 폴더>/lab-data/handoff/state`), `--out <파일>` (없으면 OS 임시 폴더), `--catalog`, `--library`, `--area` | 그 상태 폴더를 백업 파일 하나로 만듭니다. `--state`를 서버와 다른 폴더로 주면 환경변수의 카탈로그·자료·작업공간 폴더를 끌어오지 않습니다 |
| `verify` | `--in <파일>` (또는 첫 인수), `--store <폴더>` | 임시 폴더에 복원해 보고 지웁니다 |
| `restore` | `--in <파일>`, `--to <새 폴더>`, `--store <폴더>` | 새 폴더에 복원합니다. 실행 중인 서버의 파일은 건드리지 않습니다 |

암호화한 백업은 `BACKUP_PASSPHRASE` 환경변수(또는 `--passphrase`)로 암호를 줍니다. 둘 다 있으면 환경변수가 이깁니다. 백업 구조와 복원 순서는 [backup.md](backup.md)를 보세요.

### 4-2. 저장소 정리 (`node bin/ops-health.js`)

`node bin/ops-health.js gc-objects <상태 폴더> [--apply]` 한 가지입니다. `--apply`가 없으면 지울 대상만 보여 줍니다. 서버를 끈 상태에서 쓰는 명령입니다([operations.md](operations.md)).

### 4-3. 암호 금고 (`node deploy/vault-cli.js`)

공통 인수: `--state <상태 폴더>` (없으면 `AGENTS_STATE_DIR`, 그것도 없으면 `/data/handoff/state` — Docker 안의 경로라 PC에서는 꼭 지정), `--master-key <파일>`.

| 명령 | 하는 일 |
|---|---|
| `status` | 금고와 로그인 상태(키 이름만, 값은 출력하지 않음) |
| `auth-status` | 해시 로그인 상태 |
| `set-password` | 접속 비밀번호를 해시로 저장. `VAULT_NEW_PASSWORD` 환경변수, `--stdin`, 또는 입력 창으로 받습니다. `--new-recovery`로 복구 코드를 새로 만들고, `--json`으로 결과를 JSON으로 냅니다. 서버를 다시 시작하지 않아도 반영되고 모든 기기가 로그아웃됩니다 |
| `reset-recovery` | 복구 코드를 새로 발급(기존 코드 폐기) |
| `init-key` | 마스터 키가 없으면 만듭니다 |
| `set <이름>` | 금고에 값 저장. `--value` 또는 `VAULT_SECRET_VALUE` |
| `delete <이름>` | 금고에서 지움 |
| `ensure-nas-tokens` | 클러스터 토큰과 로그인 비밀번호가 없으면 무작위로 만듭니다 |

금고 키 이름은 `cluster.token`, `backup.passphrase`, `nas.password`입니다. 금고 구조는 [security.md](security.md)를 보세요.

### 4-4. 워커 (`npm run worker -- …`)

| 인수 | 하는 일 | 저장 |
|---|---|---|
| `--coordinator <주소>` | 접속할 코디네이터. 없으면 `CLUSTER_COORDINATOR`, 그다음 저장된 값. 처음에는 반드시 필요합니다 | 워커 `config.json` |
| `--name <이름>` | 클러스터에 보일 이름. 없으면 저장된 값, 그다음 컴퓨터 이름 | `config.json` |
| `--max-jobs <수>` | 동시에 받을 작업 수. `0` 또는 `unlimited`는 제한 없음(기본) | `config.json` |
| `--vault-state <폴더>` | 클러스터 토큰을 읽을 NAS 쪽 금고 상태 폴더 | `config.json` |
| `--master-key <파일>` | 그 금고의 마스터 키 | `config.json` |
| `--token <값>` | 클러스터 토큰을 직접 줍니다. 없으면 `CLUSTER_TOKEN`, 그다음 NAS 금고, 그다음 이 PC의 금고 | 이 PC의 금고(평문 저장 안 함) |
| `--replace` | 이미 돌고 있는 워커를 끄고 새로 띄웁니다. 없으면 기존 워커가 있을 때 그냥 끝납니다 | 저장 안 함 |

워커 폴더는 `AGENTCHAT_WORKER_HOME`, 없으면 `%USERPROFILE%\AppData\Local\agentchat-worker`(Windows 밖: `~/.config/agentchat-worker`)입니다.

### 4-5. 개인정보 검사 (`node scripts/privacy-check.js [폴더]`)

인수로 준 폴더(없으면 저장소 루트)에서 커밋하면 안 되는 비밀값·개인정보 형태를 찾습니다. 비밀값 무늬는 이 파일에, 이메일·사용자 경로·IP·DDNS 규칙은 공개 푸시 검사와 같은 `src/studio/vcs/public-scan.js`에 있습니다.

## 5. 환경변수: 사용자가 정하는 것

코드에서 `process.env.`로 읽는 이름을 전부 찾아 묶었습니다. "읽는 곳"은 서버(`src/server/live-view.js`와 그 모듈), 훅(`hooks/handoff*.js`), MCP(`hooks/*-mcp.js`), 워커(`bin/worker.js`, `src/cluster/worker-agent.js`), 실행기(`bin/option-a.js`, `bin/lab.js`), NAS(`deploy/start-nas.js`), CLI(`bin/backup.js`, `deploy/vault-cli.js`)입니다. 서버가 읽는 값은 모두 서버를 다시 시작해야 반영됩니다. Windows PowerShell에서는 `$env:이름 = "값"; npm start`처럼 줍니다.

### 5-1. 접속과 로그인

| 이름 | 기본값 | 뜻 | 읽는 곳 | 화면 설정과 겹칠 때 |
|---|---|---|---|---|
| `PORT` | 47862 | 서버 포트 | 서버, 실행기, NAS | 숫자 인수가 이깁니다 |
| `LIVE_VIEW_HOST` | 127.0.0.1 | 받는 주소. `0.0.0.0`이나 `::`이면 `--lan`과 같습니다 | 서버, 실행기, NAS | 없음 |
| `LIVE_VIEW_PROXY` | 없음 | `1`이면 `--proxy`와 같습니다 | 서버 | 없음 |
| `AGENTCHAT_TUNNEL_PORT` | 없음 | `--tunnel-port=<포트>`와 같습니다. 이 PC의 터널은 `127.0.0.1`로 연결합니다. 기본 포트와 다른 1~65535 사이의 정수를 지정합니다 | 서버 | 인수가 이깁니다 |
| `AGENTCHAT_TRUSTED_PROXIES` | 없음(이 PC와 사설망 주소 전부) | 접속 주소 헤더를 믿을 프록시의 주소나 범위, 쉼표로 구분(예: `192.0.2.10, 198.51.100.0/24`). 이 PC(루프백)는 늘 믿습니다 | 서버 | 없음 |
| `AGENTCHAT_CLIENT_IP_HEADER` | `x-forwarded-for` | 믿는 프록시가 방문자 주소를 넣는 헤더. `x-forwarded-for`는 마지막 값을, 다른 이름(예: `cf-connecting-ip`, `x-real-ip`)은 첫 값을 읽습니다 | 서버 | 없음 |
| `AGENTCHAT_LOGIN_GLOBAL_LIMIT` | 30 | 모든 주소를 합쳐 15분 안에 이만큼 틀리면 15분 동안 다른 기기의 로그인을 모두 거절합니다. `0`이면 끕니다 | 서버 | 없음 |
| `LIVE_VIEW_AUTH_MODE` | 없음(비밀번호 파일 방식) | `hash`이면 해시 로그인. `<상태 폴더>/login-auth.json`이 있어도 해시 방식이 됩니다 | 서버, 실행기 | 없음 |
| `LIVE_VIEW_TOKEN` | 없음 | 비밀번호 파일 방식에서 시작할 때 쓸 비밀번호. NAS 실행에서는 처음 비밀번호 | 서버, NAS | 비밀번호 파일이 있으면 서버가 처음 확인할 때 파일 값으로 바뀝니다(코드 동작). 사실상 파일이 없을 때만 쓰입니다 |
| `LIVE_VIEW_TOKEN_DIR` | `<프로그램 폴더>/access` | 비밀번호 파일(`password.txt`) 폴더 | 서버, 실행기, NAS | 「접속」의 「비밀번호 새로 만들기」는 이 폴더의 파일을 고칩니다 |
| `AGENTCHAT_LANG` | 없음(서버 컴퓨터의 언어) | 「⚙ 화면 언어」가 「자동」일 때 쓸 언어. `ko`로 시작하면 한국어, 그 밖에는 영어 | 서버(백업 작업 프로세스에도 넘김) | 화면에서 한국어나 English를 고르면 화면 값이 이깁니다 |

### 5-2. 기록·상태 폴더 위치

| 이름 | 기본값 | 뜻 | 읽는 곳 | 겹칠 때 |
|---|---|---|---|---|
| `AGENTS_HANDOFF_LOG` | `<프로그램 폴더>/handoff/handoff.jsonl` | 공유 기록 파일. 그 폴더가 `<기록 폴더>`입니다 | 서버, 실행기·NAS가 정함 | 없음 |
| `AGENTS_STATE_DIR` | `<기록 폴더>/state` | 상태 폴더. 대화 이름, ⚙ 설정, 로그인, 사용량 등 | 서버, 백업 CLI, 금고 CLI | 없음 |
| `AGENTS_HANDOFF_DIR` | 훅 파일 옆 `../handoff` | 훅이 기록을 쓰는 중앙 폴더 | 훅(실행기·NAS가 정해 두면 창에서 띄운 CLI의 훅이 물려받음) | 없음 |
| `AGENTS_HANDOFF_PENDING` | OS 임시 폴더의 `agents-handoff` | 훅이 질문을 잠시 보관하는 폴더 | 훅 | 없음 |
| `AGENTS_DEFAULT_CWD` | 없음(사용자 홈 폴더) | 서버 기본 작업 폴더 | 서버 | ⚙ 「작업 폴더」가 먼저입니다. 가리키는 폴더가 없으면 건너뛰고 홈 폴더를 씁니다 |
| `AGENTCHAT_PROJECTS_SEED` | `<프로그램 폴더>/projects.local.json` | 처음 시작할 때 한 번 넣을 프로젝트 묶음과 대화 지정 파일(8-1절) | 서버 | 없음 |

### 5-3. 작업 기록(자체 버전관리)

| 이름 | 기본값 | 뜻 | 읽는 곳 | 겹칠 때 |
|---|---|---|---|---|
| `WORK_VERSIONS_DISABLE` | 없음(켬) | `1`이면 작업 기록, 자동 백업, `/versions`, 클러스터의 프로젝트 기능이 꺼집니다. 턴 컨텍스트와 프로젝트 등록부는 상태 폴더의 `turn-context.sqlite`와 `projects.sqlite`를 각각 사용합니다 | `src/server/work-stores.js` | 끄면 자동 스냅샷 기본값이 켬이 됩니다([settings.md](settings.md#4-6-스냅샷)) |
| `WORK_VERSION_STATE_DIR` | 상태 폴더 | 작업 기록 DB(`work-versions.sqlite`), 백업 설정, 금고가 있는 폴더 | 서버 | 없음 |
| `WORK_VERSION_AREA` | `<작업 기록 상태 폴더>/projects` | 작업공간·분기 폴더 | 서버, 백업 CLI | 없음 |
| `WORK_VERSION_LIBRARY` | 없음 | 프로젝트 참고 자료 보관 폴더. 정하면 서버가 만듭니다 | 서버, 백업 CLI | 없음 |
| `NAS_CATALOG_DIR` | `<작업 기록 상태 폴더>/nas-catalog` | 프로젝트 카탈로그 폴더 | 서버, 백업 CLI | 없음 |
| `WORK_TRACK_ONLY` | 작업공간 경로를 따로 정하지 않으면 `1` | `1`이면 등록한 프로젝트 폴더와 `work-context.json`이 있는 폴더에서만 작업 기록을 남깁니다 | 서버 | 없음 |
| `WORK_ALLOW_ANY_FOLDER` | `1` | `1`이면 시스템 폴더를 뺀 아무 폴더나 작업 폴더로 허용 | 서버 | 없음 |
| `WORK_ALLOW_REMOTE` | `1` | `1`이면 로그인한 원격 창에서도 /versions·/cluster·작업 기록 Git 경로를 엽니다 | 서버 | 없음 |
| `WORK_STUDIO_UI` | 없음 | `1`이면 닫아 둔 에이전트 작업공간 화면(`/versions/studio`)과 그 API를 엽니다. 예전 시험 묶음이 씁니다 | 서버 | 없음 |
| `WORK_ISOLATE_IMPORTS` | 없음(`lab`은 1) | `1`이면 PC의 Claude·Codex 세션 목록을 가져오지 않습니다 | 서버 | 없음 |
| `WORK_ENABLE_FILE_JOURNAL` | 없음 | `1`이면 파일 변경 저널을 켭니다(기록·금고·백업 폴더는 제외) | 서버 | 없음 |
| `WORK_DISABLE_TOUCHED` | 없음 | `1`이면 턴이 건드린 파일의 전후 기록을 끕니다 | 서버 | 없음 |
| `WORK_ALLOW_TEMP_AUTO` | 없음 | `1`이면 AppData·/tmp 아래 폴더도 자동 기록 대상에 넣습니다 | 서버 | 없음 |
| `WORK_SCOPE_BASELINES` | `1` | 대화의 프로젝트에 속한 등록 폴더만 비교합니다. `0`은 모든 등록 폴더를 비교합니다 | 서버 | 없음 |
| `WORK_MAX_FILE_BYTES` | 512 MiB | 스냅숏할 파일 하나의 최대 크기 | 서버 | 없음 |
| `WORK_MAX_TOTAL_BYTES` | 2 GiB | 한 번에 스냅숏할 전체 크기 | 서버 | 없음 |
| `WORK_MAX_ENTRIES` | 50,000 | 한 번에 기록할 파일 수 | 서버 | 없음 |
| `WORK_DIFF_MAX_BYTES` | 16 MiB | 차이·내용을 보여 줄 파일 최대 크기 | 서버 | 없음 |
| `WORK_VERSION_CONNECTIONS` | `<작업 기록 상태 폴더>/../../native-connections.json` | 에이전트 작업공간의 외부 표 연결 정의 파일 | 서버 | 없음 |
| `STUDIO_BIN_<이름>` | 프로그램 폴더의 `tools\bin`, PATH, 기본 설치 위치 순으로 찾음 | `jj`, `dolt`, `git`, `gh`, `python`, `tailscale` 실행 파일 경로(예: `STUDIO_BIN_JJ`). 파일이 실제로 있어야 쓰입니다 | 서버 | 어느 폴더보다 먼저 |
| `AGENTCHAT_TOOLS_DIR` | `<프로그램 폴더>\tools` | `npm ci`·`npm run tools`가 jj·Dolt를 넣는 폴더(그 안의 `bin`). 서버도 이 폴더의 `bin`을 가장 먼저 찾습니다. 절대 경로로, 설치할 때와 서버에 똑같이 줍니다 | 설치 스크립트(`scripts/install-tools.js`), 서버 | 없음 |
| `AGENTCHAT_SKIP_TOOLS` | 없음 | `1`이면 `npm ci`·`npm install`이 jj·Dolt를 받지 않습니다(`CI`가 있을 때도 받지 않음). `npm run tools`는 이 값과 상관없이 돕니다 | 설치 스크립트 | 없음 |

작업 기록 기능의 뜻은 [version-control.md](version-control.md)를 보세요. `src/server/cli-runtime.js`는 로컬 턴을 실행할 때 자식 프로세스 환경에서 다음 서버 전용 변수 13개를 뺍니다.

- `WORK_VERSION_STATE_DIR`, `WORK_VERSION_AREA`, `WORK_VERSION_LIBRARY`, `NAS_CATALOG_DIR`
- `WORK_ALLOW_ANY_FOLDER`, `WORK_ALLOW_REMOTE`, `WORK_TRACK_ONLY`
- `WORK_ISOLATE_IMPORTS`, `WORK_ENABLE_FILE_JOURNAL`, `WORK_VERSIONS_DISABLE`, `WORK_ALLOW_TEMP_AUTO`
- `WORK_STUDIO_UI`, `AGENT_CHAT_LOOP_PID`

### 5-4. 모델 CLI

| 이름 | 기본값 | 뜻 | 읽는 곳 | 겹칠 때 |
|---|---|---|---|---|
| `CLAUDE_BIN` | 서버는 홈의 `.local/bin/claude.exe`, `.local/bin/claude`, PATH의 `claude` 순으로 확인 | Claude Code 실행 파일 | 서버, 워커, `hooks/claude-mcp.js` | 없음 |
| `CODEX_BIN` | npm 전역 설치의 `codex.exe`가 있으면 그것, 없으면 `codex` | Codex 실행 파일 | 서버, 워커 | 없음 |
| `AGY_BIN` | `%USERPROFILE%\AppData\Local\agy\bin\agy.exe`가 있으면 그것, 없으면 `agy` | Antigravity CLI 실행 파일 | 서버, 워커 | 없음 |
| `AGENT_CHAT_CLI_RUNNER` | 없음 | 정하면 모든 모델 CLI를 `<이 값> <실행 파일> <인수…>`로 띄웁니다(서비스로 돌릴 때) | 서버 | 없음 |
| `AGENT_CHAT_JOB_TIMEOUT_MS` | 0 (제한 없음) | 턴 하나의 시간 제한(밀리초)의 처음 값. 0이면 「모두 중단」을 누를 때까지 돕니다 | 서버 | ⚙ 「턴 시간 제한」을 한 번이라도 고르면 그 값이 이깁니다 |
| `MCP_TOOL_TIMEOUT` | 1800000 (30분) | Claude 턴에 넘기는 MCP 도구 시간 제한. 위임처럼 오래 걸리는 도구 때문에 길게 잡혀 있습니다 | 서버가 Claude에 넘김 | 없음 |
| `CLAUDE_AUTO_UPDATE` | 없음(켬) | `0`이면 하루 한 번 하는 `claude update`를 끕니다 | 서버 | 없음 |
| `CLAUDE_UPDATE_CHECK_MS` | 600000 (10분) | 업데이트할 때가 됐는지 확인하는 간격 | 서버 | 없음 |
| `CLAUDE_UPDATE_START_MS` | `CLAUDE_UPDATE_CHECK_MS`와 같음 | 서버 시작 후 첫 확인까지 | 서버 | 없음 |
| `CLAUDE_PROBE_START_MS` | 90000 (90초) | 서버 시작 후 Claude 모델 이름을 처음 알아보기까지 | 서버 | 없음 |
| `CLAUDE_CONFIG_DIR` | 사용자 홈 | 서버가 `.claude.json`을 읽는 폴더 | 서버 | 없음 |
| `CLAUDE_SESSIONS_DIR` | 아래 참고 | Claude 세션 파일 폴더 | 서버(`claude-inbox.js`, `studio-rewind.js`) | 없음 |
| `CODEX_SESSIONS_DIR` | `%USERPROFILE%\.codex\sessions` | 작업 기록 되감기가 읽는 Codex 세션 폴더 | 서버(`studio-rewind.js`) | 없음 |
| `AGY_PRINT` | 없음 | `1`이면 Antigravity를 ACP 대신 print 모드로 돌립니다. 승인 카드와 창 도구가 없어집니다 | 서버 | 없음 |
| `AGY_ALLOW_CREDITS` | 없음 | `1`이면 Antigravity의 구독 밖 AI 크레딧 사용을 막지 않습니다. 없으면 크레딧을 끄도록 요청하고, CLI 설정에서 크레딧이 켜져 있으면 턴을 시작하지 않습니다 | 서버, 워커 | 없음 |
| `AGENTCHAT_ALLOW_API_KEYS` | 없음(지움) | `1`이면 아래 API 과금 환경변수를 지우지 않고 CLI에 그대로 넘깁니다 | 서버, 워커 | 없음 |

- **서버가 지우는 API 과금 환경변수(16개).** CLI가 구독 로그인 대신 API 계정으로 과금하지 않게, 서버는 시작할 때(`option-a.local.json`을 읽은 직후) 다음 변수를 자기 환경에서 지웁니다. 실행 방식(`npm start`, `start:pc`, `lab`, NAS, `live-view.js` 직접 실행)과 상관없고, 워커(`npm run worker`)도 시작할 때 같은 변수를 지웁니다. 지웠으면 콘솔에 `[ACC Studio] CLI가 구독 대신 API로 과금되지 않게 환경변수를 지웠습니다: …`로 이름만 적습니다(값은 적지 않습니다).
  - OpenAI·Codex: `OPENAI_API_KEY`, `CODEX_API_KEY`
  - Anthropic·Claude Code: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_AWS_API_KEY`, `ANTHROPIC_FOUNDRY_API_KEY`, `ANTHROPIC_FOUNDRY_AUTH_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`
  - Claude Code의 클라우드 공급자 전환: `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`, `CLAUDE_CODE_USE_MANTLE`
  - Google·Gemini: `GEMINI_API_KEY`, `GOOGLE_API_KEY`
- 구독 로그인 토큰(`CLAUDE_CODE_OAUTH_TOKEN`, `CODEX_ACCESS_TOKEN`)과 `*_BASE_URL`, `AZURE_OPENAI_API_KEY`는 지우지 않습니다. CLI에 API 키로 로그인해 둔 경우(저장된 키, Claude Code 설정의 `apiKeyHelper`나 `env` 블록)도 서버가 막지 못합니다([operations.md](operations.md#과금-주의)).

- `CLAUDE_SESSIONS_DIR`는 두 모듈이 다른 뜻으로 읽습니다. 다른 모델의 질문을 Claude 턴에 넣는 `claude-inbox.js`는 기본 `~/.claude/sessions`, 작업 기록 되감기의 `studio-rewind.js`는 기본 `~/.claude/projects`를 씁니다. 이 변수를 정하면 한쪽은 틀린 폴더를 보게 되므로 정하지 않는 것이 안전합니다.
- 창의 대화 목록이 읽는 세션 폴더(`~/.claude/projects`, `~/.codex/sessions`)는 위 변수와 상관없이 사용자 홈 기준입니다.

### 5-5. 자동 백업

| 이름 | 기본값 | 뜻 | 읽는 곳 | 겹칠 때 |
|---|---|---|---|---|
| `NAS_BACKUP_DIR` | 없음 | 백업 추가 위치(절대 경로). 시작할 때 지정한 폴더는 서버가 실행되는 동안 파일 저널과 개별 파일 자동 기록에서 제외합니다 | 서버 | 정하면 백업 화면의 추가 위치·암호화 설정 대신 이 값을 씁니다. 백업 화면에서 「설정 저장」을 한 번 누르면 그때부터 화면 설정이 이깁니다 |
| `NAS_BACKUP_ENCRYPT` | 없음 | `NAS_BACKUP_DIR`을 쓸 때 `0`이나 `false`면 암호화하지 않습니다. **없으면 암호화합니다** | 서버 | 위와 같음 |
| `BACKUP_PASSPHRASE` | 없음 | `NAS_BACKUP_DIR`로 암호화할 때의 암호(8자 이상). 백업 CLI의 암호이기도 합니다 | 서버, 백업 CLI | 서버는 금고의 백업 암호 대신 이 값을 씁니다 |
| `AGENTCHAT_NAS_BACKUP_DIR` | `<NAS 루트>/backups` | `start:pc`가 처음 백업 설정을 만들 때 쓸 추가 위치 | 실행기 | 백업 설정 파일이 이미 있으면 쓰지 않습니다 |
| `NAS_DEFAULT_BACKUP_MOUNT` | `/backups` | NAS 실행이 처음 백업 설정을 만들 때 쓸 위치 | NAS | 백업 설정 파일이 이미 있으면 쓰지 않습니다 |

- `NAS_BACKUP_DIR`만 주고 `BACKUP_PASSPHRASE`를 빼면 암호화가 켜진 채 암호가 없어 백업이 멈추고 「서버 백업 암호를 8자 이상으로 설정하세요」 문제가 표시됩니다. 암호 없이 쓰려면 `NAS_BACKUP_ENCRYPT=0`을 함께 주세요.
- 서버는 이 세 값을 읽은 뒤 환경에서 지워, 서버가 띄우는 모델 CLI에는 넘기지 않습니다.

### 5-6. PC 실행(`start:pc`)과 NAS

| 이름 | 기본값 | 뜻 | 읽는 곳 |
|---|---|---|---|
| `AGENTCHAT_LOCAL_DATA` | `%USERPROFILE%\AppData\Local\agentchat-vcs-local` | `start:pc`의 데이터 루트 | 실행기 |
| `AGENTCHAT_NAS_ROOT` | 없음 | NAS를 연결한 경로. 그 경로가 실제로 있으면 자료·카탈로그를 NAS에 두고 NAS를 백업 추가 위치로 잡습니다 | 실행기 |
| `NAS_DATA_DIR` | `<프로그램 폴더>/nas-data` (Compose: `/data`) | NAS 실행의 데이터 루트 | NAS |
| `TZ` | (Compose·Dockerfile: `Asia/Seoul`) | 컨테이너 시간대 | Docker |

Docker 이미지와 Compose 파일의 나머지 값(포트 매핑, 볼륨)은 [cluster.md](cluster.md)를 보세요.

### 5-7. 클러스터와 워커

| 이름 | 기본값 | 뜻 | 읽는 곳 |
|---|---|---|---|
| `CLUSTER_ROLE` | coordinator | `nas-coordinator`이면 NAS 코디네이터로 동작합니다(원격 워커로 모델 턴을 보내고, 원격 창에서 백업 화면을 엽니다) | 서버, NAS가 강제 |
| `CLUSTER_TOKEN` | 서버: 시작할 때마다 무작위 / NAS: 금고 값 | 워커가 코디네이터에 붙을 때 쓰는 토큰 | 서버, NAS, 워커 |
| `CLUSTER_ADVERTISE_URL` | `http://127.0.0.1:<포트>` 또는 요청한 주소 | 워커가 작업 저장소를 가져갈 때 쓰는 이 서버 주소 | 서버 |
| `CLUSTER_COORDINATOR` | 없음 | 워커가 붙을 코디네이터 주소(`--coordinator`가 이깁니다) | 워커 |
| `AGENTCHAT_WORKER_HOME` | `%USERPROFILE%\AppData\Local\agentchat-worker` | 워커 설정·금고·PID 폴더 | 워커 |
| `AGENTCHAT_WORKER_LOG` | 없음(콘솔) | 워커 로그 파일. 2MB를 넘으면 비우고 새로 씁니다 | 워커 |

### 5-8. 암호 금고

| 이름 | 기본값 | 뜻 | 읽는 곳 |
|---|---|---|---|
| `AGENTCHAT_MASTER_KEY_FILE` | `<작업 기록 상태 폴더의 상위>/agentchat-secrets/master.key` (NAS: 컨테이너 비밀 마운트가 있으면 그것) | 금고 마스터 키 파일 | 서버, 워커, NAS, 금고 CLI |
| `AGENTCHAT_VAULT_FILE` | `<작업 기록 상태 폴더>/secrets.enc.json` | 암호화된 금고 파일 | 서버 |
| `VAULT_NEW_PASSWORD` | 없음 | `vault-cli.js set-password`의 새 비밀번호 | 금고 CLI |
| `VAULT_SECRET_VALUE` | 없음 | `vault-cli.js set`의 값 | 금고 CLI |

### 5-9. GitHub 연동

| 이름 | 기본값 | 뜻 | 읽는 곳 |
|---|---|---|---|
| `AGENTCHAT_GH_LIST` | `AI-Agents` | 에이전트가 관리하는 저장소를 모을 GitHub 리스트 이름 | 서버 |
| `AGENTCHAT_GH_TOPIC` | `agent-managed` | 그 저장소에 붙일 GitHub 토픽 | 서버 |
| `AGENTCHAT_DISABLE_AUTO_PUSH` | 없음 | `1`이면 프로젝트 설정과 상관없이 자동 푸시를 하지 않습니다 | 서버 |

자동 푸시와 GitHub 리스트는 [projects.md](projects.md)를 보세요.

### 5-10. 운영체제가 주는 값

코드가 읽지만 사용자가 따로 정할 일은 없는 값입니다: `HOME`, `USERPROFILE`, `LOCALAPPDATA`, `APPDATA`, `ProgramFiles`, `PATH`(실행 파일 찾기), `USERNAME`(Windows에서 금고 파일 권한을 그 사용자만 읽게 제한).

### 5-11. 옆 패널의 터미널과 브라우저

[옆 패널](side-pane.md)의 터미널 탭과 브라우저 탭에 쓰는 값입니다. 모두 서버가 읽고, 서버를 다시 시작해야 반영됩니다.

| 이름 | 기본값 | 뜻 | 읽는 곳 | 겹칠 때 |
|---|---|---|---|---|
| `AGENT_CHAT_TERMINAL_PROVIDER` | 없음(자동) | 터미널을 띄우는 방법을 정합니다. `node-pty`, `codex`, `off`(끔), 또는 공급자를 내보내는 모듈 파일 경로(시험용 가짜 PTY, 예: `tests/terminal/fake-pty.js`). 없으면 node-pty가 설치되어 있으면 그것, 아니면 Codex CLI(`CODEX_BIN`), 둘 다 없으면 꺼짐 | 서버 | 없음 |
| `AGENT_CHAT_TERM_MAX` | 8 | 사용자 셸과 모델 명령을 합쳐 동시에 돌 수 있는 터미널 수 | 서버 | 없음 |
| `AGENT_CHAT_TERM_BUFFER` | 262144 | 터미널마다 기억하는 최근 출력(글자 수) | 서버 | 없음 |
| `AGENTCHAT_BROWSER` | 없음(켬) | `off`·`0`·`false`·`no`이면 브라우저 탭과 모델의 `browser` 도구를 끕니다 | 서버 | 이 값이 끄면 `AGENTCHAT_BROWSER_BIN`도 무시 |
| `AGENTCHAT_BROWSER_BIN` | 없음(자동으로 찾음) | 쓸 브라우저 실행 파일 경로(Chrome·Chromium 등). 정했는데 파일이 없으면 기능이 꺼집니다. 지정하지 않으면 Chrome을 먼저 찾고 지원하는 환경에서는 Chromium도 찾습니다 | 서버 | 없음 |
| `AGENTCHAT_BROWSER_MAX_TABS` | 6 | 브라우저 탭을 몇 개까지 열지 | 서버 | 없음 |
| `AGENTCHAT_BROWSER_FPS` | 25 | 화면 그림을 초당 최대 몇 장 보낼지(2~60) | 서버 | 없음 |
| `AGENTCHAT_BROWSER_QUALITY` | 60 | 화면 그림의 JPEG 품질(20~95) | 서버 | 없음 |
| `AGENTCHAT_BROWSER_IDLE_MS` | 180000 (3분) | 탭이 하나도 없을 때 브라우저를 끄기까지 | 서버 | 없음 |
| `AGENTCHAT_BROWSER_SLEEP_MS` | 1800000 (30분) | 탭이 있어도 아무도 보거나 쓰지 않을 때 브라우저를 끄고 탭을 재우기까지 | 서버 | 없음 |

- 다른 기기에서 터미널 입력·브라우저 조작을 허용하는 것은 환경변수가 아니라 ⚙ 「옆 패널」의 설정(`sidePane.remoteTerminal`, `sidePane.remoteBrowser`)입니다([settings.md](settings.md#1-6-옆-패널)).
- 지금 무엇을 쓰고 있는지는 `GET /api/meta`의 `terminal.provider`와 `browser.name`으로 봅니다.

## 6. 환경변수: 서버가 턴에 넣어 주는 내부용

서버가 모델 CLI와 그 안의 MCP 서버·훅을 띄울 때 넣는 값입니다. 사용자가 정할 값이 아닙니다. 서버 밖에서 CLI를 직접 쓸 때는 비어 있습니다.

| 이름 | 넣는 값 | 받는 쪽 | 뜻 |
|---|---|---|---|
| `AGENT_CHAT_PORT` | 서버 포트 | MCP(`agentchat-mcp.js`, `approval-mcp.js`), Antigravity 훅 | 창 서버에 되돌아올 주소. 없으면 MCP는 47862로 가정합니다 |
| `AGENT_CHAT_JOB` | 턴 ID | MCP와 훅 | 호출한 턴을 식별 |
| `AGENT_CHAT_PROMPT_SOURCE` | 서버가 작성한 JSON | CLI 기록 훅 | 직접 입력·화면 전달·AI 위임·AI 메시지·자동 실행 구분. 권한 부여에 사용하지 않음 |
| `AGENT_CHAT_CONV` | 대화 id | 훅 | 공유 기록에 대화를 적기 위해 |
| `AGENT_CHAT_PROJECT` | 대화의 프로젝트 id | 훅 | 같은 프로젝트의 기록만 넣기 위해 |
| `AGENTS_PROJECT_MAP` | `<상태 폴더>/project-map.json` | 훅 | 프로젝트 지도 파일. 없으면 훅은 `<기록 폴더>/state/project-map.json`을 봅니다 |
| `AGENT_CHAT_AGENT` | 그 턴의 모델 종류(`claude`·`codex`·`antigravity`) | git commit-msg 훅 | 모델이 직접 만든 커밋에 그 모델을 공동 작성자로 적기 위해([projects.md](projects.md) 7.6절) |
| `AGENT_CHAT_MODEL` | 그 턴의 모델(예: `claude-opus-5-5`) | git commit-msg 훅 | 공동 작성자 이름에 모델을 넣기 위해 |
| `AGENT_CHAT_COMMIT_AUTHOR` | ⚙ 커밋 표기의 작성자: `owner`(기본) 또는 `model` | git commit-msg 훅 | 모델이 직접 만든 커밋이 고른 순서를 지키게 하기 위해 |
| `AGENT_CHAT_COMMIT_OWNER` | ⚙ 커밋 주인(`이름 <이메일>`) 또는 빈 값 | git commit-msg 훅 | 저장소 설정 대신 이 사람을 주인으로 적기 위해 |
| `AGENT_CHAT_COMMIT_CREDIT` | 모델 표기를 껐으면 `0`, 아니면 빈 값 | git commit-msg 훅 | 모델 줄을 붙이지 않기 위해 |
| `AGENTS_HANDOFF_SKIP` | `1` | 훅 | 제목·요약·한도 확인 같은 보조 호출과 워커 실행에서는 기록하지 않게 합니다 |
| `AGENT_CHAT_SETTINGS` | `1` | MCP | 모델에게 `settings` 도구를 보여 줍니다(사용자가 보낸 턴만) |
| `AGENT_CHAT_TERMINAL` | `1` | MCP | 모델에게 `terminal` 도구를 보여 줍니다(`settings`와 같은 턴, 이 PC에 터미널을 띄울 방법이 있을 때만) |
| `AGENT_CHAT_BROWSER` | `1` | MCP | 모델에게 `browser` 도구를 보여 줍니다(`settings`와 같은 턴, 이 PC에 Chrome 또는 Chromium이 있을 때만) |
| `AGENT_CHAT_TURN_CONTEXT` | `1` | MCP | `turn_context` 도구를 보여 줍니다 |
| `WORK_CONTEXT_INDEX` | `1` | MCP | 작업 기록이 켜진 폴더에서 `context_index` 도구를 보여 줍니다 |
| `WORK_BRANCH_KEY` | 무작위 키 | MCP | `work_branch` 도구를 열고 서버 요청에 붙입니다 |
| `WORK_CAP` | 무작위 키 | MCP | 에이전트 작업공간 턴에서 `work_version` 도구를 엽니다 |
| `AGENT_CHAT_MAX_WAIT` | `150` (Antigravity 턴만) | MCP | 도구 호출을 일찍 끊는 CLI에서 오래 기다리는 도구가 제때 "아직 진행 중"으로 돌아오게 하는 초 단위 상한 |
| `AGENT_CHAT_LOOP_PID` | 자동 실행 루프의 프로세스 id | 서버 | 「서버 다시 시작」이 서버를 다시 띄워 줄 루프가 있는지 확인합니다. 루프 스크립트는 저장소에 없습니다 |
| `SHARED_TEST_DIR` | 시험 묶음이 정함 | 서버 | 가짜 CLI로 시험할 때만 씁니다 |

모델이 쓰는 내부 도구는 [agent-tools.md](agent-tools.md), MCP 서버 구성은 [mcp.md](mcp.md)를 보세요.

## 7. option-a.local.json

`<프로그램 폴더>/option-a.local.json`이 있으면 서버가 시작할 때 읽습니다. 파일 안 `env` 객체의 값을 환경변수 기본값으로 넣습니다. 실행 방식과 상관없이 모든 서버 실행(`npm start`, `start:pc`, `lab`, NAS)에서 읽습니다.

```json
{
  "env": {
    "WORK_VERSION_STATE_DIR": "D:/agentchat-local/handoff/state",
    "WORK_VERSION_AREA": "D:/agentchat-local/projects",
    "WORK_TRACK_ONLY": "1"
  }
}
```

- 이미 정해진 환경변수는 덮어쓰지 않습니다. 셸에서 준 값, 그리고 `start:pc`·`lab`·NAS가 미리 정한 값(3장)이 이깁니다.
- 빈 문자열과 `null`은 건너뜁니다. 값은 모두 문자열로 바뀝니다.
- 포트는 `PORT`로 넣을 수 있지만 숫자 인수를 주면 인수가 이깁니다.
- 백업 설정(`NAS_BACKUP_DIR` 등)도 이 파일로 넣을 수 있습니다. 서버는 이 파일을 먼저 읽고 나서 백업 값을 읽습니다.
- 파일 형식이 틀리면 조용히 무시됩니다.
- `.gitignore`에 들어 있어 커밋되지 않습니다. 경로가 들어가는 파일이므로 공유하지 마세요.

## 8. 설정 파일과 상태 파일

폴더 이름은 `npm start` 기준입니다. 다른 실행 방식의 위치는 3장 표를 보세요.

- `<기록 폴더>` = `AGENTS_HANDOFF_LOG`가 있는 폴더. 기본 `<프로그램 폴더>/handoff`.
- `<상태 폴더>` = `AGENTS_STATE_DIR`. 기본 `<기록 폴더>/state`.
- `<작업 기록 상태 폴더>` = `WORK_VERSION_STATE_DIR`. 기본 `<상태 폴더>`와 같습니다.

### 8-1. 프로그램 폴더

| 파일·폴더 | 무엇 | 누가 만드는지 |
|---|---|---|
| `option-a.local.json` | 환경변수 기본값(7장) | 사용자 |
| `projects.local.json` | 내 프로젝트 묶음 시드와 대화 지정(선택, git이 무시). 서버를 처음 띄우기 전에 두어야 읽힙니다. 형식은 `src/projects/local-seed.js` 머리 주석 | 사용자 |
| `access/password.txt` | 비밀번호 파일 방식의 접속 비밀번호(첫 줄). 1.3.0까지의 `접속용 비밀번호/비밀번호.txt`는 처음 시작할 때 이리로 옮깁니다([security.md](security.md#비밀번호-파일-방식)). 고쳐 저장하면 서버가 바로 다시 읽고 다른 기기를 로그아웃시킵니다 | 서버(비밀번호 파일 방식에서 처음 실행할 때 무작위로) |
| `access/README.txt` | 위 파일 설명(영어 다음 한국어) | 서버 |
| `handoff/` | 기록 폴더(8-2) | 서버, 훅 |
| `lab-data/` | `npm run lab`의 모든 데이터 | 실행기 |
| `nas-data/` | Docker 밖에서 NAS 실행을 돌렸을 때의 데이터 | NAS |
| `.agentchat-project.json` | 이 저장소를 등록 프로젝트로 연결하는 파일(프로젝트 id, 카탈로그 버전, GitHub 저장소). 자동 푸시가 만듭니다(`.gitignore` 대상) | 서버 |

### 8-2. 기록 폴더

| 파일·폴더 | 무엇 |
|---|---|
| `handoff.jsonl` | 공유 기록. 모든 모델의 질문과 답이 한 줄씩 쌓입니다. 30MB를 넘으면 새 파일로 넘어갑니다 |
| `turn-files.jsonl` | 턴마다 바뀐 파일 목록 |
| `uploads/<날짜>/` | 입력줄에서 첨부한 파일 |
| `digests/<날짜>.md` | 일일 다이제스트 |
| `helper/` | 제목·요약 같은 보조 호출의 작업 폴더(만들 수 없으면 OS 임시 폴더) |
| `skipped.log` | 훅이 기록하지 않고 건너뛴 턴 |
| `state/` | 상태 폴더(8-3). 훅도 세션마다 "어디까지 봤는지" 표시를 여기에 둡니다 |

### 8-3. 상태 폴더

| 파일·폴더 | 무엇 | 백업 |
|---|---|---|
| `webchat-sessions.json` | ⚙ 설정, 고정 지시문, 대화 이름·고정·숨김·역할·자동 검토, 예약, 팀, Codex 「항상 허용」, 요약 등 서버 쪽 설정 대부분 | 포함 |
| `webchat-logins.json` | 다른 기기의 로그인 세션 | 제외 |
| `login-auth.json` | 해시 방식의 비밀번호·복구 코드 해시 | 제외 |
| `usage.jsonl` | 사용량이 보고된 턴의 토큰·시간·모델 | 포함 |
| `usage-codex-children.jsonl` | Codex 하위 스레드별 누적 토큰·모델·시각과 스레드 ID 해시. 사용 기록 두 파일 모두 만료 기한 없음 | 포함 |
| `usage-limits.json` | 각 도구가 마지막으로 보고한 구독 한도 | 포함 |
| `snapshots.json` | 턴 전 스냅샷 목록(최근 2,000개) | 포함 |
| `steps/` | 턴의 작업 단계 기록 | 포함 |
| `project-map.json` | 훅이 읽는 프로젝트 지도 | 포함 |
| `claude-models.json` | Claude CLI가 실제로 쓰는 모델 이름과 업데이트 기록 | 포함 |
| `context-windows.json` | Claude·Codex 모델별로 잰 컨텍스트 창 크기(컨텍스트 사용률의 분모)와, `/context` 확인에서 모델 호출이 보인 시각 | 포함 |
| `worker-models-cache.json` | 원격 워커가 알려 준 모델 목록 | 포함 |
| `merge-log.jsonl` | 대화를 합치거나 뺀 기록(손으로 되돌리기용) | 포함 |
| `records-migration-report.md` | 지난 작업 기록 정정 결과 | 포함 |
| `turn-context.sqlite`, `projects.sqlite` | 작업 기록 기능이 꺼져 있을 때만 생기는 턴 문맥·프로젝트 저장소 | 제외(그때는 자동 백업도 꺼짐) |
| `isolated-imports/` | `WORK_ISOLATE_IMPORTS=1`일 때 대신 쓰는 빈 세션 폴더 | 제외 |
| `browser-profile-chrome/` | 옆 패널에서 실행한 Chrome의 전용 프로필입니다. 기존 `browser-profile/`은 보존하며 기존 Edge 로그인은 가져오지 않습니다 | 제외 |

"백업" 칸은 자동 백업이 대화 기록으로 담는지입니다. 코드 규칙: 상태 폴더 바로 아래의 `.json`·`.jsonl`·`.md`·`.txt` 파일과 `steps/`를 담고, 이름이 `webchat-logins.json`, `login-auth.json`, `secrets.enc.json`, `master.key`, `webchat-token.txt`, `password.txt`, `비밀번호.txt`(1.3.0까지의 이름)인 파일은 뺍니다. 기록 폴더에서는 `handoff.jsonl`, `uploads/`, `digests/`, `imported/`를 담습니다(`turn-files.jsonl`, `skipped.log`, `helper/`는 담지 않습니다). 작업 기록 DB는 따로 담깁니다. 자세한 내용은 [backup.md](backup.md)를 보세요.

### 8-4. 작업 기록 상태 폴더

| 파일·폴더 | 무엇 |
|---|---|
| `work-versions.sqlite` (와 `-wal`, `-shm`) | 작업 기록 DB. 턴별 변경, 파일 내용, 턴 문맥, 프로젝트 등록부 |
| `backup-settings.json` | 백업 화면 설정(위치, 보존 규칙, 암호화 여부, NAS 계정 이름). 암호는 들어가지 않습니다 |
| `secrets.enc.json` | 암호 금고. `cluster.token`, `backup.passphrase`, `nas.password`가 항목마다 암호화되어 있습니다 |
| `nas-catalog/` | 프로젝트 카탈로그(`NAS_CATALOG_DIR`을 정하지 않았을 때) |
| `projects/` | 작업공간·분기 폴더(`WORK_VERSION_AREA`를 정하지 않았을 때) |
| `../agentchat-secrets/master.key` | 금고 마스터 키. 상태 폴더 바깥에 둡니다. 이 파일을 잃으면 금고를 열 수 없습니다 |
| `../../native-connections.json` | 외부 표 연결 정의(있을 때만) |
| 기본 백업 위치 `backups/` | 상태 폴더가 `…/handoff/state`이면 `…/backups`. 안에 `agentchat-backup/store`, `points`, `full`이 생깁니다 |

### 8-5. 워커 폴더

`AGENTCHAT_WORKER_HOME` 아래에 `config.json`(코디네이터 주소, 이름, 동시 작업 수, 금고 경로. 토큰은 넣지 않음), `state/`(이 PC의 금고, 클러스터 토큰 사본), `worker.pid`가 생깁니다. 작업은 OS 임시 폴더의 `agentchat-worker-ephemeral`에서 돌고 끝나면 지웁니다.

### 8-6. 프로젝트 폴더 안

| 파일 | 무엇 |
|---|---|
| `work-context.json` | 프로젝트 정의. `project_id`, 모델별 지침 `agents`(모델 이름 → 글), `workflow`(글), 참고 자료 `materials`, `catalog_version`, `definition_revision`. 64KiB까지. 이 파일이 있는 폴더는 등록하지 않아도 작업 기록 대상입니다 |
| `.agentchat-project.json` | 등록 프로젝트 연결 정보(8-1과 같음) |
| `.git/refs/agent-chat/*` | 턴 전 스냅샷(폴더가 git 저장소일 때) |
| `.agents/handoff.jsonl` | 훅이 중앙 기록 폴더에 쓰지 못할 때 잠시 쓰는 곳. 나중에 중앙 기록에 합칩니다 |

### 8-7. 각 CLI 쪽에서 서버가 읽는 파일

서버가 읽기만 하고 고치지 않는 파일입니다.

| 파일 | 무엇에 쓰는지 |
|---|---|
| `~/.claude/projects/` | 창 밖에서 만든 Claude 세션을 대화 목록에 보여 줍니다 |
| `~/.claude.json` (`CLAUDE_CONFIG_DIR`) | Claude CLI가 남긴 구독 사용률 캐시(한도 표시) |
| `~/.codex/sessions/`, `~/.codex/session_index.jsonl` | Codex 세션 목록과 Codex 한도 |
| `CODEX_BIN`이 지정한 실행 파일 | 모델 목록과 지원 강도를 `model/list`로 조회합니다 |
| `~/.gemini/antigravity-cli/settings.json` | Antigravity 도구 미리 허용 규칙, 크레딧 설정 |
| `~/.gemini/config/config.json` | Antigravity 앱의 AI 크레딧 설정 |

`~`는 `%USERPROFILE%`입니다. `npm run lab`에서는 `~/.claude/projects`와 `~/.codex/sessions` 대신 `<상태 폴더>/isolated-imports` 아래를 봅니다.

## 9. CLI 쪽 훅 설정

`hooks/` 폴더의 훅은 각 CLI가 턴을 시작·끝낼 때 실행해 공유 기록(`handoff.jsonl`)을 쓰고, 다른 모델의 최근 기록을 넣어 줍니다. 창에서 보낸 턴뿐 아니라 CLI를 직접 쓸 때도 같은 기록을 남기게 하는 장치입니다. 원리는 [how-it-works.md](how-it-works.md)를 보세요.

| 훅 파일 | 실행 형식 | 대상 |
|---|---|---|
| `hooks/handoff.js` | `node handoff.js --agent <claude\|codex> --event <start\|prompt\|stop>` | Claude Code, Codex |
| `hooks/handoff-agy.js` | `node handoff-agy.js <session-start\|pre-invocation\|stop>` | Antigravity |
| `hooks/handoff-project.js` | 위 두 훅이 불러 씁니다 | 함께 복사해야 합니다 |

- **이 저장소에는 훅을 각 CLI에 등록해 주는 설치 스크립트가 없습니다.** 서버도 훅 설정 파일을 만들거나 고치지 않습니다. 각 CLI의 훅 설정에 위 명령을 직접 넣어야 합니다.
- Antigravity 훅의 설정 위치는 코드 주석에 `~/.gemini/config/hooks.json`으로 적혀 있습니다. Claude Code와 Codex의 훅 설정 파일 위치와 형식은 코드에서 확인하지 못했습니다. 작성자 환경의 등록 예는 [getting-started.md](getting-started.md#훅-등록하기-공유-기록)에 있고, 그 밖에는 각 CLI의 문서를 따르세요.
- 훅이 기록을 쓰는 폴더는 `AGENTS_HANDOFF_DIR`, 없으면 훅 파일 옆의 `../handoff`(즉 `<프로그램 폴더>/handoff`)입니다. `start:pc`처럼 기록 폴더를 옮긴 실행에서 CLI를 창 밖에서 직접 쓰면, 훅은 환경변수를 물려받지 못해 `<프로그램 폴더>/handoff`에 씁니다.
- 서버가 창 안에서 띄우는 CLI에는 MCP 서버(`agentchat-mcp.js`, `approval-mcp.js`)를 명령 인수로 붙입니다. 이것은 CLI 설정 파일을 고치지 않습니다([mcp.md](mcp.md)).

## 10. 커밋하면 안 되는 파일

`.gitignore`가 막는 것은 다음과 같습니다. 이 파일들은 비밀번호, 토큰, 키, 사용자 PC의 경로를 담습니다.

- 비밀값: `/access/`, `password.txt`, `접속용 비밀번호/`, `비밀번호.txt`, `webchat-logins.json`, `webchat-token.txt`, `login-auth.json`, `worker-models-cache.json`, `cluster-token.txt`, `native-connections.json`, `credentials.json`, `auth.json`, `secrets.enc.json`, `agentchat-secrets/`, `backup-settings.json`, `option-a.local.json`, `master.key`, `*.agbackup`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `*.crt`
- 실행 중 생기는 기록과 데이터: `handoff/`, `lab-data/`, `nas-data/`, `nas-deploy/data/`, `nas-deploy/.env`, `*.sqlite`, `*.sqlite-wal`, `*.sqlite-shm`, `*.db`, `*.log`, `*.bak*`, `backups/`, `deploy/data/`, `deploy/backups/`
- 개인 운영 메모와 환경별 실행 파일: `README.local.md`, `acc-studio-open-proxy.cmd`(작성자의 외부망 열기 파일, 1.3.0까지의 이름 `통합대화창 열기(외부망).cmd`도), `*.local.*`(`projects.local.json` 포함), `*.private.*`, `*-local.json`
- 자동 푸시가 쓰는 프로젝트 연결 파일: `.agentchat-project.json`
- 의존성과 OS 파일: `node_modules/`, `.DS_Store`, `Thumbs.db`

`.agentchat-project.json`은 이 저장소의 `.gitignore`에 있어 커밋되지 않습니다. 자동 푸시는 등록한 프로젝트 폴더마다 이 파일을 쓰고, 그 저장소가 무시하지 않으면 함께 커밋합니다. GitHub 저장소 이름(`owner/repo`)이 들어가니 공개 저장소라면 그 저장소의 `.gitignore`에 넣으세요. 푸시 전에는 `npm run check`로 비밀값·개인정보 검사를 돌릴 수 있습니다.

## 관련 문서

- [settings.md](settings.md) — 화면에서 바꾸는 설정 전체
- [getting-started.md](getting-started.md) — 설치와 첫 실행
- [how-it-works.md](how-it-works.md) — 공유 기록과 훅의 동작 원리
- [security.md](security.md) — 로그인 방식, 외부 접속, 암호 금고
- [backup.md](backup.md) — 자동 백업과 복원
- [cluster.md](cluster.md) — 다기기 클러스터와 NAS Docker
- [mcp.md](mcp.md) — MCP 서버 구성
- [agent-tools.md](agent-tools.md) — 모델이 쓰는 내부 도구
- [operations.md](operations.md) — 운영과 문제 해결

## 근거 코드

- `package.json` — npm 스크립트, `engines`
- `src/server/launch-guard.js` — Node 버전 확인, 지우는 API 과금 환경변수(`BILLING_ENV`), `AGENTCHAT_ALLOW_API_KEYS`
- `src/projects/local-seed.js` — `projects.local.json`, `AGENTCHAT_PROJECTS_SEED`
- `scripts/run-all-tests.js`, `scripts/docs/check.js`, `scripts/docs/embed.js` — `npm run test:all`, 문서 도구
- `bin/server.js`, `bin/option-a.js`, `bin/lab.js`, `bin/worker.js`, `bin/backup.js`, `bin/gateway.js`, `bin/ops-health.js` — 실행 명령과 실행 방식별 값
- `deploy/start-nas.js`, `deploy/vault-cli.js`, `deploy/docker-compose.yml`, `deploy/Dockerfile` — NAS 실행, 금고 CLI, 컨테이너 값
- `src/server/live-view.js` — 서버 환경변수와 상태 파일 경로
- `src/server/server-listeners.js` — `PORT`, `LIVE_VIEW_HOST`, `LIVE_VIEW_PROXY`, `AGENTCHAT_TUNNEL_PORT`
- `src/server/cli-runtime.js` — 모델 CLI에 넘기는 환경변수 (`cleanChildEnv`)
- `src/server/cli-runtime.js`, `src/server/cli-command.js`, `src/server/claude-inbox.js`, `src/server/chat-page.js` — `AGENT_CHAT_CLI_RUNNER`, `CLAUDE_SESSIONS_DIR`, `WORK_ISOLATE_IMPORTS`
- `src/backup/backup-automatic.js`, `src/backup/backup-state.js`, `src/backup/backup-incremental.js` — 백업 환경변수, 백업 CLI, 기본 백업 위치
- `src/auth/secret-vault.js`, `src/auth/login-auth.js` — 금고·백업 설정·로그인 파일 위치
- `src/versions/work-versions.js`, `src/versions/work-diff.js`, `src/versions/file-journal.js` — 작업 기록 환경변수, `work-context.json` 형식
- `src/studio/ops/studio-bins.js`, `src/studio/db/studio-tables.js`, `src/studio/core/studio-rewind.js`, `src/studio/vcs/studio-catalog.js`, `src/studio/ops/studio-gateway.js`, `src/studio/ops/studio-ops-health.js` — 실행 파일 경로, 외부 표 연결, 세션 폴더, GitHub 연동, 보조 명령
- `src/cluster/cluster-coordinator.js`, `src/cluster/worker-agent.js` — 클러스터 환경변수
- `hooks/handoff.js`, `hooks/handoff-agy.js`, `hooks/handoff-project.js`, `hooks/agentchat-mcp.js`, `hooks/approval-mcp.js`, `hooks/claude-mcp.js` — 훅·MCP가 읽는 환경변수
- `scripts/privacy-check.js` — 개인정보 검사 인수
- `.gitignore` — 커밋 제외 목록
