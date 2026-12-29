# 동작 원리

[English](../en/how-it-works.md) | **한국어**

> 2026-12-29 기준 · 1.10.0

ACC Studio는 Node 서버 하나(`src/server/live-view.js`)가 이 PC에 설치된 Claude Code·Codex·Antigravity CLI를 프로세스로 띄워 돌리고, 그 출력을 브라우저에 실시간으로 넘기는 프로그램입니다. 모델 API를 직접 부르지 않으므로 각 CLI에 로그인해 둔 구독을 그대로 씁니다. 이 문서는 요청 하나가 들어와서 답과 기록으로 남기까지 무엇이 어떤 순서로 일어나는지, 그리고 그 결과가 어느 파일에 남는지를 설명합니다.

## 목차

- [한눈에 보는 구조](#한눈에-보는-구조)
- [한 턴의 일생](#한-턴의-일생)
  - [1. 보내기와 대기열](#1-보내기와-대기열)
  - [2. 프롬프트 조립](#2-프롬프트-조립)
  - [3. CLI 실행](#3-cli-실행)
  - [4. 실시간 전달](#4-실시간-전달)
  - [5. 끝난 뒤 따라오는 일](#5-끝난-뒤-따라오는-일)
- [대화와 세션](#대화와-세션)
- [공유 기록과 훅](#공유-기록과-훅)
- [도구와 승인이 붙는 방식](#도구와-승인이-붙는-방식)
- [모델끼리 메시지가 오가는 길](#모델끼리-메시지가-오가는-길)
- [작업 기록이 만들어지는 원리](#작업-기록이-만들어지는-원리)
- [자료가 저장되는 곳](#자료가-저장되는-곳)
- [주소 목록](#주소-목록)
- [실행 방식별 구조 차이](#실행-방식별-구조-차이)
- [심화 설계 문서](#심화-설계-문서)
- [관련 문서](#관련-문서)
- [근거 코드](#근거-코드)

## 한눈에 보는 구조

```mermaid
flowchart LR
    B["브라우저<br/>대화창 · /versions · /backup · /cluster"]
    S["서버 (Node 프로세스 하나)<br/>src/server/live-view.js"]
    C1["claude -p"]
    C2["codex app-server<br/>또는 codex exec"]
    C3["agy acp<br/>또는 agy 인쇄 모드"]
    M["MCP 서버 (턴마다 새로)<br/>agentchat-mcp.js · approval-mcp.js"]
    H["CLI 훅<br/>handoff.js · handoff-agy.js"]
    L["공유 기록<br/>handoff.jsonl"]
    ST["상태 폴더<br/>webchat-sessions.json 등"]
    DB["작업 기록 DB<br/>work-versions.sqlite"]

    B -- "HTTP 요청 · SSE /api/events" --> S
    S -- "프로세스 실행 · stdin" --> C1
    S --> C2
    S --> C3
    C1 -- "stdout 이벤트" --> S
    C2 --> S
    C3 --> S
    C1 -. "도구 호출" .-> M
    C2 -.-> M
    C3 -.-> M
    M -- "/api/agent/* · /api/approval/ask" --> S
    C1 -. "턴 시작·끝" .-> H
    C2 -.-> H
    C3 -.-> H
    H -- "턴마다 한 줄씩 추가" --> L
    S -- "2초마다 읽기" --> L
    S --> ST
    S --> DB
```

구성 요소는 다음과 같습니다.

- **브라우저**: 대화창(`/`)과 보조 화면들입니다. 서버에 HTTP로 요청을 보내고, 진행 상황은 SSE(`/api/events`) 한 줄기로 받습니다. 대화 본문은 2초마다 `/api/entries`를 다시 읽어 갱신하고, 대화 목록은 15초마다 `/api/sessions`로 갱신합니다.
- **서버**는 `bin/server.js`가 Node.js 버전(24 이상)을 확인하고 `src/server/live-view.js`를 불러오면서 시작합니다. 한 프로세스가 HTTP 요청, 작업 대기열, 프롬프트 조립, CLI 실행, 승인 카드, 작업 기록, 백업 예약과 클러스터 조정을 맡습니다.
- `src/server/server-timers.js`가 서비스별 타이머를 등록합니다. 최초 실행과 반복 간격은 [서버 시작 후 작업 일정](operations.md#서버-시작-후-작업-일정)에서 확인할 수 있습니다.
- `host-image.js`가 기동 시 실행 파일을 별도 폴더에 둡니다. 나중에 불러오는 모듈, 검색과 SQL을 처리하는 자식 프로세스, MCP 도구는 같은 사본을 씁니다. 설정과 대화 기록은 원래 위치에 남습니다.
- [무중단 적용](operations.md#무중단-적용) 시 `live-view.js`가 같은 프로세스 안에서 `server-generation.js`로 새 HTTP 경로와 턴 처리 함수를 준비합니다. 기존 코드가 계속 일하는 동안 두 세대는 하나의 포트와 저장소, 대기열, 승인, 예약 타이머와 실시간 연결을 공유합니다. `generation-probe.js`가 잘못된 출처의 요청 거부, HTML과 스크립트 응답을 검사합니다. `live-reload.js`는 검사를 통과한 코드를 한 번에 전환하고 전환 직후 다시 검사합니다.
- `generation-router.js`는 새 요청이 도착하거나 대기 중인 턴이 실행을 시작할 때 최신 세대를 선택합니다. 실행 중인 턴의 도구 호출과 원격 워커 이벤트, 종료 처리는 원래 세대가 맡습니다.
- 소스 실행에서 「화면만 적용」은 서버 처리 함수를 그대로 둡니다. `window-generations.js`가 화면 빌드별로 HTML과 자산을 최대 8묶음 보관합니다. 늦게 불러오는 스크립트도 원래 빌드를 요청합니다. 만료된 빌드는 HTTP 410을 반환하므로 창을 새로고침하세요. 앱이 관리하는 독립 실행 서버는 [데스크톱 설정 → 업데이트](desktop.md#웹판과-windows-앱-업데이트)에서 갱신하세요.
- `src/server/usage-log.js`가 사용량 기록을 저장합니다. `src/server/usage.js`는 최신 기록과 모델 별칭을 조회해 토큰 형식을 통일하고 금액 추정치와 사용량 보고서를 만듭니다. 한도 정보는 콜백으로 요청합니다.
- `src/server/snapshot-git.js`는 자동 스냅샷 설정을 읽고 Git을 실행합니다. `src/server/snapshots.js`가 스냅샷을 저장하고 복원합니다. 복원 전에 실행 중인 작업을 확인하고 복원이 끝날 때까지 재시작을 막습니다. `server-timers.js`는 시작 20초 뒤에 오래된 참조 정리를 실행하도록 예약합니다. `src/server/history-routes.js`가 요청마다 최신 목록을 읽고 `src/server/project-routes.js`가 수동 스냅샷과 복원 요청을 받습니다. 복원 요청에 `dry`를 설정하면 변경 내용을 미리 볼 수 있습니다.
- `src/server/claude-cli.js`는 로컬 Claude 턴의 시작 정보와 `claude -p /cost`의 결과에서 별칭별 모델 이름과 버전을 읽습니다. CLI 실행 파일의 크기나 수정 시각이 바뀌면 캐시를 비우고 모델 이름을 다시 확인합니다. 이 모듈은 `claude update`도 실행합니다. `server-timers.js`는 확인 주기를 정합니다. `window-status.js`는 `/api/meta`로 모델 목록과 업데이트 상태를 제공합니다. 업데이트 중에는 `job-queue.js`가 새 Claude 턴을 대기열에 둡니다.
- `src/server/subscription-limits.js`는 세 도구의 한도와 각 기간의 기록 시각을 `usage-limits.json`에 저장합니다. 사용량 패널에는 초기화 시각에 도달한 값을 만료로 표시합니다. `list_conversations`와 `command_workers`는 대상 모델에 적용되는 5시간·주간 한도와 사용자가 남겨 두기로 한 비율을 함께 확인합니다.
- `src/server/codex-limits.js`는 로컬 서버와 작업자가 보낸 Codex 한도 이벤트를 같은 방식으로 처리합니다. 예를 들어 5시간 사용률만 들어오면 주간 사용률과 그 기록 시각, 요금제, 크레딧 잔액은 그대로 둡니다. 세션 파일에서 읽은 값은 현재 값보다 최신일 때만 반영합니다. 저장과 화면 알림은 `subscription-limits.js`의 `noteLimits`가 맡습니다.
- `src/server/agy-cli.js`는 `agy models`를 백그라운드에서 실행하고 그동안 캐시된 목록을 반환합니다. 목록은 한 시간 동안 재사용하며 조회에 실패하면 5분 뒤부터 다시 요청할 수 있습니다. ACP 세션을 열거나 이어갈 때 받은 목록이 비어 있지 않으면 같은 캐시를 갱신합니다. 이 모듈은 `agy -p /usage`가 보고한 남은 비율도 사용률로 바꿉니다. `server-timers.js`는 시작 시 조회를 예약합니다.
- `src/server/claude-limits.js`는 Claude 턴의 한도 이벤트를 `/usage`가 쓰는 창 이름에 맞추고 이전 기록에서 중복된 창을 정리합니다. `.claude.json`의 CLI 캐시를 읽고 갱신할 때가 되면 `claude -p /usage`를 실행합니다. `server-timers.js`는 백그라운드 확인을 예약하고 `history-routes.js`가 `/api/usage` 요청을 처리합니다. 턴 이벤트를 받으면 해당 창만 갱신하고 전체 한도 값을 받으면 Claude의 모든 창을 교체합니다.
- `src/server/open-session.js`는 Claude 앱의 세션 목록과 Codex의 로컬 기록을 확인하고, 데스크톱 앱이나 터미널에서 세션을 엽니다. `conversation-routes.js`는 `/api/open` 요청이 이 PC에서 왔는지와 세션 ID 형식을 확인합니다.
- `work_branch`는 이 PC에서 실행 중인 턴과 분기 열쇠를 확인합니다. `src/server/work-branch.js`가 사본·비교·병합·닫기를 처리하고 병합에 필요한 승인을 요청합니다. 모델 실행은 포함되지 않습니다.
- `src/server/model-catalog.js`는 로컬에서 실행할 Codex CLI의 모델 목록을 조회하고 Codex·Antigravity 작업자 목록을 `worker-models-cache.json`에 보관합니다. 로컬 Antigravity 목록은 `agy-cli.js`의 `agyModels`에서 받습니다.
- `src/server/model-choices.js`는 창과 `settings` 도구에 같은 모델 목록과 강도 선택지를 제공합니다. `persistent`는 선택한 Codex 모델이 지원하는 경우에만 쓸 수 있습니다. `window-settings.js`는 기본값을 저장하고 턴에 적용할 때 모델별 지원 여부를 확인합니다. `job-routes.js`는 요청에 직접 지정한 값도 검사합니다.
- `src/server/conversation-batches.js`는 어떤 요청을 함께 보냈는지 추적합니다. 예전에 따로 저장된 대화에서는 같은 폴더에서 2분 이내에 서로 다른 모델이 같은 첫 요청을 받은 경우를 찾습니다. `job-routes.js`는 같은 묶음으로 보낸 요청이 이어 갈 대화를 첫 요청에서 정합니다.
- `src/server/context-monitor.js`는 대화별로 각 모델의 컨텍스트 사용량을 갱신합니다. `/api/context-usage`에는 실행 중인 턴의 값을 우선 보냅니다. 실시간 값이 없으면 해당 세션의 턴 기록을 조회하고, 기록을 읽을 수 없거나 값이 없으면 메모리에 남은 마지막 값을 씁니다. `context-usage.js`가 모델별 창 크기를 저장하고 사용률을 계산합니다.
- `src/server/context-continuation.js`는 마지막 모델 호출의 컨텍스트 크기를 설정값과 비교해 새 세션에 넘길 맥락 묶음을 준비합니다. 다른 모델이 긴 대화에 합류하면 앞부분을 목차로 정리합니다. `turn-runner.js`가 턴을 시작하고 알림을 보냅니다.
- `src/server/conversation-helpers.js`는 첫 요청과 답변으로 제목 없는 대화의 제목을 짓거나, 요약 요청을 받으면 대화 기록을 Claude Haiku로 요약합니다. 서버가 턴이 끝난 뒤 제목 생성을 요청하고 `src/server/history-routes.js`가 `/api/summarize` 경로를 처리합니다. `schedules.js`의 일일 다이제스트도 같은 Haiku 호출을 사용하며, 이 호출은 사용량을 기록하고 한도 갱신을 처리합니다.
- `src/server/turn-files.js`는 도구가 보고한 경로를 모으고, 도구 호출 ID로 수정 요청과 실행 결과를 짝짓습니다. 확인된 수정은 작업 기록에 전달하고, 턴에서 다룬 파일 목록에는 경로마다 한 항목만 넣습니다. 턴이 끝날 때 기록할 파일이 있으면 `turn-files.jsonl`에 목록을 추가합니다. 서버가 기록 파일 경로, 제외할 경로, 작업 기록과 파일 저널 연결을 제공합니다.
- 서버가 시작할 때 `NAS_BACKUP_DIR`로 받은 절대 경로는 `src/server/work-stores.js`에서 파일 저널과 개별 파일 자동 기록의 제외 목록에 넣습니다. 이 폴더나 그 하위 폴더를 작업 폴더로 열면 자동으로 기준 사본을 만들지 않습니다. 등록 프로젝트의 전체 스냅샷 규칙은 그대로입니다.
- **공유 대화 기록**은 `src/server/shared-log.js`가 읽습니다. 마지막으로 읽은 위치부터 완성된 줄을 모으고, 새로 발견한 보관 파일의 기록과 합쳐 시각순으로 정렬합니다. 세션에 삭제 시각이 있으면 그 시각까지의 기록을 제외합니다. `server-timers.js`가 파일 분할 검사를 예약합니다. 대화를 삭제하면 `conversation-purge.js`가 기록 정리를 요청합니다.
- **대화 탐색과 목록**: `src/server/conversations.js`는 알려진 Claude·Codex·Antigravity 세션을 탐색하고 공유 기록 및 아직 첫 턴이 기록되지 않은 분기와 합친 뒤, 연결된 세션을 대화로 묶습니다. 대화 파일 앞부분의 캐시, 제목 선택, 정렬, 하위 세션 목록도 맡습니다. 설정 저장, 실행 중인 작업과 하위 세션 탐색기는 서버에 남고, 조회 함수와 콜백으로 최신 세션·기록·작업·사용량·대화 연결을 모듈에 전달합니다.
- **예약 실행과 다이제스트**: `src/server/schedules.js`는 한국 시간 기준 이전·다음 예정 시각과 놓친 실행의 허용 시간을 계산하고, 예약 작업의 등록·완료 기록, 지난 24시간 공유 기록의 다이제스트 생성과 목록을 맡습니다. 세션 설정·공유 기록·재시작 여부는 조회 함수로 읽고, 작업 번호 발급·대기열 등록·저장·알림·모델 호출·재시작 보호는 서버 콜백으로 연결합니다. `collaboration-routes.js`가 예약과 다이제스트 요청을 처리하고 `server-timers.js`가 주기 실행 타이머를 시작합니다.
- **작업 과정 기록**: `src/server/turn-steps.js`는 실시간 단계 목록을 조립하고, 텍스트의 용도가 정해질 때까지 모아 두며, 도구 표시 문구·종료 상태와 하위 에이전트 단계를 처리합니다. 기존 `turn-step-store.js`의 기록 캐시를 통해 종료된 턴을 저장하고 서버가 조회할 기록을 읽습니다. 최신 컨텍스트·버전 저장소는 조회 함수로 받고, 알림·도구 결과·모델 이름·대화 루트는 콜백으로 연결합니다. `src/server/history-routes.js`가 작업 기록을 조회합니다. 한 턴이 여러 프로젝트를 수정했다면 파일 이름 앞에 프로젝트 이름을 붙여 구분합니다. 요약의 단계 수는 하위 에이전트의 중첩 단계를 제외합니다.
- **팀 작업 진행**: `src/server/teams.js`는 팀 실행별 상태, 팀원 작업과 프롬프트, 동시·순차 실행, 결과 종합, 완료와 중단을 맡습니다. 세션의 역할·작업·대기열의 최신 상태는 조회 함수로 읽고, 작업 번호 발급·대화 조회·팀원 모델 선택·대기열 등록·알림·실행 종료는 콜백으로 연결합니다. 대기 콜백은 순차 실행의 단계 사이에도 재시작 보호를 유지합니다. `collaboration-routes.js`가 입력을 검사하고 팀 구성을 저장하며 실행 번호를 발급합니다.
- **토론 진행**: `src/server/debates.js`는 토론별 상태, 프롬프트와 발언 순서, 세션 이어가기, 발언 사이 대기, 완료와 중단을 맡습니다. 세션·작업·대기열의 최신 상태는 조회 함수로 읽고, 작업 번호 발급·대화 조회·대기열 등록·알림·실행 종료는 콜백으로 연결합니다. 대기 콜백은 발언 사이에도 재시작 보호를 유지합니다. `collaboration-routes.js`가 입력을 검사하고 토론 번호를 발급합니다.
- 서버는 `src/server/cli-runtime.js`에서 **세 모델의 CLI**를 찾아 자식 프로세스로 실행합니다. `CLAUDE_BIN`·`CODEX_BIN`·`AGY_BIN`으로 실행 파일을 지정할 수 있습니다. 지정하지 않으면 사용자 홈의 기본 설치 위치와 PATH에서 찾습니다. 기본적으로 각 CLI에 로그인한 구독 계정을 사용합니다. 서버를 시작할 때 `src/server/launch-guard.js`가 API 과금 환경변수(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY` 등)를 지웁니다. `AGENTCHAT_ALLOW_API_KEYS=1`을 설정하면 그대로 둡니다. 목록은 [operations.md](operations.md#과금-주의)에 있습니다.
- **MCP 서버**: 턴마다 CLI에 붙여 주는 작은 Node 프로그램입니다. 모델이 창의 도구를 부르면 이 프로그램이 서버의 `/api/agent/*`로 요청을 보냅니다.
- **훅**: 각 CLI 설정에 등록해 두는 스크립트입니다. 창에서 돌린 턴이든 회사 앱이나 터미널에서 돌린 턴이든, 턴이 끝날 때마다 요청과 답을 공유 기록(`handoff.jsonl`)에 적습니다.
- **저장소**: 공유 기록 파일, 상태 폴더의 JSON 파일들, 작업 기록 DB(SQLite)입니다. 자세한 목록은 [자료가 저장되는 곳](#자료가-저장되는-곳)에 있습니다.

## 한 턴의 일생

"턴"은 요청 하나를 모델 하나에 보내 답을 받기까지입니다. 서버 안에서는 `job`이라는 객체 하나가 턴 하나입니다.

```mermaid
sequenceDiagram
    autonumber
    participant B as 브라우저
    participant S as 서버
    participant C as CLI 프로세스
    participant M as MCP 서버
    participant H as 훅
    participant F as 파일·DB

    B->>S: POST /api/send (모델·폴더·권한·대화)
    S->>S: 대화 연결, 대기열·동시 실행 수 확인
    alt 막힘 (같은 대화가 실행 중이거나 한도)
        S-->>B: SSE job.queued
    end
    S->>S: 프롬프트 조립 (안내문·고정 지시·역할·넘겨받은 맥락)
    S->>F: 작업 기록 시작 (추적 폴더일 때)
    S-->>B: SSE job.start
    S->>C: 프로세스 실행, 프롬프트 전달
    C->>H: 세션 시작·요청 제출 훅
    H-->>C: 다른 에이전트의 최근 기록 주입
    loop 실행 중
        C-->>S: stdout 이벤트 한 줄씩
        S-->>B: SSE job.text · job.tool · job.step · job.note
        C->>M: 도구 호출
        M->>S: /api/agent/* 또는 /api/approval/ask
        opt 승인이 필요할 때
            S-->>B: SSE approval.ask (승인 카드)
            B->>S: POST /api/approval/decide
            S-->>M: 허용 또는 거부
        end
    end
    C->>H: Stop 훅
    H->>F: handoff.jsonl에 요청·답 추가
    C-->>S: 끝 이벤트, 프로세스 종료
    S->>F: 작업 기록 마무리, 작업 과정, 사용량 저장
    S-->>B: SSE job.done
    S->>S: 대기 중인 다음 턴 시작, 자동 검토 예약
    B->>S: 2초마다 GET /api/entries
    S-->>B: 기록 파일에 새로 붙은 요청과 답
```

### 1. 보내기와 대기열

파일을 고르면 화면이 `POST /api/upload/start`로 이름, 형식, 크기를 보냅니다. 서버가 돌려준 전송 ID와 바이트 위치를 붙여 `POST /api/upload/chunk`로 최대 1 MiB씩 순서대로 올립니다. 마지막 조각까지 길이가 맞아야 서버가 임시 파일을 첨부 폴더로 옮기고 경로를 돌려줍니다. 취소는 `POST /api/upload/cancel`로 처리합니다. 첨부 목록이 길면 `POST /api/upload/list`로 경로를 나누어 보내고 최종 요청에 목록 ID와 전체 개수를 담습니다. 서버는 수량과 순서를 확인하고 목록을 한 번만 사용합니다.

1. 입력줄에서 보내면 화면이 `POST /api/send`를 부릅니다. 본문에는 모델(`agent`), 내용, 작업 폴더(`cwd`), 권한(`safe`·`auto`·`readonly`·`plan`), 모델과 강도, 첨부, 이어 갈 대화(`sessionId`), 여러 모델 묶음 표시(`group`)가 들어갑니다.
2. 서버는 폴더가 실제로 있는지 확인합니다. 대화가 쓰던 폴더가 없어졌으면 그 대화가 마지막으로 쓴 폴더 중 아직 있는 곳으로 옮겨 실행하고 그렇다고 알립니다.
3. `job-routes.js`는 첨부 경로의 실제 위치를 확인합니다. 업로드 폴더 안에 있는 모든 일반 파일을 요청 순서대로 골라 요청 끝에 `[첨부 파일]` 목록과 여는 방법을 덧붙입니다. Codex에서 `persistent`를 고르면 모델 목록을 갱신한 뒤 선택한 모델이나 기본 모델의 지원 여부를 확인합니다. 지원하지 않으면 대기열에 넣기 전에 오류를 돌려줍니다.
4. 어느 대화에 붙을지 정합니다. 규칙은 [대화와 세션](#대화와-세션)에 있습니다.
5. `src/server/job-queue.js`의 `enqueue`가 `blockedBy`로 다음 조건을 차례로 확인합니다. 처음 맞는 조건이 대기 이유가 됩니다.
   - `update` — Claude CLI 업데이트가 끝날 때까지 Claude 턴만 기다립니다.
   - `limit` — 같은 대화에서 진행 중인 턴을 제외해도 모델별 동시 실행 한도에 도달합니다. 예를 들어 두 대화가 실행 중일 때 한도를 1개로 낮추면 어느 쪽에도 중단을 제안하지 않습니다. `parallel`은 1, 2, 3(기본값), 4 또는 문자열 `"unlimited"`입니다. 무제한이면 이 검사만 건너뜁니다. 서비스 제공자의 사용량 제한은 그대로입니다.
   - `lane` — 같은 모델이 같은 대화나 세션에서 작업 중이면 기다립니다. 대표 세션을 정하기 전에는 같은 전송 묶음을 기준으로 판단합니다.
6. 대기 이유가 없으면 바로 시작합니다. 대기열에 들어가면 `queuedView`가 순서(`position`)와 이유(`reason`)를 담은 `job.queued` 이벤트 데이터를 만듭니다. `pump`가 대기열을 다시 확인할 때 순서나 이유가 바뀌면 이벤트를 다시 보냅니다. 화면이 재접속해도 최신 값을 보냅니다.
7. 턴이 끝나거나 동시 실행 설정이 바뀌거나 Claude CLI 업데이트가 끝나면 `pump`가 실행 가능한 턴부터 시작합니다. 앞선 요청이 같은 대화의 작업을 기다리는 동안 다른 대화의 요청은 먼저 시작할 수 있습니다.
8. 화면은 `lane`일 때만 「바로 실행」을 보여 줍니다. `/api/preempt`를 호출하면 `preemptJob`이 같은 대화나 세션에서 같은 모델이 실행 중인 턴만 중단하고 선택한 요청을 대기열 맨 앞으로 옮깁니다. `limit`이면 「동시 실행 설정」으로 이동할 수 있고 `update`이면 업데이트가 끝나기를 기다립니다.

### 2. 프롬프트 조립

턴이 시작되면(`src/server/turn-runner.js`, `startJob`) 서버는 사용자가 쓴 글 앞에 여러 덩어리를 붙여 CLI에 넘길 프롬프트를 만듭니다. `src/server/prompts.js`가 창 안내, 고정 지시문, 역할, 대화 맥락을 조립합니다(`composePrompt`, `composeBody`). 서버는 세션 상태와 대화 기록을 조회하는 함수를 이 모듈에 넘깁니다. 프롬프트를 만들 때마다 최신 설정과 기록을 읽습니다. 붙이는 순서는 다음과 같고, 위에 적은 것이 프롬프트의 앞쪽입니다.

| 순서 | 덩어리 | 언제 붙는가 |
|---|---|---|
| 1 | 압축 손실 복구 인덱스 | 추적 폴더에서, 앞 턴에 CLI가 컨텍스트를 압축한 기록이 있을 때 한 번 |
| 2 | 이전 작업 인계(`versions.handoff`) | 추적 폴더일 때 |
| 3 | `[프로젝트 작업 지침]` | 추적 폴더의 `work-context.json`에 모델별 지침이나 워크플로가 있을 때 |
| 4 | 참고 자료 목록 | 추적 폴더의 구성에 자료가 있을 때 |
| 5 | `[이 창의 안내와 고정 지시문]` | 아래 항목 중 하나라도 있을 때 |
| 6 | 넘겨받은 맥락 | 다른 모델로 바꿔 보낼 때, 이어받은 맥락 묶음, 포크, 그 사이 오간 내용 |
| 7 | 사용자의 요청 | 항상 |

5번 머리말 안에는 다음이 들어갑니다.

- 창 도구 안내(`TOOLS_HEAD`): 새 세션, 다른 모델로 넘어온 세션, 안내문 내용이 바뀐 경우, 같은 세션에서 20턴마다 다시 넣습니다.
- 다른 모델이나 다른 대화에서 전달된 요청이라는 표시.
- 대화에 정한 역할(`[역할] 너는 이 대화에서 '…' 역할을 맡는다`).
- 고정 지시문: 전체 공통 하나와 폴더별 하나. 모델별로 적용 대상을 고를 수 있습니다.
- Antigravity 읽기 전용·계획 턴에는 하지 말아야 할 일을 미리 적습니다. Antigravity는 요청이 거부되면 턴을 끝내 버리기 때문입니다.

5번과 6번 덩어리 뒤에는 `<<<HANDOFF_CONTEXT_END>>>` 표시를 넣습니다. 훅과 화면은 이 표시 뒤만 사용자의 말로 봅니다. 그래서 공유 기록과 대화 제목에는 붙인 안내문이 들어가지 않습니다.

5번 머리말, 6번의 맥락 머리말, 창이나 모델이 시작한 턴의 표시(위임·분기 작업, 자동 검토, 팀·토론 요청, 알림, 실행 중인 턴 사이의 메시지)와 첨부 파일 목록은 창의 언어(⚙ 「화면 언어」)로 씁니다. 한국어 창은 이 문서의 한국어 표시를, 영어 창은 영어 표시(`[Notes from this window and standing instructions]`, `[Delegated task]`, `[Note · …]`, `[Attached files]` 등)를 씁니다. 제목·요약·다이제스트를 쓰는 도우미에게 하는 요청도 그 언어를 따릅니다. 이런 표시를 다시 읽는 코드(요청 카드, 작업 기록, 첨부 파일 정리)는 두 언어를 모두 알아보고, 기록은 쓴 때의 언어로 남습니다. 1~4번은 작업 기록이 붙이는 것이라 두 언어 모두 한국어입니다.

추적 폴더란 작업 기록 대상 폴더입니다. 기본값(`WORK_TRACK_ONLY=1`)에서는 등록한 프로젝트 폴더나 `work-context.json`이 있는 폴더만 해당합니다. 1~4번은 추적 폴더에서만 붙습니다.

### 3. CLI 실행

턴을 시작할 때 `startJob`은 `src/server/window-settings.js`의 `applyDefaults`를 호출합니다. 요청에서 모델이나 강도를 지정하지 않은 경우에만 창의 기본값을 적용합니다. Codex의 `persistent` 강도는 해당 모델이 지원할 때만 기본값으로 적용합니다. 작업공간 설정을 반영한 뒤 최종 모델이 요청한 `persistent` 강도를 지원하지 않으면 모델을 실행하기 전에 턴을 끝냅니다.

`startJob`은 프롬프트를 조립하기 전에 `src/server/agent-command.js`의 `buildCommand`를 호출합니다. 이때 실행 파일과 인수를 정하고 창 도구를 쓸 수 있는지 표시합니다. 세 모델의 창 도구 환경 변수는 `toolEnv`가 구성합니다. Codex의 두 실행 방식은 `codexToolArgs`가 만든 도구 인수를 공유합니다. `codex-appserver.js`는 이 인수만 받아 app-server 명령에 붙입니다. Antigravity는 `agy-acp.js`의 `startAgyAcp`가 ACP 세션을 열 때 `agyMcpServers`가 만든 설정을 전달합니다.

서버는 모델마다 아래 형태로 프로세스를 띄웁니다. 모든 실행에 공통으로 작업 폴더를 `cwd`로 주고, 환경 변수에 `AGENT_CHAT_PORT`(서버 포트), `AGENT_CHAT_JOB`(턴 번호), `AGENT_CHAT_CONV`(대화 번호), `AGENT_CHAT_PROJECT`(프로젝트 번호), `AGENTS_PROJECT_MAP`(훅이 읽는 프로젝트 지도), `AGENT_CHAT_AGENT`·`AGENT_CHAT_MODEL`(그 턴의 모델, 커밋 공동 작성자 훅용)을 넣습니다. 서버 전용 설정(`WORK_VERSION_*` 등)은 자식 환경에서 지웁니다. `AGENT_CHAT_CLI_RUNNER`가 있으면 그 프로그램에 실행 파일과 인수를 넘겨 실행합니다(시험용).

| 권한 | Claude Code 인수 | Codex `exec` 인수 |
|---|---|---|
| 안전 | `--permission-mode manual` | `--sandbox workspace-write` |
| 자동 | `--permission-mode auto --allowedTools mcp__agentchat` | `--approve-for-me` |
| 권한 무시 | `--permission-mode bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` |
| 읽기 전용 | `--permission-mode manual --disallowedTools Edit Write NotebookEdit Bash PowerShell` | `--sandbox read-only` |
| 계획 | `--permission-mode plan` | `--sandbox read-only` |

**Claude Code** — 한 가지 방식입니다.

```text
claude -p --output-format stream-json --verbose
       --permission-mode <manual | auto | bypassPermissions | plan>   (위 표 참고)
       [--model <별칭>] [--effort <강도>]
       [--resume <세션 id> [--fork-session]]
       --permission-prompt-tool mcp__approvals__ask
       --mcp-config '{"mcpServers":{"approvals":{…},"agentchat":{…}}}'
       --settings '{"crossSessionInbound":"accept"}'
```

- 프롬프트는 표준 입력으로 넣습니다. 출력은 한 줄에 JSON 하나(stream-json)입니다.
- `--settings`의 `crossSessionInbound: accept`는 다른 모델이 보낸 메시지를 사람 확인 없이 받게 하는 설정입니다. 창 도구가 붙은 턴에만 넣습니다.

**Codex** — 두 가지 방식이 있습니다. 기본은 app-server이고, 설정의 `codexRunner`를 `exec`로 바꾸면 exec를 씁니다.

```text
# app-server (기본): 턴마다 프로세스 하나, JSON-RPC
codex app-server -c mcp_servers.agentchat.command=… -c mcp_servers.agentchat.args=[…] -c mcp_servers.agentchat.env={…}
  → thread/start 또는 thread/resume → turn/start

# exec (예전 방식)
codex exec --json --skip-git-repo-check <위 표의 권한 인수>
      [-m <모델>] [-c model_reasoning_effort="<강도>"] -c mcp_servers.agentchat.…
      [-i <이미지>] -C <폴더> -  (새 세션)
      resume <세션 id> -   (이어 가기)
```

- app-server는 Codex가 명령 실행·파일 수정·추가 권한·MCP 앱 사용을 물어 오면 그 질문을 승인 카드로 바꿉니다(`src/server/codex-appserver.js`). 실행 중인 턴에 메시지를 넣는 `turn/steer`도 이 방식에서만 됩니다.
- `exec`는 승인 카드를 띄울 수 없습니다. 안전 모드에서 샌드박스를 벗어나는 요청은 Codex가 거절하고, 자동 모드에서는 Codex가 직접 검토합니다.
- 두 방식 모두 창 도구(`agentchat`)를 `-c` 덮어쓰기로 붙이고, 그 도구는 Codex가 묻지 않고 쓰게 합니다(`default_tools_approval_mode="approve"`). 무엇을 허용할지는 서버가 정합니다.

**Antigravity** — 두 가지 방식이 있습니다. 기본은 ACP입니다.

```text
# ACP (기본): JSON-RPC
agy acp
  → initialize → session/new 또는 session/resume(안 되면 session/load)
  → session/set_model → session/set_mode → session/prompt

# 인쇄 모드
agy --input-format stream-json --output-format stream-json --disable-slash-commands --mode accept-edits
    [--settings '{"useG1Credits":false,"permissions":{"deny":[…]}}'] [--model <모델>] [--effort <강도>]
    [--conversation <대화 id>]
```

- ACP는 CLI가 권한을 물어 오면(`session/request_permission`) 승인 카드를 띄웁니다. 창 도구도 세션마다 붙입니다. 권한은 안전·권한 무시 = `accept-edits`, 자동 = `auto`(계정에 없으면 `accept-edits`), 계획 = `plan`, 읽기 전용 = `default` 모드입니다. 권한 무시에서는 서버가 명령·파일·검색·웹 요청에 바로 "허용"으로 답합니다.
- 인쇄 모드는 물어볼 수 없습니다. 승인 카드와 창 도구가 없습니다. `AGY_PRINT=1`이면 항상 이 방식으로 돌고, 그렇지 않아도 agy 설정에 미리 허용해 둔 규칙이 있으면 읽기 전용·계획 턴만 이 방식으로 돌립니다. 거부 규칙으로 쓰기와 명령을 막기 위해서입니다.
- Antigravity 설정에 「AI 크레딧 사용」이 켜져 있으면 서버는 턴을 실행하지 않습니다. `AGY_ALLOW_CREDITS=1`이면 실행합니다.

### 4. 실시간 전달

서버는 창에서 보낸 요청 본문과 로컬 CLI·Antigravity ACP의 출력 및 오류를 UTF-8 스트림으로 읽습니다. 한글이나 이모지 한 글자가 여러 조각으로 나뉘어 도착하면 남은 바이트를 받은 뒤 글자를 복원합니다.

`src/server/cli-process.js`는 로컬 CLI의 표준 출력을 줄 단위로 모아 전달합니다. 서버는 `src/server/cli-events.js`의 `handleLine`으로 Claude, Codex exec, Antigravity 인쇄 모드의 출력과 워커가 보낸 줄을 해석합니다. 로컬 Codex의 `codex-appserver.js`가 전달한 이벤트는 `codex-adapter.js`에서 세션·실행 출력·승인·기록 처리 함수로 보냅니다. 도구 결과는 워커와 같은 `codexTool`로 기록합니다. 로컬 Antigravity ACP는 `agy-acp.js`에서 처리합니다. 서버가 열려 있는 브라우저에 SSE로 보내는 이벤트는 다음과 같습니다.

| 이벤트 | 내용 |
|---|---|
| `job.queued` | 대기열 등록과 순서·이유 변경, 재접속 시 현재 순서와 이유 |
| `job.start` | 턴 시작: 모델, 폴더, 권한, 요청 원문, 대화 |
| `jobs.snapshot` | 재접속 시 실행 중이거나 대기 중인 모든 작업의 ID |
| `meta.changed` | 동시 실행 한도 등 설정이 바뀌어 열린 창에서 서버 정보를 다시 읽음 |
| `job.session` | CLI가 세션 번호를 알려 줌. 새 대화는 이때 대화 번호가 정해집니다 |
| `job.text` | 답 본문 조각 |
| `job.tool` / `job.step` | 도구 호출과 그 결과, 생각 요약. 답 위의 「작업 과정」 목록이 됩니다. Claude 하위 에이전트의 단계에는 `parent`(그 Agent 호출의 id)가 붙고, Agent 호출의 단계는 `sub`(상태·도구 수·토큰·시간)를 싣습니다 |
| `job.note` | 서버 알림(모델 이름, 새 세션으로 넘어감, 스냅샷 등) |
| `approval.ask` / `approval.done` | 승인 카드 띄우기와 닫기 |
| `job.done` | 턴 끝: 성공 여부, 끝난 종류(`end`, 아래 5절), 최종 답, 사용량, 바뀐 파일, 작업 기록 번호 |
| `usage.turn` | 사용량 한 건 |
| `ctx.usage` | 실행 중인 턴의 컨텍스트 크기가 바뀌었거나(턴마다 1.5초에 한 번까지) Claude 모델의 창 크기를 새로 읽음. 화면은 `/api/context-usage`를 다시 부릅니다 |
| `term.open` / `term.update` / `term.close` | 옆 패널 터미널이 생김(사용자 셸, 모델의 `terminal` 명령, Codex 명령의 실행 출력), 상태·크기·입력 요청이 바뀜, 목록에서 빠짐 |
| `term.out` | 터미널 출력 조각(`seq`는 지금까지 쓴 글자 수). 터미널마다 30ms에 한 번까지 묶어 보냅니다 |
| `term.ask` | 모델이 `ask_user`로 입력을 부탁함. 화면은 옆 패널을 열고 그 탭을 앞으로 가져옵니다(다른 대화를 보고 있으면 목록의 그 대화 줄에 「❯ 입력 대기」) |
| `browser.tabs` / `browser.state` | 옆 패널 브라우저의 탭 목록이 바뀜, 탭 하나의 주소·제목·불러오는 중·페이지 질문·안내가 바뀜 |
| `browser.attention` | 모델이 페이지를 열었거나(`open`) 사용자를 기다림(`wait`) |

**Claude 하위 에이전트.** Claude Code는 하위 에이전트(Agent 도구)마다 `task_started`·`task_progress`·`task_notification` 이벤트를 내고, 하위 에이전트가 보낸 메시지에는 `parent_tool_use_id`(그 Agent 호출의 id)가 붙습니다. 서버(`src/server/claude-subagents.js`)는 이것으로 단계를 Agent 호출 아래에 묶고, 하위 에이전트의 글은 답 본문(`job.text`)으로 보내지 않습니다. 턴이 끝날 때 CLI는 본 대화의 사용량(`usage`)과 모델별 사용량(`model_usage_since_last_result`)을 따로 보고하는데, 그 차이가 사용량 패널의 「하위 에이전트 등」입니다. 백그라운드 에이전트를 쓴 턴은 결과(`result`)가 두 번 이상 오므로(첫 결과는 에이전트가 끝날 때까지 기다림), 서버는 CLI가 끝날 때 모든 결과를 모아 턴을 끝냅니다.

브라우저가 `/api/events`에 연결하면 `src/server/window-status.js`가 모델별로 실행 중인 턴과 대기 중인 턴을 순서대로 보냅니다. 이미 단계에 들어간 본문은 다시 붙이지 않고 남은 부분만 `textSoFar`에 넣습니다. 단계가 없으면 지금까지의 본문 전체를 보냅니다. 이어서 `jobs.snapshot`과 아직 답하지 않은 승인 카드를 보냅니다. 연결 유지를 위해 서버는 15초마다 SSE 주석(`: ping`)을 보냅니다.

<p align="center">
  <img src="../images/ko/dark/chat-live-approval.png" alt="실행 중인 Claude 턴의 작업 과정과, 같은 턴이 띄운 승인 카드" width="100%">
</p>

### 5. 끝난 뒤 따라오는 일

CLI가 결과를 보내거나 프로세스가 종료되면 서버는 `src/server/turn-completion.js`의 `finishJob`을 호출합니다. 같은 턴의 종료 신호가 다시 오면 무시합니다. 작업 버전과 파일 기록을 마친 뒤 `src/server/turn-end.js`에서 종료 사유를 한 번 정해 `end`에 저장합니다. `job.done` 이벤트와 화면 카드가 이 값을 씁니다. 중지·실패한 턴은 다시 열어도 같은 사유를 볼 수 있도록 작업 과정 기록에도 `end`를 남깁니다. 성공한 턴의 작업 과정 기록에는 `ok: true`가 들어갑니다.

| `end` | 뜻 | 화면 |
|---|---|---|
| `ok` | 끝까지 마침 | 답 카드 |
| `stopped` | 실행 중에 멈춤(사용자, 토론·팀, 다른 대화의 요청) | 회색 「■ 중지됨」 |
| `preempted` | 새 요청이 자리를 넘겨받음(「바로 실행」, 끊고 보내기) | 회색 「■ 중지됨」 |
| `cancelled` | 대기열에서 기다리다 멈춤 | 회색 「■ 중지됨」 |
| `timeout` | 턴 시간 제한을 넘김 | 빨간 「✕ 실패」와 이유 줄 |
| `error` | 그 밖의 실패 | 빨간 「✕ 실패」와 이유 줄 |

턴을 마치는 순서는 다음과 같습니다.

1. 세션 정리: 이 폴더에서 이 모델이 마지막으로 쓴 세션(`byFolder`), 창이 만든 세션 목록(`created`), 대화 연결(`links`)을 `webchat-sessions.json`에 저장합니다.
2. 그 턴에 열려 있던 승인 카드를 "작업이 끝났습니다"로 닫습니다.
3. 작업 기록 마무리: 추적 폴더 턴은 작업 버전을 닫고(`versions.finish`), 등록 프로젝트의 기준점 비교 결과와 모델이 고친 파일을 기록합니다(`commitWatchedChanges`, `commitTouchedEdits`). 기록이 생기면 `턴별 변경 기록` 알림을 보냅니다.
4. 자동 푸시 예약: 3번에서 자동 푸시가 켜진 등록 프로젝트의 성공한 턴이면 같은 이벤트 루프가 비는 대로 푸시를 시작합니다(`runAutoPush`). 자세한 조건은 [projects.md](projects.md)에 있습니다.
5. 바뀐 파일 목록을 `turn-files.jsonl`에, 작업 과정을 `state/steps/<세션>.jsonl`에 한 줄씩 추가합니다. 작업 버전 관리가 꺼져 있고 과정이 없는 성공한 턴은 작업 과정 줄을 생략합니다. 사용량이 보고되면 `state/usage.jsonl`에도 한 줄을 씁니다. 중지·실패한 턴의 작업 과정 줄에는 `ok: false`와 `end`, 요청(8,000자까지), 오류(2,000자까지), 그때까지의 답(20,000자까지)도 들어가, 새로고침하거나 서버를 다시 시작한 뒤에도 그 카드를 자기 요청 바로 아래에 같은 모양으로 다시 그립니다. Codex 하위 스레드의 모델별 토큰 수는 `state/usage-codex-children.jsonl`에 누적값으로 남기고 조회할 때 중복을 제외합니다.
6. 턴 컨텍스트 기록(`turn-context`)을 닫습니다. 다음 턴의 「이어받은 맥락 묶음」과 `turn_context` 도구가 이 기록을 씁니다.
7. `job.done`을 보냅니다.
8. 실행 목록에서 빼고, 이 턴에 오가던 모델 간 메시지를 정리한 뒤(`messenger.jobEnded`), 대기열을 다시 훑습니다.
9. 대화에 자동 검토가 켜져 있으면 5초 뒤 검토 턴을 대기열에 넣습니다(`src/server/auto-review.js` · `maybeAutoReview`).
10. 4초 뒤 공유 기록을 다시 읽고(훅이 답을 쓸 시간을 둡니다) 대화 이름 자동 짓기를 시도합니다.

자동 백업은 이 순서 밖에서 돕니다. 작업 기록 DB의 `runs` 표에 성공한 턴의 결과가 적히는 순간 SQLite 트리거가 백업 대기열에 한 줄을 넣고, 백업 모듈이 5초마다 대기열을 보고 별도 프로세스로 백업 지점을 만듭니다. 자세한 내용은 [backup.md](backup.md)에 있습니다.

## 대화와 세션

화면의 **대화** 하나는 CLI **세션** 여러 개를 묶은 것입니다. CLI는 회사마다 자기 세션 번호를 따로 매기므로, 한 대화에서 Claude와 Codex가 번갈아 답하면 세션이 최소 두 개 생깁니다.

- 묶음 정보는 `webchat-sessions.json`의 `links`에 있습니다. "세션 → 대화의 첫 세션(뿌리)" 형태입니다. 뿌리 세션의 번호가 곧 대화 번호입니다. `src/server/session-state.js`의 `rootOf`가 연결을 최대 20번 따라가고 `membersOf`가 해당 뿌리와 연결된 세션들을 모읍니다.
- 대화 목록은 공유 기록(`handoff.jsonl`)에 나온 세션과 각 CLI의 세션 파일을 합쳐 만든 뒤, 같은 뿌리끼리 묶어 보여 줍니다. 그래서 창 밖에서 만든 세션도 목록에 나옵니다. 다만 Claude 세션 파일 가운데 대화가 없는 것(슬래시 명령만 실행한 기록)과, 이 창이 돌리지 않은 `claude -p` 실행(`entrypoint`가 `sdk-cli`인 기록: 스크립트나 시험)은 넣지 않습니다(1.6.0부터). 모델이 스스로 띄운 세션(보조 세션)은 따로 대화가 되지 않고 부모 대화 줄 아래에 접혀 붙습니다. 서버는 Codex 세션 파일 첫 줄의 `source.subagent.thread_spawn`(부모 세션 id와 이름)으로 Codex의 하위 스레드를 알아보고, Claude 하위 에이전트는 Claude Code가 세션 폴더의 `subagents\agent-*.jsonl`과 `agent-*.meta.json`에 남긴 기록에서 찾습니다. 화면은 그 작업 로그를 `/api/child-session-log`로 80건씩 읽습니다.

**같은 모델로 이어 보낼 때.** 대화를 고르고 보내면 서버는 그 대화에서 이 모델이 마지막으로 쓴 세션을 이어 갑니다(Claude `--resume`, Codex `resume`/`thread/resume`, Antigravity `session/resume`/`--conversation`). CLI가 자기 세션에 앞 대화를 모두 갖고 있으므로 서버는 대화 기록을 다시 보내지 않습니다. 다만 그 모델의 마지막 답 뒤에 다른 모델이 답한 것이 있으면 그 부분만 `[그 사이 이 대화에서 오간 내용]`으로 붙입니다.

**다른 모델로 바꿔 보낼 때.** 그 모델이 이 대화에서 처음 말하는 경우 새 세션을 만들고, 지금까지의 대화를 `[교차 대화 맥락]`으로 넘깁니다. 넘기는 양은 다음과 같습니다.

- 공유 기록의 항목을 최신부터 거슬러 담되, 항목 하나는 2,500자에서 자르고 전체는 12,000자까지입니다.
- 이 한도를 넘는 긴 대화는 넘친 앞부분을 버리지 않고 목차로 줄입니다. 한 줄에 한 항목(시각·누가·앞 90자)씩 최대 60줄입니다. 턴 컨텍스트 기록이 있으면 작은 맥락 묶음도 함께 넣고, 앞부분이 필요하면 `read_conversation`이나 `turn_context` 도구로 열라고 안내합니다.

**여러 모델에 함께 보낼 때.** 화면에서 「여러 모델」을 켜고 보내면 화면은 모델마다 `/api/send`를 따로 부르되 같은 묶음 표시(`group`)를 붙입니다. 서버의 규칙은 다음과 같습니다.

- 대화를 골라 둔 상태면 각 모델이 그 대화에 붙습니다.
- 대화를 고르지 않았고 「이어서」가 켜져 있으면, 이 폴더에서 고른 모델들의 마지막 세션이 모두 같은 대화에 속할 때만 그 대화를 이어 갑니다(`sharedConversationOf`).
- 그 밖에는 새 대화가 됩니다. 묶음 안에서 세션이 가장 먼저 생긴 모델의 세션이 뿌리가 되고, 나머지 모델의 세션이 거기에 연결됩니다. 묶음 정보는 6시간 동안 서버 메모리에만 둡니다.

**앱에서 열려 있을 수 있는 Claude 세션.** 창이 만들지 않은 Claude 세션(데스크톱 앱이나 터미널에서 시작한 세션)을 이어 갈 때는 항상 `--fork-session`을 붙여 새 세션으로 갈라서 이어받습니다. 원래 세션 파일에 두 프로그램이 동시에 쓰지 않게 하려는 것입니다. 갈라진 새 세션은 창이 만든 세션으로 기록되므로 그다음 턴부터는 그대로 이어 갑니다. Codex와 Antigravity 세션에는 이 처리가 없습니다.

**긴 세션을 새 세션으로 바꾸는 기준.** 이어 가려는 세션의 마지막 모델 호출이 실은 컨텍스트가 기준(기본 200,000토큰, 설정 `contextResetTokens`, 0이면 끔)에 도달했거나 이를 넘었으면 그 세션을 이어 가지 않습니다(`maybeStartFresh`). 같은 대화 안에서 같은 모델의 새 세션을 만들고, `[이어받은 맥락 묶음]`을 맨 앞에 넣습니다. 묶음에는 최근 턴, 목차, 관련 파일 메모, 지금까지의 결정이 들어 있고, 그 밖의 것은 모델이 `turn_context` 도구로 엽니다. 화면에는 `이어가던 세션의 컨텍스트가 약 …K 토큰이라 … 새 세션으로 이어갑니다` 알림이 뜹니다. 포크·토론·분기 턴에는 적용하지 않습니다. 묶음을 만드는 방식은 [design/context-versions.md](design/context-versions.md)에 있습니다.

**대화를 지울 때.** 화면의 「대화 삭제」는 `POST /api/delete`(본문 `{root}`)를 부릅니다. `conversation-routes.js`가 요청을 검사하고 대화 번호를 확인한 뒤 `conversation-purge.js`의 `deleteConversation`을 호출합니다. 대화에 실행·대기 중인 턴, 답을 기다리는 승인 카드, 토론, 팀 실행, 자동 검토 대기, 되돌리기나 요약이 있으면 HTTP 409로 거절합니다. 예약이나 팀이 그 대화를 지정한 경우에도 409로 거절합니다.

1. 세션마다 삭제 표시(`sessions.deleted[세션] = 삭제 시각`)를 두고 이름·고정·숨김·요약·검토·역할·연결·폴더별 마지막 세션 등 대화별 상태를 지웁니다. 삭제 표시와 남은 정리 목록(`sessions.deletePending`)을 함께 `webchat-sessions.json`에 저장합니다. 삭제 표시는 계속 남습니다. 공유 기록과 대화 목록에서 삭제 시각까지의 기록은 빠지고, 같은 세션에 그 뒤로 생긴 기록만 새 대화로 보입니다.
2. 열린 모든 화면에 SSE `conv.deleted`(대화 번호와 세션 목록)를 보냅니다. 화면은 목록·기록·초안에서 해당 대화를 뺍니다. 서버는 그 대화의 터미널을 종료합니다.
3. `purgePending`은 한 번에 하나씩 정리합니다. `purgeDeleted`가 공유 기록과 나뉜 예전 기록 파일, `turn-files.jsonl`, `steps/<세션>.jsonl`에서 해당 기록을 지웁니다. 작업 기록 DB의 턴 기록(`tc_turns`와 그 단계·파일 참조·검색 색인·연결)과 프로젝트 지정도 지우고 훅용 지도를 다시 씁니다. 첨부는 `uploads` 안에 있고 다른 기록이나 작업에서 쓰지 않을 때만 지웁니다. 정리하는 동안 서버는 재시작을 거절합니다.
4. 끝낸 항목은 `deletePending`에서 뺍니다. 남은 항목은 다음 서버 시작 3초 뒤에 `server-timers.js`가 다시 정리를 요청합니다.

다른 프로세스가 공유 기록에 줄을 덧붙일 수 있습니다. `conversation-delete.js`의 `guardedRewrite`는 남길 내용을 같은 폴더의 임시 파일에 쓴 뒤 원본의 크기와 수정 시각을 다시 확인합니다. 둘 다 그대로일 때만 파일을 교체합니다. 원본이 바뀌면 다시 읽고 최대 5회까지 시도합니다.

일부러 남기는 것: 각 CLI의 세션 파일, 작업 버전(프로젝트의 파일 기록)과 스냅샷, 사용량 기록, 하루 요약, 백업, `merge-log.jsonl`, 작업 기록 DB의 공용 내용 저장소(`objects` 표). 화면 기준의 설명은 [features.md](features.md#311-대화-삭제)에 있습니다.

## 공유 기록과 훅

창의 대화 본문은 **공유 기록 파일 `handoff.jsonl`에서만** 읽습니다. 이 파일에 한 줄씩 쓰는 것은 서버가 아니라 각 CLI에 등록한 훅입니다(예외: NAS 조정 서버가 원격 워커에 맡긴 턴과 모델이 남긴 메모는 서버가 직접 씁니다). 그래서 훅을 등록하지 않으면 창에서 보낸 턴도 실시간 표시만 되고, 창을 다시 열었을 때 그 요청과 답이 대화에 보이지 않습니다(코드로 본 결과이며 직접 시험하지는 않았습니다). 훅 등록 방법은 [getting-started.md](getting-started.md)에 있습니다.

훅은 세 파일입니다.

| 파일 | 붙는 CLI | 실행 형태 |
|---|---|---|
| `hooks/handoff.js` | Claude Code, Codex | `node handoff.js --agent <claude\|codex> --event <start\|prompt\|stop>` |
| `hooks/handoff-agy.js` | Antigravity | `node handoff-agy.js <session-start\|pre-invocation\|stop>` (`~/.gemini/config/hooks.json`) |
| `hooks/handoff-project.js` | 위 두 훅이 불러 씀 | 단독 실행하지 않음 |

**턴이 끝날 때(stop).** 요청 제출 때 임시 폴더(`%TEMP%\agents-handoff`, `AGENTS_HANDOFF_PENDING`)에 적어 둔 사용자 요청과, CLI가 넘겨준 마지막 답을 공유 기록에 한 줄씩 추가합니다. 한 줄에는 `ts`, `agent`, `role`(user·assistant), `session_id`, `cwd`(git 저장소면 그 최상위), `project`(폴더 이름), `host`, `summary`(본문)가 있고, 창에서 돈 턴이면 `conv`(대화 번호)와 `project_id`(프로젝트 번호)도 붙습니다. 요청은 8,000자, 답은 20,000자까지 저장합니다. 답이 JSON 덩어리뿐인 백그라운드 작업이나 Codex 앱 자체 폴더의 턴은 적지 않습니다. 공유 기록 폴더에 쓸 수 없으면(NAS가 끊긴 경우) 작업 폴더의 `.agents/handoff.jsonl`에 적어 두었다가 다음에 쓸 수 있을 때 옮깁니다.

**세션을 시작할 때(start).** 다른 에이전트가 남긴 최근 답을 최대 5개, 9,000자 안에서 세션 맥락으로 넣어 줍니다. 같은 프로젝트(또는 같은 폴더)의 기록을 먼저 고릅니다.

**요청을 낼 때(prompt).** 요청에 "이어서", "클로드가 한 것", "codex" 같은 말이 있으면 최근 기록을 최대 12개, 없으면 이 세션이 마지막으로 본 뒤 새로 생긴 기록만 최대 5개 넣습니다(3,600자 안). 새 기록이 없으면 아무것도 넣지 않습니다. 세션마다 "마지막으로 본 시각"을 `state/<에이전트>-<세션>.json`에 적어 둡니다.

**프로젝트 범위.** 서버의 `project-records.js`는 `state/project-map.json`(프로젝트 묶음, 폴더, 대화·세션별 프로젝트)을 예약에 따라 갱신할 때는 쓰기 간격을 2초 이상으로 유지합니다. 대화를 삭제할 때는 바로 다시 씁니다. 훅은 이 지도가 읽히면 현재 프로젝트와 그 상위·하위 프로젝트의 기록만 넣고, 지도가 없거나 깨졌으면 폴더 기준으로 고릅니다. 자세한 규칙은 [design/records-by-conversation.md](design/records-by-conversation.md)에 있습니다.

**창 밖에서 한 작업.** Claude 데스크톱 앱, Codex 앱, 터미널에서 돌린 턴도, 그 프로그램이 같은 CLI 설정에 등록된 훅을 실행한다면 같은 파일에 기록됩니다(앱별로 직접 확인하지는 않았습니다). 서버는 2초마다 그 파일의 늘어난 부분만 읽으므로, 창 밖 턴도 몇 초 안에 해당 대화에 나타납니다. 세션 파일만 있고 훅 기록이 없는 세션(훅 등록 전에 만든 세션 등)은 목록에는 나오지만 본문이 비어 있습니다.

주의할 점이 하나 있습니다. 훅은 `AGENTS_HANDOFF_DIR` 환경 변수가 없으면 `<프로그램 폴더>/handoff/`에 씁니다. 서버는 창에서 띄운 CLI에는 자기 기록 폴더를 환경 변수로 넘기지만, 회사 앱이나 터미널에서 돈 CLI에는 넘길 방법이 없습니다. `npm run start:pc`처럼 기록 폴더를 다른 곳에 두는 실행 방식에서는 시스템 환경 변수로 `AGENTS_HANDOFF_DIR`를 맞춰 두지 않으면 창 밖 턴이 서버가 읽는 파일에 들어오지 않습니다(코드로 본 결과). 서버의 도움 실행(이름 짓기, 요약)과 원격 워커의 실행은 `AGENTS_HANDOFF_SKIP=1`을 넣어 기록하지 않습니다.

## 도구와 승인이 붙는 방식

자세한 내용은 [mcp.md](mcp.md), [agent-tools.md](agent-tools.md), [permissions.md](permissions.md)에 있습니다. 여기서는 길만 적습니다.

- 서버는 턴마다 CLI에 MCP 서버를 새로 붙입니다. 하나는 창 도구 `agentchat`(`hooks/agentchat-mcp.js`)로, 세 CLI 모두에 붙습니다. 다른 하나는 Claude 전용 승인 다리 `approvals`(`hooks/approval-mcp.js`)입니다. 턴 번호(`AGENT_CHAT_JOB`)를 환경으로 받으므로 서버는 어느 턴이 부른 것인지 압니다. 턴에 따라 `WORK_BRANCH_KEY`, `WORK_CONTEXT_INDEX`, `AGENT_CHAT_TURN_CONTEXT`, `AGENT_CHAT_SETTINGS`, `AGENT_CHAT_TERMINAL`, `AGENT_CHAT_BROWSER`를 더 넣어 해당 도구를 켭니다.
- 모델이 창 도구를 부르면 MCP 서버가 `POST /api/agent/<도구>`로 서버에 묻고, 서버가 답한 내용을 모델에게 돌려줍니다.
- 승인 카드가 뜨는 길은 CLI마다 다릅니다.
  - Claude: CLI가 권한이 필요한 도구를 만나면 `mcp__approvals__ask`를 부르고, 승인 다리가 `/api/approval/ask`로 넘깁니다. 안전 모드의 파일 편집처럼 서버가 정책으로 바로 허용하는 것은 카드 없이 돌아갑니다.
  - Codex가 JSON-RPC로 승인을 요청하면 `codex-appserver.js`가 카드 내용을 만들고 `codex-adapter.js`를 통해 창에 보냅니다. 요청이 철회되면 같은 턴에서 요청 번호가 일치하는 카드만 닫습니다.
  - Antigravity ACP: `session/request_permission`을 카드로 바꿉니다.
- `src/server/approvals.js`는 답을 기다리는 카드를 관리합니다. Claude와 Antigravity의 도구 승인 요청은 작업자에서 온 요청까지 `askTool`로 처리합니다. Codex처럼 요청에 선택지가 있으면 `approvalAsk`가 사용자가 고른 답의 키를 돌려줍니다.
- 카드는 SSE `approval.ask`로 열린 화면마다 뜹니다. 화면이 `/api/approval/decide`로 답을 보내면 서버가 `approval.done`으로 카드를 닫고 요청한 쪽에 답을 돌려줍니다. 대기 시간은 최대 10분이며 그 안에 답이 없으면 거부합니다.
- Codex의 「이 대화 동안 허용」은 서버 메모리에만 남아 재시작하면 사라집니다. 「항상 허용」은 PC별로 설정에 저장합니다. `agent-routes.js`가 이 요청이 서버를 실행하는 PC에서 왔는지 확인합니다.

## 모델끼리 메시지가 오가는 길

화면의 전달 기능과 모델의 `send_to_conversation`이 최근 기록을 인용할 때는 `conversation-messaging.js`의 `quoteRecent`가 보낸 대화의 기록만 고릅니다. `prompts.js`의 `fmtTurn`이 각 항목에 발신자와 시각을 붙입니다. 최근 10개까지, 합쳐서 8,000자까지만 인용합니다.

`send_to_conversation`은 다른 창이나 같은 대화의 실행 중인 한 모델에 메시지를 보냅니다. `agent-routes.js`가 발신 턴과 키를 확인한 뒤 수신 작업 ID를 고정합니다. `agent="lead"`는 지휘 턴을 찾습니다. `as_user_instruction=true`이면 `agent-command.js`가 직접 입력을 확인하고 서버에 저장한 원문을 보냅니다.

| 받는 모델 | 넣는 방법 |
|---|---|
| Claude | 세션 수신함. Claude CLI가 `~/.claude/sessions/<pid>.json`에 등록한 named pipe에 연결해 인증 줄과 사용자 메시지 한 줄을 씁니다(`src/server/claude-inbox.js`). CLI는 다음 도구 단계에서 이 메시지를 읽습니다 |
| Codex | app-server의 `turn/steer`로 실행 중인 턴에 입력을 추가합니다. exec 방식 턴은 받을 수 없습니다 |
| Antigravity | 서버는 메시지를 맡아 두기만 합니다. 모델 호출 직전마다 도는 훅(`handoff-agy.js pre-invocation`)이 `/api/agent/hook_inbox`에 물어 가져갑니다 |

받은 모델은 하던 단계를 끊지 않고, 다음 단계로 넘어가기 전에 `reply` 도구로 답합니다. 답은 묻던 쪽의 기다리는 도구 호출로 돌아가고, 기다리는 호출이 없으면 같은 방법으로 묻던 쪽의 실행 중인 턴에 들어갑니다.

- 일반 질문은 한 번에 하나씩 전달합니다. 사용자 원문 전달, 지휘 모델의 추가 지시, 답변과 알림은 앞선 질문의 답을 기다리지 않습니다.
- 서로 동시에 묻더라도, 기다리던 쪽은 상대의 질문이 오는 순간 기다림을 끝내므로 서로 멈춰 서지 않습니다.
- 대상이 쉬고 있거나 전달 전에 종료되면 새 턴을 만들지 않습니다. 참고용 알림은 `leave_note`로 남깁니다.
- 사용자가 지휘 모드로 보낸 요청에서만 `command_workers`로 하위 작업을 시작합니다. 서버는 지휘 턴, 모델, 작업 번호와 사용 한도를 확인합니다.
- `job-routes.js`가 직접 입력과 화면 전달을 표시합니다. `turn-runner.js`는 실제 작업 관계에 따라 `promptSource`를 정하고, 훅은 `AGENT_CHAT_PROMPT_SOURCE`로 받은 표시를 기록합니다. CLI의 `role: "user"`와 실제 입력자는 별개입니다. 대화창과 작업 기록은 `web/chat-ui.js`의 공통 함수를 사용합니다.
- `conversation-messaging.js`는 실제로 받은 작업 ID를 `inboxJob`에 넣고 발신자, 종류와 번호를 `promptSource`에 기록합니다. 모델용 안내를 뺀 본문을 `conv.message`로 전송합니다. 실시간 수신에 성공한 메모를 대화에 한 번 더 남기지 않습니다.
- `user-prompts.js`는 진행 중인 작업별로 사용자 알림과 미응답 질문을 관리합니다. `user.prompt`와 `user.prompt.done` 이벤트로 창을 동기화하며 다시 연결하면 목록을 확인합니다. 답을 보낸 뒤나 작업 종료 후에는 같은 질문에 다시 답할 수 없습니다.
- Codex 앱 서버의 비동기 메시지(`agentMessage`, `delivery: "async"`)는 질문 유무에 따라 [답변 요청 또는 사용자 알림](screens.md#사용자-알림과-답변-요청)으로 표시됩니다. 비동기 답은 같은 턴에 `turn/steer`로 보냅니다. `item/tool/requestUserInput`과 Claude의 `AskUserQuestion`은 원래 요청에 결과를 돌려줍니다.

이 길들은 가짜 CLI를 쓰는 시험(`tests/agent-messages/`)으로 확인하도록 되어 있습니다. 이 문서를 쓰면서 실제 모델로 다시 돌려 보지는 않았습니다.

## 작업 기록이 만들어지는 원리

요약만 적습니다. 화면과 사용법은 [version-control.md](version-control.md), 설계는 [design/work-versions.md](design/work-versions.md)에 있습니다.

- 추적 폴더의 턴은 시작할 때 작업 버전을 열고(`versions.begin`) 요청 원문, 실제로 보낸 프롬프트, 설정, 참고 자료를 적습니다. 실행 중에는 도구 호출과 결과, 승인 카드를 사건으로 적고, 끝날 때 폴더 상태를 비교해 바뀐 파일과 전후 내용을 남깁니다.
- 추적 폴더가 아닌 곳에서도 서버는 등록 프로젝트의 기준점을 잡고, 모델이 고친 파일은 고치기 직전과 직후를 따로 잡아 둡니다. 끝날 때 실제로 바뀐 것이 있으면 기록합니다.
- 기록은 작업 기록 DB(`work-versions.sqlite`) 하나에 들어갑니다. git이 없어도 동작합니다.

## 자료가 저장되는 곳

아래 표의 기본 위치는 `npm start`(`bin/server.js`)로 띄웠을 때입니다. `<기록 폴더>`는 `AGENTS_HANDOFF_LOG`가 가리키는 파일의 폴더로, 기본은 `<프로그램 폴더>/handoff`입니다. `<상태 폴더>`는 `AGENTS_STATE_DIR`, 기본은 `<기록 폴더>/state`입니다. 다른 실행 방식의 위치는 [실행 방식별 구조 차이](#실행-방식별-구조-차이)를, 환경 변수 전체는 [settings-env.md](settings-env.md)를 보세요.

| 자료 | 위치 | 쓰는 쪽 |
|---|---|---|
| 공유 대화 기록 | `<기록 폴더>/handoff.jsonl`. 30MB를 넘으면 `handoff-YYYYMMDD-HHMM.jsonl`로 이름을 바꾸고 새로 시작(1시간마다 확인) | 훅, 일부는 서버 |
| 훅이 거른 항목 진단 | `<기록 폴더>/skipped.log` (100KB까지) | 훅 |
| 아직 기록 전인 요청 | `%TEMP%\agents-handoff\` (`AGENTS_HANDOFF_PENDING`) | 훅 |
| 대화 묶음·폴더별 마지막 세션·이름·고정·역할·검토·설정, 지운 대화의 삭제 표시(`deleted`)와 남은 정리(`deletePending`) | `<상태 폴더>/webchat-sessions.json` | 서버 |
| 작업 과정(답 위의 단계 목록). 중지·실패한 턴은 끝난 종류·요청·오류·답 앞부분도 | `<상태 폴더>/steps/<세션>.jsonl` | 서버 |
| 턴별 바뀐 파일 | `<기록 폴더>/turn-files.jsonl` | 서버 |
| 사용량 | `<상태 폴더>/usage.jsonl`, `usage-codex-children.jsonl`, 구독 한도 `usage-limits.json` | 서버 |
| 훅의 "마지막으로 본 시각" | `<상태 폴더>/<에이전트>-<세션>.json` (30일 지나면 지움) | 훅 |
| 훅용 프로젝트 지도 | `<상태 폴더>/project-map.json` | 서버 |
| 로그인 세션 | `<상태 폴더>/webchat-logins.json` (30일) | 서버 |
| 단방향 해시 비밀번호 | `<상태 폴더>/login-auth.json` | 서버, `deploy/vault-cli.js` |
| 암호 금고 | `<상태 폴더>/secrets.enc.json`, 마스터 키 `<상태 폴더의 부모>/agentchat-secrets/master.key` | 서버 |
| 백업 설정 | `<상태 폴더>/backup-settings.json` | 서버 |
| 모델별 컨텍스트 창 크기(컨텍스트 사용률의 분모) | `<상태 폴더>/context-windows.json` | 서버 |
| 옆 패널 브라우저의 전용 프로필(로그인·쿠키) | `<상태 폴더>/browser-profile-chrome` | 서버가 띄운 Chrome·Chromium |
| 개인 Chrome 탭 연결 | 연결 키와 턴별 허용은 일시적입니다. ACC 주소 하나와 연결 방식별 사이트·전체 허용은 확장 페이지의 로컬 저장소에 남습니다. 읽은 글은 작업 기록에 포함될 수 있습니다 | 서버와 Chrome 확장 |
| Gemini Web | 서버의 계정·개별 탭 연결 키와 대기 요청은 메모리에만 있습니다. Chrome 프로필에 대화별 연결을 저장합니다. 자동 재연결을 선택하면 같은 서버와 Google 계정에 한해 질문 자동 승인 설정도 복원합니다. 완료한 질문과 답변은 공유 로그의 `role: note` 한 건으로 묶고 `geminiWeb`에 출처, 처리한 도구 이름과 본문 위치를 기록합니다 | 서버와 Chrome 확장 |
| 모델의 `browser` 도구가 찍은 화면 | 임시 폴더의 `acc-studio-browser\` (1시간 뒤 지움) | 서버 |
| 옆 패널 터미널의 출력 | 서버 메모리만(터미널마다 최근 256K자, 끝난 것은 30개까지). 서버를 다시 시작하면 사라짐 | 서버 |
| 그 밖의 상태 | `snapshots.json`, `claude-models.json`, `worker-models-cache.json`, `merge-log.jsonl`, `records-migration-report.md` | 서버 |
| 작업 기록 DB | `<작업 상태 폴더>/work-versions.sqlite` (`WORK_VERSION_STATE_DIR`, 기본은 상태 폴더). 턴 컨텍스트와 프로젝트 등록부도 같은 DB를 씁니다. `WORK_VERSIONS_DISABLE=1`이면 `turn-context.sqlite`, `projects.sqlite`를 상태 폴더에 따로 만듭니다 | `src/server/work-stores.js` |
| 작업공간 폴더 | `<작업 상태 폴더>/projects` (`WORK_VERSION_AREA`) | 서버 |
| `/work-git/`용 git 저장소 | `<작업 상태 폴더>/project-git/<해시>.git` | 서버 |
| 업로드 중 | `<기록 폴더>/uploads.pending/*.part` | 서버 |
| 첨부 | `<기록 폴더>/uploads/<YYYYMMDD>/` | 서버 |
| 하루 요약 | `<기록 폴더>/digests/<날짜>.md` | 서버 |
| 도움 실행 작업 폴더 | `<기록 폴더>/helper/` | 서버 |
| 접속 비밀번호(토큰 모드) | `<프로그램 폴더>/access/password.txt` (`LIVE_VIEW_TOKEN_DIR`) | 서버, 사용자 |
| 브라우저 저장값 | localStorage: `agentchat.model.<모델>`, `agentchat.effort.<모델>`, `agentchat.multi`, `agentchat.ultracode`, `agentchat.notify`, `agentchat.draft.*`, `agentchat.seen`, `agentchat.history`, `agentchat.cmp`, `agentchat.lastConv`, `agentchat.debate.tools`, `agentchat.diff-layout`, `agentchat.sidePane.width`, `agentchat.sidePane.wide`, `agentchat.sidePane.wrap`, `agentchat.sidePane.tabs`(대화마다 열어 둔 파일 탭). sessionStorage: `agentchat.keep`, 초안 첨부 | 화면 |

각 CLI 자신의 파일(서버는 읽기만 합니다):

| CLI | 세션 파일 | 그 밖에 서버가 읽는 것 |
|---|---|---|
| Claude Code | `%USERPROFILE%\.claude\projects\<폴더 이름>\<세션>.jsonl` (최근 80개) | `.claude\sessions\<pid>.json`과 키 파일(수신함) |
| Codex | `%USERPROFILE%\.codex\sessions\**\rollout-*.jsonl` | `.codex\session_index.jsonl`(대화 이름), `codex app-server`의 `model/list`(모델 목록) |
| Antigravity | `%USERPROFILE%\.gemini\antigravity-cli\brain\<대화 id>\` | `.gemini\antigravity-cli\settings.json`(미리 허용 규칙, 크레딧 설정), `.gemini\config\config.json` |

Antigravity 세션은 회사 앱의 세션 파일을 훑지 않습니다. 이 창이 돌린 대화(사용량 기록과 폴더별 마지막 세션) 가운데 `brain` 폴더에 아직 남아 있는 것만 목록에 올립니다.

## 주소 목록

화면 경로입니다. 화면 안의 배치는 [screens.md](screens.md)에 있습니다.

| 경로 | 화면 |
|---|---|
| `/` | 대화창 |
| `/login` | 다른 기기에서 들어올 때의 비밀번호 화면 |
| `/versions` | 작업 기록 |
| `/backup` | 자동 백업·암호 금고. [백업 관리 권한](backup.md)은 PC 서버와 NAS 조정 서버에서 다릅니다. |
| `/cluster` | 다기기 클러스터·프로젝트 등록 |
| `/versions/studio` | 에이전트 작업공간. 기본으로 닫혀 있어 404를 돌려줍니다(`WORK_STUDIO_UI=1`이면 열림) |
| `/work-git/<저장소>` | git Smart HTTP ([cluster.md](cluster.md#git-smart-http와-webdav)) |
| `/work-mount/<토큰>/` | WebDAV ([cluster.md](cluster.md#git-smart-http와-webdav)) |

API 묶음입니다(전부 나열하지 않았습니다).

| 묶음 | 예 | 하는 일 |
|---|---|---|
| 실시간·조회 | `/api/events`, `/api/entries`, `/api/sessions`, `/api/meta`, `/api/steps`, `/api/files`, `/api/diff`, `/api/usage`, `/api/turns`, `/api/child-session-log`, `/api/context-usage`, `/api/file`, `/api/file/raw` | SSE, 공유 기록, 대화 목록, 서버 정보, 작업 과정, 바뀐 파일, 차이, 사용량, 턴 컨텍스트, 보조 세션 작업 로그, 컨텍스트 사용률, 옆 패널의 파일 하나 |
| 턴 실행 | `/api/send`, `/api/stop`, `/api/preempt`, `/api/relay`, `/api/fork`, `/api/team*`, `/api/debate*`, `/api/review`, `/api/schedule*`, `/api/digest*`, `/api/summarize` | 보내기, 멈추기, 전환, 전달, 포크, 팀, 토론, 자동 검토, 예약, 요약 |
| 승인 | `/api/approval/ask`, `/api/approval/decide`, `/api/approval/list` | 카드 열기, 답하기, 목록 |
| 대화 관리 | `/api/reset`, `/api/name`, `/api/flag`, `/api/role`, `/api/link`, `/api/split-sends`, `/api/conv-project`, `/api/export`, `/api/open`, `/api/delete`, `/api/deleted` | 새 대화(폴더의 마지막 세션 잊기), 이름, 고정·숨김, 역할, 대화 합치기·떼기, 프로젝트 지정, 내보내기, 세션을 터미널이나 앱에서 열기(이 PC에서만), 대화 삭제, 그 세션의 대화가 지워졌는지(작업 기록 화면이 씀) |
| 설정 | `/api/setting`, `/api/instructions`, `/api/projects`, `/api/project-folder` | 설정, 고정 지시문, 프로젝트 등록부 |
| 옆 패널 터미널 | `GET /api/terms[?conv=]`, `GET /api/term?id=`, `POST /api/term/open`·`input`·`resize`·`kill`·`done`·`close` | 터미널 목록과 기능 상태, 기억한 출력, 열기·입력·크기·끝내기·「입력 끝」·닫기. POST는 이 PC의 창(또는 ⚙에서 허용한 기기)만 |
| 옆 패널 브라우저 | `GET /api/browser/tabs`, `GET /api/browser/stream?tab=`·`frame?tab=`, `POST /api/browser/open`·`nav`·`input`·`resize`·`close`·`dialog`·`continue`·`copy` | 탭 목록, 화면 그림(JPEG 스트림·한 장), 주소 열기, 뒤로·앞으로·새로 고침, 클릭·키, 크기, 닫기, 페이지 질문에 답하기, 「계속」, 고른 글 복사. POST는 이 PC의 창(또는 ⚙에서 허용한 기기)만 |
| [Chrome 탭 연결](side-pane.md#chrome-탭-연결) | `GET /api/browser/chrome-extension.zip`, `POST /api/browser/chrome-account`, `chrome-pair`, `chrome-status`, `chrome-close` | 설치 파일은 지정된 확장 파일만 포함합니다. 로그인한 ACC 탭이 연결과 명령 수신, 실행 전 확인, 응답, 종료를 처리합니다. 서버는 로그인 세션과 대화, 일시적인 연결 키를 확인합니다. 상태에는 키가 없습니다. 서버 PC용 코드는 임시 루프백의 `/tab`에서 한 번만 사용합니다 |
| [Gemini Web](side-pane.md#gemini-web) | `POST /api/gemini-web` | 로그인과 대화 확인, 개별·계정 연결과 대기열, 맥락 미리보기, 전송 전 재확인, 작업 승인과 결과 공유, 취소, 직접 기록, 확장 다운로드를 처리합니다. 승인된 협업만 CLI 작업을 만듭니다 |
| 모델 전용 | `/api/agent/*` | MCP 서버가 부르는 창 도구(옆 패널의 `terminal`·`browser` 포함) |
| 작업 기록 | `/api/work-versions/*` | 작업 기록, 프로젝트 등록, 백업, 자동 푸시 상태, 금고 상태 |
| 클러스터 | `/api/cluster/status`, `/api/cluster/dispatch`, `/api/cluster/fanout`, `/api/cluster/dispatch-agent`, 워커용 `register`·`heartbeat`·`poll`·`stream`·`approval`·`complete`·`unregister` | [cluster.md](cluster.md) |
| 접속 | `/api/login`, `/api/logout`, `/api/auth/*`, `/api/token/rotate` | [security.md](security.md) |
| 스냅샷 | `/api/snapshot`, `/api/snapshots`, `/api/restore`, `/api/gitinit` | 예전 방식의 턴 전 git 스냅샷과 되돌리기 |
| 첨부 | `/api/upload/start`, `/api/upload/chunk`, `/api/upload/list`, `/api/upload/cancel` | 전송 시작, 조각 저장, 목록 전송, 취소. 기존 창은 `/api/upload`를 씁니다. |
| 운영 | `GET /api/reload`, `POST /api/reload`, `POST /api/reload/window`, `/api/restart` | 무중단 적용·화면만 적용과 상태 확인, 서버 다시 시작. [operations.md](operations.md) |

몇 가지 조회 API의 모양:

- `GET /api/steps?session=<세션>`: 그 대화(같은 대화의 모든 세션)의 끝난 턴 작업 과정 전체. 이 창에서 보낸 턴만 있습니다.
  - 작업 기록 화면은 `history=1&view=timeline`으로 각 턴의 전체 단계 수와 조회에 쓸 `stepRef`를 받습니다. 단계 목록은 접혀 있는 동안 내려받지 않습니다.
  - `view=turn`에 `stepRef`의 값과 `offset`(0부터 시작)·`limit`(1~100)을 보내면 지정한 범위만 반환합니다. 작업 기록 접근 권한이 있을 때 `tools=1`은 해당 범위의 도구 입력과 결과를 함께 가져옵니다. `whole=1&limit=1`은 한 단계의 긴 출력을 엽니다. 범위 없이 한 턴을 요청하면 예전과 같이 그 턴의 화면용 목록을 모두 받습니다.
  - `view=summary`: 턴마다 세션, 끝 시각, 작업 번호, 걸린 시간, 단계 수만 줍니다. 중지·실패한 턴에는 `ok: false`, `end`, `error`, `request`, `text`, `started`, `agent`가 더 붙어, 화면이 새로고침 뒤 그 카드를 다시 그립니다.
  - `view=turn&ts=<끝 시각>&job=<작업 번호>`: 턴 하나의 단계 목록.
  - `view=ended&sessions=a,b,…&since=<ISO 시각>`: 여러 세션(300개까지)의 중지·실패한 턴만 한 번에 줍니다. 전체 보기가 보이는 모든 대화의 끝난 카드를 요청 하나로 가져올 때 씁니다.
- `GET /api/context-usage?root=<대화>`: `{root, resetTokens, models: [{agent, session, model, used, window, percent, estimated, windowSource, at, running}]}`. 회사마다 한 줄이고, `resetTokens`는 새 세션 기준(0이면 끔), `used`가 `null`이면 아직 값이 없습니다. 계산은 [settings.md](settings.md#2-2-컨텍스트-사용률)에 있습니다.
- `GET /api/file?conv=<대화>&path=<파일>[&cwd=…][&reveal=1]`과 `GET /api/file/raw`: 옆 패널이 파일 하나를 읽는 길입니다. 답은 `kind`가 `text`·`image`·`binary`인 JSON이고, 거절하면 `code`가 `bad`·`missing`·`folder`·`outside`·`blocked`·`secret`·`cross-site` 중 하나입니다. 범위와 거절 규칙은 [security.md](security.md#옆-패널의-파일-보기)에 있습니다.
- `GET /api/meta`의 `terminal`: `{on, provider, canInput, remoteInput, max}`. `on`은 터미널 기능이 켜졌는지, `provider`는 `node-pty`·`codex`, `canInput`은 이 창이 입력할 수 있는지(이 PC의 창이거나 ⚙에서 허용), `max`는 동시에 돌 수 있는 수(8)입니다. `GET /api/terms`는 같은 값에 `terms`(터미널마다 `id`, `kind`(`shell`·`run`·`exec`), `by`, `conv`, `cwd`, `title`, `command`, `status`, `exitCode`, `ask` 등)를 더해 줍니다.
- `GET /api/meta`의 `browser`: `{available, name, control, remote}`. `available`은 Chrome·Chromium이 있는지, `name`은 기본으로 `Chrome`·`Chromium`, `control`은 이 창이 조작할 수 있는지, `remote`는 ⚙ 「다른 기기에서 브라우저 조작 허용」이 켜졌는지입니다.

로컬에서 직접 부를 때 지켜야 할 것:

- `Origin` 헤더가 있으면 `Host`와 같은 출처여야 합니다. 다르면 403입니다.
- POST에는 `X-Agent-Chat: 1` 헤더가 있어야 합니다. 없으면 403입니다(로그인 POST 등 몇 개는 예외지만 화면은 모두 붙여 보냅니다).
- 이 PC(127.0.0.1)에서 `localhost` 같은 이름으로 온 요청은 로그인이 필요 없습니다. 전달 헤더(`X-Forwarded-For` 등)가 붙었거나 터널 포트로 들어온 요청은 이 PC로 보지 않습니다([security.md](security.md#누가-로그인-없이-여는지)). 다른 기기는 `agentchat` 쿠키가 있어야 합니다.
- 워커용 클러스터 API와 `/work-git/`은 이 PC가 아니면 `X-Cluster-Token` 헤더(또는 `Authorization: Bearer`)가 필요합니다.

```bash
# 예: 대화 목록 보기 (GET은 헤더 없이 됩니다)
curl http://127.0.0.1:47862/api/sessions

# 예: 보내기 (POST는 X-Agent-Chat 헤더가 필요합니다. cwd는 실제로 있는 폴더여야 합니다)
curl -X POST http://127.0.0.1:47862/api/send \
     -H 'Content-Type: application/json' -H 'X-Agent-Chat: 1' \
     -d '{"agent":"claude","text":"안녕","cwd":"C:/work","mode":"readonly"}'
```

## 실행 방식별 구조 차이

포트는 실행 인수의 숫자 → `PORT` 환경 변수 → 47862 순으로 정합니다. 실행 인수와 설정 파일 전체는 [settings-env.md](settings-env.md)에 있습니다.

| 실행 방식 | 명령 | 무엇이 어디서 도는가 |
|---|---|---|
| 기본(PC 한 대) | `npm start` 또는 `node bin/server.js [포트] [--lan] [--proxy]` | 서버와 CLI가 이 PC에서 돕니다. 기록·상태·작업 기록 DB가 모두 `<프로그램 폴더>/handoff` 아래에 생깁니다. 기본은 127.0.0.1에만 엽니다 |
| PC + 로컬 디스크 + NAS | `npm run start:pc` (`bin/option-a.js`) | 서버와 CLI는 이 PC. 기록·상태·작업 기록 DB는 로컬 디스크 `%LOCALAPPDATA%\agentchat-vcs-local`(`AGENTCHAT_LOCAL_DATA`로 변경). `AGENTCHAT_NAS_ROOT`가 가리키는 폴더가 있으면 자료(`data/materials`)와 NAS 카탈로그(`data/nas-catalog`)를 거기 두고 `<NAS>/backups`를 추가 백업 위치로 잡습니다. 항상 `--lan --proxy`로 열고 기본 포트는 47862입니다 |
| 같은 구성을 기본 서버에 덧씌우기 | `<프로그램 폴더>/option-a.local.json` | 기본 서버가 시작할 때 이 파일의 `env` 값을 읽어, 아직 정해지지 않은 환경 변수만 채웁니다. 경로는 직접 적어야 합니다 |
| NAS Docker + PC 워커 | NAS: `deploy/docker-compose.yml`, PC: `npm run worker` | NAS 컨테이너가 서버(조정 서버)를 돌리고 모든 기록을 NAS에 둡니다. 컨테이너 안에는 CLI가 없으므로 대화 턴은 연결된 PC 워커가 실행합니다. [cluster.md](cluster.md)에 있습니다 |
| 격리 시험판 | `npm run lab` (`bin/lab.js`) | `<프로그램 폴더>/lab-data/`에 따로 기록하고, 다른 세션 목록을 가져오지 않습니다(`WORK_ISOLATE_IMPORTS=1`). 127.0.0.1:47862 고정. 첫 실행 때 시험용 `projects/demo`(일부러 틀린 `sum.js`와 `test.js`)를 만듭니다. CLI 로그인은 평소 계정을 그대로 씁니다 |

옛 README가 쓰던 `live-view.js`(루트), `start-option-a.js`, `start-lab.js`, `start-worker.js`, `nas-deploy/`는 지금 각각 `src/server/live-view.js`(`bin/server.js`), `bin/option-a.js`, `bin/lab.js`, `bin/worker.js`, `deploy/`입니다. 그 밖의 실행 파일 `bin/backup.js`, `bin/ops-health.js`, `bin/gateway.js`는 [operations.md](operations.md)를 보세요.

```mermaid
flowchart TB
    subgraph A["기본 · PC 한 대"]
      A1["서버 + CLI"] --- A2["프로그램 폴더/handoff"]
    end
    subgraph B["PC + 로컬 디스크 + NAS"]
      B1["서버 + CLI"] --- B2["로컬 디스크<br/>기록·상태·DB"]
      B1 -. "있으면" .- B3["NAS<br/>자료·카탈로그·추가 백업"]
    end
    subgraph C["NAS Docker + PC 워커"]
      C1["NAS 컨테이너<br/>조정 서버·모든 기록"] -- "작업 배정" --> C2["PC 워커<br/>CLI 실행"]
      C2 -- "실시간 줄·결과" --> C1
    end
```

## 심화 설계 문서

- [design/work-versions.md](design/work-versions.md) — 작업 기록의 설계와 시나리오
- [design/context-versions.md](design/context-versions.md) — 턴 컨텍스트, 목차, 이어받은 맥락 묶음
- [design/records-by-conversation.md](design/records-by-conversation.md) — 대화별 기록과 프로젝트 등록부

## 관련 문서

- [getting-started.md](getting-started.md) — 설치, 훅 등록, 첫 실행
- [screens.md](screens.md) — 화면 안내
- [features.md](features.md) — 기능 목록
- [permissions.md](permissions.md) — 권한 모드와 승인 카드
- [mcp.md](mcp.md), [agent-tools.md](agent-tools.md) — MCP 구성과 창 도구
- [version-control.md](version-control.md) — 작업 기록
- [projects.md](projects.md) — 프로젝트 등록과 자동 푸시
- [backup.md](backup.md) — 자동 백업
- [settings.md](settings.md), [settings-env.md](settings-env.md) — 설정과 환경 변수
- [security.md](security.md) — 로그인과 외부 접속
- [cluster.md](cluster.md) — 다기기 클러스터와 NAS Docker
- [operations.md](operations.md) — 운영과 문제 해결

## 근거 코드

### 서버 시작과 재시작

- `src/server/live-view.js` — 환경 설정과 경로, 서비스 연결, 서버 시작
- `src/server/launch-guard.js` — Node 버전 확인, API 과금 환경변수 지우기
- `src/server/server-listeners.js` — `listenAddress`, `proxyOptions`, `startListeners`, `whenPortFree`
- `src/server/server-timers.js` — `startLogRotation`, `startWindowPings`, `scheduleSnapshotCleanup`, `startClaudeLimits`, `claudeTiming`, `repeatAfter`, `primeAntigravity`, `startScheduleChecks`, `schedulePendingCleanup`
- `src/server/restart-guard.js` — `createRestartGuard`, `holdWork`, `later`, `busyReason`, `restartBlocker`, `scheduleExit`, `CHECKED_MODULES`
- `src/server/live-reload.js` — `createLiveReload`, `readCandidate`, `checkedLoader`, `privateLoader`, `apply`, `applyWindow`, `status`
- `src/server/window-http.js` — `createWindowHttp`, `createHandler`, `handle`, `sameOrigin`, `json`, `readBody`, `isRestarting`, `restart`, `languageScript`
- `src/server/window-status.js` — `createWindowEvents`, `broadcast`, `ping`, `connect`, `createWindowStatus`, `meta`, `folderList`, `replay`
- `src/server/page-assets.js` — `createPageAssets`, `pageAssets`, `themeVars`, `i18nScript`, `pageBuild`, `invalidatePageBuild`
- `src/server/chat-page.js` — `loadChatPage`
- `src/server/i18n.js` — `setLang`, `current`, `T`

### 접속과 도구 권한

- `src/server/request-trust.js` — `createRequestTrust`, `loopbackHost`, `isLoopbackAddr`
- `src/server/window-access.js` — `createWindowAccess`, `authed`, `guest`, `loginOk`, `changePassword`, `recoveryCode`, `logoutAll`
- `src/server/login-limit.js` — `createLoginLimiter`, `addressKey`
- `src/server/token-files.js` — `settle`, `legacyDirFor`
- `src/server/approvals.js` — `createApprovals`, `askTool`, `approvalAsk`, `approvalSummary`, `approvalDecide`, `pendingApprovals`, `approvalsOf`, `codexAllowed`, `codexAllow`, `revokeCodex`, `forgetCodexSessions`
- `src/server/agent-routes.js` — `createAgentRoutes`, `settingsToolOn`, `keyOk`, `requestApproval`, `decideApproval`, `agent`, `send`, `leadOnly`, `ownJob`
- `src/server/agent-settings.js` — `createAgentSettings`
- `src/server/window-settings.js` — `createWindowSettings`, `applySetting`, `applyDefaults`, `codexEffortModel`, `supportsPersistent`, `defaultCwd`, `turnTimeoutMs`

### 대화와 모델 간 협업

- `src/server/session-state.js` — `createSessionState`, `readSessions`, `saveSessions`, `norm`, `skey`, `rootOf`, `membersOf`
- `src/server/shared-log.js` — `createSharedLog`, `refresh`, `rebuild`, `isDeleted`, `rotateIfNeeded`
- `src/server/conversations.js` — `createConversations`, `allSessions`, `conversationList`, `findConversation`, `readHead`, `readTail`, `stripContext`
- `src/server/conversation-routes.js` — `createConversationRoutes`, `instructions`, `settings`, `open`, `flags`, `rename`, `remove`, `batches`, `link`, `reset`
- `src/server/conversation-messaging.js` — `createConversationMessaging`, `resolveConversation`, `attachToConversation`, `jobRoot`, `relayTurn`, `quoteRecent`, `noteEntry`
- `src/server/conversation-batches.js` — `sendBatch`, `sharedConversationOf`, `splitSends`, `linkConversations`, `mergeNote`
- `src/server/conversation-helpers.js` — `createConversationHelpers`, `askHaiku`, `maybeAutoName`, `summarize`
- `src/server/conversation-purge.js` — `createConversationPurge`, `convBusyReason`, `convReferences`, `deleteConversation`, `markDeleted`, `purgePending`, `purgeDeleted`
- `src/server/conversation-delete.js` — `guardedRewrite`, `covered`, `attachmentPaths`, `insideDir`
- `src/server/open-session.js` — `createOpenSession`
- `src/server/agent-messages.js` — `createMessenger`, `post`, `reply`, `wait`
- `src/server/claude-inbox.js` — `createClaudeInbox`
- `src/server/collaboration-routes.js` — `createCollaborationRoutes`, `listSchedules`, `saveSchedule`, `digestNow`, `listTeams`, `team`, `runTeam`, `debate`
- `src/server/debates.js` — `createDebates`, `debatePrompt`, `debateToolPrompt`, `startDebate`, `nextDebateTurn`, `finishDebate`, `stopDebate`
- `src/server/teams.js` — `createTeams`, `teamMemberJob`, `teamTotal`, `startTeamRun`, `teamPipelineStep`, `teamMerge`, `finishTeam`, `stopTeam`
- `src/server/auto-review.js` — `reviewDefault`, `maybeAutoReview`
- `src/server/schedules.js` — `createSchedules`, `missedGraceMs`, `lastDue`, `nextDue`, `runSchedule`, `runDigest`, `digestList`, `tickSchedules`

### 모델 선택, 사용량과 한도

- `src/server/model-choices.js` — `createModelChoices`, `asAgent`, `asMode`, `other`, `othersOf`, `NAME`, `AGENTS`, `MODES`, `EFFORT_RE`
- `src/server/model-catalog.js` — `createModelCatalog`
- `src/server/codex-models.js` — `createCodexModelList`, `queryCodexModels`
- `src/server/claude-cli.js` — `createClaudeCli`, `claudeModelName`, `claudeModelList`, `claudeNoteModel`, `claudeProbe`, `claudeUpdate`, `claudeCliState`
- `src/server/agy-cli.js` — `createAgyCli`, `agyModels`, `noteAgySessionModels`, `agyLimitsRefresh`, `parseAgyUsage`
- `src/server/usage-log.js` — `createUsageLog`, `readUsageLog`, `getUsageLog`, `recordUsage`, `codexModelOf`
- `src/server/usage.js` — `createUsage`, `claudeUsage`, `codexUsage`, `agyUsage`, `claudeTurnCosts`, `apiEquivalent`, `usageReport`, `kstDay`, `apiRates`, `claudeRates`
- `src/server/subscription-limits.js` — `createSubscriptionLimits`, `noteLimits`, `limitView`, `limitLine`, `windowsFor`, `availability`, `modelsSummary`
- `src/server/claude-limits.js` — `createClaudeLimits`, `normalizeClaudeLimits`, `claudeLimitsRefresh`, `claudeLimitState`
- `src/server/codex-limits.js` — `createCodexLimits`, `noteCodexLive`, `codexLimitsFromRollouts`

### 턴 실행과 모델 프로세스

- `src/server/job-routes.js` — `createUploads`, `validAttachment`, `createJobRoutes`, `send`, `lastFolder`, `preempt`, `stop`, `status`, `relay`, `fork`
- `src/server/job-queue.js` — `createJobQueue`, `sameConversation`, `blockedBy`, `enqueue`, `queuedView`, `pump`, `preemptTargets`, `preemptJob`
- `src/server/prompts.js` — `createPrompts`, `composePrompt`, `composeBody`, `instructionsFor`, `roleFor`, `transcriptOf`, `TOOLS_HEAD`, `toolsHeadVer`, `byLang`
- `src/server/turn-runner.js` — `createTurnNotes`, `preStartNote`, `flushPreNotes`, `createTurnRunner`, `startJob`, `startEvent`, `launch`
- `src/server/agent-command.js` — `createAgentCommand`, `buildCommand`, `toolEnv`, `codexToolArgs`, `agyMcpServers`
- `src/server/cli-runtime.js` — `createCliRuntime`, `firstExisting`, `helperDir`, `spawnModel`, `cleanChildEnv`, `cleanChildOverrides`, `jobKey`
- `src/server/cli-command.js` — `cliCommand`
- `src/server/cli-process.js` — `createCliProcess`, `startCliProcess`, `finishOnClose`
- `src/server/cli-events.js` — `createCliRecords`, `versionToolResult`, `markCompaction`, `createCliEvents`, `handleLine`, `claudeFinal`, `codexTool`, `toolSummary`
- `src/server/kill-tree.js` — `killTree`, `treeKillOn`
- `src/server/agy-acp.js` — `createAgyPolicy`, `agyPrintFor`, `agyCreditsOn`, `createAgyAcp`, `startAgyAcp`, `agyPermission`, `agyUpdate`
- `src/server/codex-adapter.js` — `createCodexAdapter`, `spawnEnv`, `onSession`, `onTool`, `cancelAsk`
- `src/server/codex-appserver.js` — Codex app-server 실행, 권한 정책, `turn/steer`
- `src/server/remote-turn.js` — `createRemoteTurn`, `shouldUseWorker`, `runRemoteTurn`, `withHistory`, `receiveBranch`, `appendMessages`
- `src/server/cluster-routes.js` — `createClusterRoutes`, `matchWorker`, `worker`, `answerApproval`, `matchWindow`, `manage`
- `src/server/turn-completion.js` — `createTurnCompletion`, `finishJob`, `rememberSession`, `finishVersions`, `finishContext`, `updateSnapshot`, `completedVersions`
- `src/server/turn-end.js` — `turnEnd`, `END_KINDS`

### 작업 기록과 컨텍스트

- `src/server/history-routes.js` — `createHistoryRoutes`, `entries`, `childLog`, `snapshots`, `steps`, `history`, `diff`, `gitDiff`, `exportMarkdown`, `summarizeConversation`
- `src/server/turn-recording.js` — `createTurnRecording`, `beginTurnRecords`, `workflowFor`, `configFor`, `cliVersion`, `addAdapterFiles`, `recoveryFor`, `captureBaselines`
- `src/server/turn-steps.js` — `createTurnSteps`, `stepAdd`, `stepText`, `stepEnd`, `subStepSync`, `claudeStepOf`, `genericStepOf`, `recordTurnSteps`, `turnStepsFor`
- `src/server/turn-step-store.js` — `createTurnStepStore`
- `src/server/turn-files.js` — `createTurnFiles`, `captureTouchedBefore`, `rememberToolFile`, `finishToolFile`, `addFile`, `recordTurnFiles`, `turnFilesFor`
- `src/server/claude-subagents.js` — Claude 하위 에이전트: 스트림 이벤트로 단계 묶기, 본 대화 밖 사용량, `subagents\` 기록 읽기
- `src/server/codex-child-sessions.js` — 보조 세션 알아보기와 작업 로그 읽기
- `src/server/context-usage.js` — `createContextUsage`, `agyEstimate`
- `src/server/context-monitor.js` — `createContextMonitor`, `ctxLive`, `ctxCodex`, `ctxFinish`, `claudeCtxProbe`, `ctxView`
- `src/server/context-continuation.js` — `tcToolOn`, `contextResetLimit`, `maybeStartFresh`, `prepareCross`, `turnQuery`

### 프로젝트, 버전과 복원

- `src/server/project-routes.js` — `createProjectRoutes`, `listProjects`, `realGroup`, `assignConversation`, `createFolder`, `updateProject`, `snapshot`, `restore`, `gitInit`
- `src/server/project-records.js` — `openProjectRegistry`, `createProjectRecords`, `resolveProject`, `projEnv`, `linkSession`, `convProjectOf`, `scheduleHookMap`, `writeHookMapNow`, `startProjectRecords`
- `src/server/work-stores.js` — `openWorkStores`, `workFolders`, `openTurnContext`, `shouldVersion`, `autoExcludes`, `checkStudioProjects`
- `src/server/work-branch.js` — `createWorkBranch`
- `src/server/version-routes.js` — `createVersionRoutes`, `match`, `backupPage`, `backup`, `context`, `record`, `studio`, `workflow`, `evaluate`
- `src/server/snapshot-git.js` — `createSnapshotGit`, `git`, `snapshotsOn`, `activeJobs`
- `src/server/snapshots.js` — `createSnapshots`, `takeSnapshot`, `restoreSnapshot`, `pruneSnapshots`, 스냅샷 목록과 기록 저장

### 옆 패널

- `src/server/file-scope.js` — `createFileScope`, `scope`, `never`, `vaultFiles`
- `src/server/file-view.js` — `createFileView`, `secretName`, `decodeText`
- `src/server/terminals.js` — `createTerminals`, `pickProvider`, `shellEnv`
- `src/server/browser-pane.js` — `createBrowserPane`, `findBrowser`, `checkUrl`
- `src/server/chrome-tab.js`, `chrome-channel.js`, `chrome-extension-zip.js`, `chrome-extension/` — 대화별 Chrome 탭 연결, 로그인 확인, 확장 다운로드와 허용 관리
- `chrome-extension/worker.js`가 연결별로 `tab-session.js`와 `gemini-session.js`를 실행합니다. `popup.js`는 도구 모음 아이콘 아래에 현재 상태를 보여 줍니다. 팝업을 닫아도 연결은 유지되고 대기 중인 요청만 숫자로 셉니다. 승인할 때 연결과 요청의 식별자를 모두 확인합니다.
- `src/server/gemini-web.js`, `src/server/gemini-tools.js`, `web/gemini-web.js`, `chrome-extension/gemini*.js`에서 대화별 전달과 복원, 요청마다 다른 식별자로 작업 검증, 결과 공유와 기록을 처리합니다. 자동 승인 설정은 연결한 확장 팝업에서만 바꿉니다. HTTPS 로그인에서 사용자가 질문하거나 결과를 공유할 때의 허용 상태를 전달 직전에 다시 확인합니다. 허용을 껐다 켜도 예전 대기 요청에는 적용하지 않습니다. `ask_gemini_web`은 같은 대화의 계정 연결에서 항상 한 건씩 확인합니다.

### 함께 쓰는 파일

- `src/studio/ops/turn-context.js` — `deleteTurns`로 삭제 표시 시각까지의 턴 기록 정리
- `hooks/handoff.js`, `hooks/handoff-agy.js`, `hooks/handoff-project.js`, `hooks/agentchat-mcp.js`, `hooks/approval-mcp.js`
- `src/versions/work-versions.js` — DB 파일 이름, 자동 푸시 예약
- `src/backup/backup-automatic.js` — 백업 트리거와 대기열
- `src/auth/secret-vault.js` — 금고와 마스터 키 위치
- `bin/server.js`, `bin/option-a.js`, `bin/lab.js`, `bin/worker.js`, `deploy/start-nas.js`, `package.json`
- `web/chat.html`, `web/chat-ui.js` — 보내기 본문, 조회 주기, 브라우저 저장값
