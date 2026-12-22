# 다기기 클러스터와 NAS Docker

[English](../en/cluster.md) | **한국어**

> 기준: 2026-12-11 · 1.5.0

클러스터는 다른 PC나 노트북을 "워커"로 연결해 서버가 그 기기에서 작업을 돌리게 하는 기능입니다. 주된 쓰임은 NAS에서 Docker로 서버를 24시간 돌리고, 실제 모델 실행은 켜져 있는 PC 워커에 맡기는 구성입니다. PC 한 대에서 쓰는 경우에는 필요 없습니다.

**새로 설치하거나 운영 중인 PC 서버를 이전할 때**는 [NAS 중앙 서버 설정과 롤백](nas-central.md)을 먼저 확인하세요. 아래의 실행 시간 제한과 워커 미접속 처리, 기존 배포 명령은 기본 클러스터 구성에 해당합니다. 새 구성에서는 NAS가 요청을 보관하고 실행할 PC를 기다립니다.

## 목차

- [클러스터가 하는 일](#클러스터가-하는-일)
- [조정 서버의 동작](#조정-서버의-동작)
- [/cluster 화면](#cluster-화면)
- [워커 연결하기](#워커-연결하기)
- [작업을 보내고 결과를 받는 방식](#작업을-보내고-결과를-받는-방식)
- [NAS Docker 구성](#nas-docker-구성)
- [Git Smart HTTP와 WebDAV](#git-smart-http와-webdav)
- [확인된 것과 확인하지 못한 것](#확인된-것과-확인하지-못한-것)
- [관련 문서](#관련-문서)
- [근거 코드](#근거-코드)

## 클러스터가 하는 일

구성 요소는 둘입니다.

- **조정 서버(coordinator)**: 워커를 등록받고 작업을 나눠 주는 쪽입니다. 따로 띄우는 프로그램이 아니라, 모든 AgentChat 서버(`src/server/live-view.js`)가 안에 하나씩 갖고 있습니다(`src/cluster/cluster-coordinator.js`). PC에서 띄운 서버의 역할 이름은 `coordinator`, NAS Docker에서 띄운 서버는 `nas-coordinator`입니다.
- **워커(worker)**: 다른 기기에서 `npm run worker`(`bin/worker.js`)로 띄우는 프로세스입니다. 조정 서버에 접속해 자기 기기에 설치된 CLI와 도구를 알리고, 받은 작업을 그 기기에서 실행한 뒤 결과를 돌려보냅니다(`src/cluster/worker-agent.js`). 워커는 화면이 없습니다.

두 역할에 따라 쓰임이 다릅니다.

| 조정 서버 | 대화 턴 | 워커가 하는 일 |
|---|---|---|
| PC 서버(`coordinator`) | 항상 이 PC의 CLI로 실행합니다. 워커에 넘기지 않습니다 | `/cluster` 화면의 팬아웃 시험, 클러스터 API로 보낸 작업, 작업공간 워크플로에서 클러스터를 쓰라고 한 단계 |
| NAS 서버(`nas-coordinator`) | 컨테이너에 CLI가 없으므로 그 모델을 가진 온라인 워커에 자동으로 넘깁니다 | 위의 일에 더해 모든 대화 턴 |

PC 한 대로 쓰는 경우 워커를 띄울 이유가 없습니다. 서버는 워커가 없어도 똑같이 동작하고, `/cluster` 화면은 "아직 연결된 원격 워커 PC가 없습니다"만 보여 줍니다.

## 조정 서버의 동작

- **등록과 생존 확인.** 워커는 시작할 때 `POST /api/cluster/register`로 자기 정보(호스트 이름, OS, CPU 수, 메모리, Tailscale 주소, 설치된 CLI, 도구, 모델 목록, 동시 작업 한도)를 보냅니다. 그 뒤 10초마다 `heartbeat`를 보냅니다. 조정 서버는 45초 동안 소식이 없는 워커를 `offline`으로 바꿉니다.
- **작업 받아 가기.** 워커는 `POST /api/cluster/poll`로 "내 몫의 작업이 있나"를 묻고, 없으면 조정 서버가 그 요청을 잡아 둔 채 기다립니다(롱폴링, 워커 기본 8초, 서버가 0.5~30초로 제한). 그사이 작업이 배정되면 바로 답합니다. 워커가 조정 서버로 연결을 여는 방식이므로 조정 서버가 워커 쪽으로 접속할 필요는 없습니다.
- **배정 규칙(`pickWorker`).** 온라인이고, 동시 작업 한도에 여유가 있고, 지정한 워커(`targetWorker`)가 있으면 그 워커이고, 필요한 모델(`requireAgent`)과 도구(`requireTools`)를 가진 워커만 후보입니다. 후보 중 부하 비율(실행 중 작업 수 ÷ 한도, 한도가 없으면 ÷ CPU 수)이 가장 낮은 워커, 같으면 "CPU 수 × 1000 + 여유 메모리(MiB)"가 큰 워커를 고릅니다.
- **끊긴 워커의 작업.** 워커가 정상 종료하며 `unregister`를 보내면 그 워커에 배정됐거나 실행 중이던 작업을 다시 대기로 돌립니다. 소식이 끊겨 `offline`이 된 경우에는 아직 받아 가지 않은(배정만 된) 작업은 대기로 돌리고, 이미 실행 중이던 작업은 두 번 돌지 않도록 바로 실패로 끝내 기다리던 쪽에 알립니다(1.5.0부터. 그 전에는 실행 중 상태로 남았습니다). 작업 완료는 그 작업을 배정받은 워커만, 한 번만 보고할 수 있습니다.
- **기록.** 워커와 작업 목록은 서버 메모리에만 있습니다. 서버를 다시 시작하면 비고, 워커가 자동으로 다시 등록합니다. 화면에는 최근 작업 50건까지 보입니다.
- **토큰.** 다른 기기의 워커가 부르는 API(`register`·`heartbeat`·`unregister`·`poll`·`complete`·`stream`·`approval`)와 `/work-git/`은 `X-Cluster-Token` 헤더(또는 `Authorization: Bearer`)가 조정 서버의 토큰과 같아야 합니다. 같은 PC(127.0.0.1)에서 온 요청은 토큰 없이 받습니다. 조정 서버의 토큰은 다음과 같이 정해집니다.
  - PC 서버: 시작할 때 환경 변수 `CLUSTER_TOKEN`이 있으면 그 값, 없으면 **시작할 때마다 새로 만든 임의 값**입니다. 이 임의 값은 어디에도 저장하거나 보여 주지 않습니다. 그래서 다른 기기의 워커를 PC 서버에 붙이려면 서버를 띄울 때 `CLUSTER_TOKEN`을 정해 두어야 합니다(코드로 본 결과).
  - NAS 서버: `deploy/start-nas.js`가 금고에서 `cluster.token`을 읽고, 없으면 한 번 만들어 금고에 저장합니다. 컨테이너를 다시 시작해도 같은 값입니다.

## /cluster 화면

대화창 머리글의 「도구 ▾」 → 「다기기 클러스터 · NAS · 프로젝트」, 또는 주소 `/cluster`로 엽니다. 이 PC에서 열었거나, 다른 기기라도 로그인했고 `WORK_ALLOW_REMOTE=1`(기본값)이면 열립니다. 아래 제목은 화면 글자 그대로입니다.

<p align="center">
  <img src="../images/ko/dark/cluster-overview.png" alt="/cluster 화면: 워커 한 대가 연결된 상태" width="100%">
</p>

*왼쪽은 코디네이터 상태·네이티브 엔진·Tailscale 피어, 본문은 워커 연결 명령과 연결된 워커 카드입니다. 호스트 이름과 주소는 시연용 값입니다. 각 부분의 설명은 [화면 안내](screens.md#다기기-클러스터)에 있습니다.*

**왼쪽 칸**

- **코디네이터 상태**: 이 서버의 호스트 이름과 역할(`coordinator` 또는 `nas-coordinator`), OS, CPU 코어 수, 여유 메모리, 그리고 "온라인 워커 N대 · 합산 CPU · 합산 여유 RAM"입니다.
- **네이티브 엔진**: 이 서버에서 찾은 실행 파일 목록입니다. 설치된 것은 `✓`와 버전, 없는 것은 `×`와 "미설치"로 표시합니다.
- **Tailscale 피어**: 이 서버에서 `tailscale status --json`을 읽어 자기 자신과 피어 목록(온라인 `●`, 오프라인 `○`)을 보여 줍니다. Tailscale CLI가 없으면 "Tailscale CLI 미설치"입니다.
- **새로고침** 버튼: 화면 전체를 다시 읽습니다. 화면은 저절로 갱신되지 않습니다.

**본문**

- **연결된 연산 워커 기기 (0 토큰 GUI)**
  - 맨 위 상자에 워커 연결 명령이 보입니다. 형태는 `node bin/worker.js --coordinator http://<주소>:<포트> --token <CLUSTER_TOKEN> --max-jobs 4`이고, 주소는 Tailscale 주소가 있으면 그것, 없으면 지금 화면을 연 주소입니다. 이 PC에서 연 창에서는 토큰 자리에 실제 토큰이 들어가고, 다른 기기에서 연 창에서는 `<CLUSTER_TOKEN>`이라는 글자로 나옵니다. 명령 아래 안내가 어느 쪽인지 알려 줍니다. `CLUSTER_TOKEN`을 정하지 않고 띄운 서버는 다시 시작할 때마다 토큰이 바뀐다고 안내합니다.
  - 그 아래에 워커 카드가 하나씩 나옵니다. "● 호스트 이름 (워커 id)", "OS · Tailscale 주소 · CPU · 여유 RAM · 활성 n/한도(0이면 무제한)", "모델 CLI: … · 도구: …"입니다.
  - 접힌 칸 **다기기 병렬 연산 팬아웃 시험 실행 (토큰 미소모)**: 실행 런타임(Node.js 또는 Python)을 고르고, 한 줄에 스크립트 하나씩 적은 뒤 **연결된 워커에 병렬 분산 실행**을 누르면 줄마다 작업 하나(`compute`)를 만들어 연결된 워커에 나눠 보냅니다. 모델을 부르지 않으므로 구독 사용량이 들지 않습니다. 결과 JSON이 아래 상자에 나오고 "분산 완료: 성공 수/전체 (사용 워커: …)"가 상태 줄에 뜹니다. 온라인 워커가 없으면 오류가 납니다.
- **GitHub 에이전트 전용 리스트(`AI-Agents`) · 토픽(`agent-managed`)**: 이 서버의 `gh` 로그인으로 GitHub 별표 리스트와 토픽을 관리합니다. 자세한 것은 [projects.md](projects.md)에 있습니다.
- **실제 프로젝트 등록 · 고유코드(project_id) · GitHub/NAS 연계**: 프로젝트 폴더를 작업 기록과 자동 푸시 대상으로 등록합니다. 자동 푸시와 공개 저장소 허용은 아래 등록 목록에서 프로젝트마다 켜고, 같은 줄에 마지막 자동 푸시 결과가 나옵니다. [projects.md](projects.md#7-자동-푸시)에 있습니다.

  <p align="center">
    <img src="../images/ko/dark/cluster-project-autopush.png" alt="/cluster 등록 목록의 프로젝트 줄: 자동 푸시 켜짐, 공개 저장소에도 푸시 허용, 금지어 칸, 마지막 자동 푸시 성공" width="100%">
  </p>

- **기존 프로젝트 정리 분석기 (읽기 전용 미리보기)**: 폴더를 읽기만 해서 코드, 분리할 자료, 옛 버전·중복 후보를 분류합니다. 설계는 [design/work-versions.md](design/work-versions.md)에 있습니다.
- **최근 분산 작업 이력**: 최근 작업 20건을 "[상태] 이름 · 워커 호스트 · 만든 시각"으로 보여 줍니다. 상태는 `queued`·`assigned`·`running`·`done`·`failed`입니다.

## 워커 연결하기

워커로 쓸 기기에는 이 저장소 사본과 Node.js 24 이상, 그리고 그 기기에서 돌릴 CLI(로그인까지)가 있어야 합니다. 워커는 시작할 때 `claude`·`codex`·`agy`와 `git`·`jj`·`dolt`·`gh`·`python`·`node`·`tailscale`을 PATH와 기본 설치 위치(프로그램 폴더의 `tools\bin` 포함)에서 찾아 조정 서버에 알립니다. Codex 모델 목록은 워커가 실행하는 CLI의 `model/list`로, Antigravity 모델 목록은 `agy models`로 읽어 보냅니다. 같은 Codex 모델을 여러 워커가 제공하면 지원 강도를 한 목록으로 보여 주고, 요청한 모델과 강도를 제공하는 워커에 우선 배정합니다.

```powershell
# 처음 한 번 — 방법 A: 토큰을 직접 줍니다
npm run worker -- --coordinator http://<조정 서버 주소>:47862 --token <클러스터 토큰> --max-jobs 3

# 처음 한 번 — 방법 B: NAS 공유 폴더의 금고에서 토큰을 읽습니다 (토큰을 복사하지 않음)
npm run worker -- --coordinator http://<NAS 주소>:47862 `
  --vault-state <NAS 공유>\…\data\handoff\state `
  --master-key <NAS 공유>\…\agentchat-secrets\master.key

# 두 번째부터
npm run worker
```

| 인수 | 뜻 |
|---|---|
| `--coordinator <주소>` | 조정 서버 주소. 환경 변수 `CLUSTER_COORDINATOR`로도 됩니다. 한 번 주면 설정 파일에 저장합니다 |
| `--token <값>` | 클러스터 토큰. 환경 변수 `CLUSTER_TOKEN`으로도 됩니다 |
| `--vault-state <폴더>`, `--master-key <파일>` | 토큰이 든 금고(조정 서버의 상태 폴더)와 그 마스터 키 |
| `--name <이름>` | 조정 서버에 보일 이름. 기본은 기기의 호스트 이름 |
| `--max-jobs <수>` | 동시에 받을 작업 수. `0` 또는 `unlimited`는 무제한(기본) |
| `--replace` | 이미 도는 워커가 있으면 끄고 새로 시작. 없으면 "already running"을 찍고 끝냅니다 |

토큰은 다음 순서로 찾습니다.

1. `--token` 또는 `CLUSTER_TOKEN`이 있으면 그 값을 쓰고, 이 기기의 로컬 금고에 암호화해 저장합니다.
2. 없으면 `--vault-state`의 금고에서 읽습니다(마스터 키는 `--master-key`). 읽은 값은 로컬 금고에도 암호화해 복사합니다. NAS 공유가 늦게 붙는 부팅 직후에도 다음 실행이 되게 하려는 것입니다.
3. 그래도 없으면 로컬 금고에서 읽습니다.

토큰 평문은 파일에 쓰지 않습니다. 워커가 쓰는 파일은 다음과 같습니다. 워커 폴더는 `AGENTCHAT_WORKER_HOME`, 없으면 `%LOCALAPPDATA%\agentchat-worker`입니다.

| 파일 | 내용 |
|---|---|
| `<워커 폴더>\config.json` | 조정 서버 주소, 이름, 동시 작업 수, 금고 경로(토큰 없음) |
| `<워커 폴더>\state\secrets.enc.json` | 로컬 금고(토큰 암호문) |
| `<워커 폴더>\agentchat-secrets\master.key` | 로컬 금고의 마스터 키(없으면 만듦) |
| `<워커 폴더>\worker.pid` | 중복 실행 막기 |
| `%TEMP%\agentchat-worker-ephemeral\` | 작업 폴더. 저장소를 받아 오는 작업은 이 안에 임시 폴더를 만들고 끝나면 지웁니다 |
| `AGENTCHAT_WORKER_LOG`로 정한 파일 | 정하면 로그를 이 파일에 덧붙입니다(2MB를 넘으면 비움) |

워커도 서버처럼 시작할 때 API 과금 환경변수(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY` 등)를 지워, 워커가 띄우는 CLI가 구독 대신 API 키로 과금되지 않게 합니다. `AGENTCHAT_ALLOW_API_KEYS=1`이면 그대로 둡니다([operations.md](operations.md#과금-주의)).

워커는 조정 서버가 꺼지거나 네트워크가 끊겨도 끝나지 않고 다시 연결을 시도합니다(1.5초에서 시작해 최대 5초 간격). 조정 서버가 다시 뜨면 자동으로 다시 등록합니다.

## 작업을 보내고 결과를 받는 방식

작업에는 두 종류가 있습니다.

- **`compute`**: 스크립트나 허용된 실행 파일을 돌립니다. `payload.script`와 `payload.runtime`(`node` 또는 `python`)을 주면 스크립트를 파일로 써서 실행하고, `payload.bin`과 `payload.args`를 주면 그 실행 파일을 돌립니다. 실행 파일은 `node`·`python`·`py`·`pytest`·`git`·`jj`·`dolt`만 허용합니다. 제한 시간은 기본 1분, 최대 5분입니다.
- **`agent`**: 그 기기의 CLI로 모델 턴 하나를 돌립니다.

작업을 만드는 길은 넷입니다.

1. **NAS 서버의 대화 턴(자동).** NAS 서버에서 보낸 턴은 컨테이너에 그 CLI가 없으면 `agent` 작업으로 바뀌어 워커에 갑니다. 그 모델을 가진 온라인 워커가 없으면 "현재 '…' 모델을 실행할 온라인 PC 워커가 연결되어 있지 않습니다"로 바로 실패합니다. 아래에 자세히 적습니다.
2. **화면의 팬아웃 시험.** `/cluster`의 팬아웃 칸이 `POST /api/cluster/fanout`을 부릅니다. 워커가 둘 이상이면 작업마다 워커를 돌아가며 지정해 고르게 나눕니다.
3. **API 직접 호출.** `POST /api/cluster/dispatch`(작업 하나, 기본은 끝날 때까지 기다림, 최대 5분)와 `POST /api/cluster/dispatch-agent`(모델 작업 하나)가 있습니다. `dispatch-agent`를 부르는 화면 버튼은 없습니다. 둘 다 `X-Agent-Chat: 1` 헤더가 필요합니다.
4. **작업공간 분기.** 분기 사본(작업공간)에서 도는 턴이나 워크플로 단계가 워커로 갈 때는 저장소 주소(`/work-git/…`)와 분기 이름을 함께 보냅니다. 이 경로는 아래 [Git Smart HTTP와 WebDAV](#git-smart-http와-webdav)를 보세요.

결과가 돌아오는 길은 다음과 같습니다.

- 워커는 작업이 끝나면 `POST /api/cluster/complete`로 성공 여부와 결과(표준 출력, 답, 바뀐 파일, 밀어 올린 분기)를 보냅니다.
- 실시간 표시가 필요한 모델 작업은 CLI 출력 줄을 모아 150ms마다(또는 10줄마다) `POST /api/cluster/stream`으로 보냅니다. 조정 서버는 이 줄을 이 PC에서 돌린 턴과 같은 해석기(`handleLine`)에 넣으므로, 화면에는 답 조각과 작업 과정이 똑같이 나타납니다. 워커에서 결과가 한 줄 도착하면 `deferFinish` 옵션에 따라 결과를 `job.remoteTerminal`에 보관합니다. 조정 서버는 워커 작업의 완료 보고를 받은 뒤 턴을 종료합니다. 이미 끝난 작업은 이후에 도착한 출력 줄을 무시합니다.
- 승인이 필요하면 워커가 `POST /api/cluster/approval`로 묻고, 조정 서버가 화면에 승인 카드를 띄운 뒤 답을 돌려줍니다. 워커는 승인을 묻기 전에 쌓인 출력 줄을 먼저 보내 순서를 맞춥니다.

**NAS 서버에서 대화 턴이 워커로 갈 때 달라지는 점**(코드로 본 결과):

- 워커에서는 세션을 이어 가지 않습니다. 조정 서버가 임의의 세션 번호를 매기고, 이어지는 턴이면 이 대화의 최근 기록(공유 기록 기준 12,000자 안)을 `[이전 대화 기록 — …]`으로 프롬프트 앞에 붙여 보냅니다.
- 워커의 CLI 실행에는 승인 다리만 붙고 창 도구(`agentchat`)는 붙지 않습니다. 그래서 워커에서 돈 턴은 `send_to_conversation`·`delegate` 같은 창 도구를 쓸 수 없습니다.
- 워커는 `AGENTS_HANDOFF_SKIP=1`로 CLI를 돌려 그 기기의 훅이 기록하지 않게 합니다. 대신 성공한 턴은 조정 서버가 요청과 답을 NAS의 공유 기록에 직접 씁니다. 실패한 턴은 공유 기록에 남지 않습니다.
- 작업 폴더: 저장소 주소가 없으면 기본은 워커의 임시 작업 폴더입니다. 워커를 `--vault-state <…\handoff\state>`로 띄웠다면 그 두 단계 위를 NAS 데이터 폴더로 보고, 컨테이너 안의 `/data/...` 경로를 NAS 공유의 같은 위치로 바꿔 그 폴더에서 CLI를 실행합니다. 그 경우 NAS의 프로젝트 파일이 공유 폴더를 통해 직접 바뀝니다.
- 조정 서버는 대화 턴 작업 하나를 최대 10분 기다리고, 같은 10분을 제한 시간으로 적어 보냅니다. 워커가 받아들이는 제한 시간의 상한은 15분입니다.
- `src/server/model-catalog.js`는 NAS에서 Codex·Antigravity 목록을 연결된 워커의 목록, 마지막으로 저장한 워커 목록(`worker-models-cache.json`), 로컬 목록, 내장 기본 목록 순서로 찾습니다. PC에서는 로컬 목록, 연결된 워커의 목록, 저장한 워커 목록 순서입니다. NAS 서버에서는 세 모델이 항상 "사용 가능"으로 표시됩니다.

```mermaid
sequenceDiagram
    autonumber
    participant B as 브라우저
    participant N as NAS 조정 서버
    participant W as PC 워커
    participant C as PC의 CLI

    W->>N: register (CLI·도구·모델 목록)
    loop 10초마다
        W->>N: heartbeat
    end
    B->>N: POST /api/send
    N->>N: CLI 없음 → agent 작업 생성
    W->>N: poll (롱폴링)
    N-->>W: 작업 (프롬프트·권한·모델)
    W->>C: CLI 실행 (AGENTS_HANDOFF_SKIP=1)
    loop 실행 중
        C-->>W: 출력 줄
        W->>N: stream (줄 묶음)
        N-->>B: SSE job.text · job.step
        opt 승인 필요
            W->>N: approval
            N-->>B: 승인 카드
            B->>N: 허용 또는 거부
            N-->>W: 답
        end
    end
    W->>N: complete (답·결과)
    N->>N: handoff.jsonl에 요청·답 기록, 작업 기록 마무리
    N-->>B: SSE job.done
```

## NAS Docker 구성

`deploy/` 폴더에 있습니다. NAS에서는 서버(조정 서버)와 모든 기록이 돌고, PC에서는 워커와 CLI가 돕니다.

| 어디서 | 무엇이 |
|---|---|
| NAS 컨테이너 | 서버(`deploy/start-nas.js` → `src/server/live-view.js`), 화면, 공유 기록, 상태 폴더, 작업 기록 DB, 자료 보관소, NAS 카탈로그, 자동 백업, 로그인 해시, 금고 |
| NAS 컨테이너 밖(같은 NAS) | 마스터 키 폴더 `agentchat-secrets`(컨테이너에 읽기 전용으로 붙음) |
| PC | 워커(`bin/worker.js`), Claude·Codex·Antigravity CLI와 그 로그인 |

**이미지(`deploy/Dockerfile`).** `node:24-bookworm-slim` 위에 `git`, `python3`, `sqlite3`, `jj` 0.48.0, `dolt` 2.8.0, `gh` 2.69.0을 설치합니다(amd64·arm64). 모델 CLI는 넣지 않습니다. 포트 47862를 열고, 30초마다 `/api/work-versions/capabilities`로 상태를 확인하며, `node deploy/start-nas.js`로 시작합니다. 이미지 안의 `npm ci`는 `--ignore-scripts`로 돌아 jj·Dolt를 다시 받지 않습니다. 기본 환경은 `CLUSTER_ROLE=nas-coordinator`, `NAS_DATA_DIR=/data`, `AGENTCHAT_MASTER_KEY_FILE=/run/secrets/agentchat/master.key`입니다. jj·Dolt·gh 파일은 받은 뒤 SHA-256을 확인하고 나서 풉니다(jj·Dolt 값은 `scripts/tools.json`과 같고, 시험이 둘이 같은지 봅니다). 서버는 root가 아니라 이미지의 `node` 사용자(uid 1000)로 돕니다. 시작 스크립트(`deploy/docker-entrypoint.sh`)가 root로 잠깐 돌아, 예전 이미지가 root로 쓴 `/data`·`/backups`를 한 번 `node`에게 넘기고, 마스터 키가 root만 읽을 수 있으면 `node`만 읽는 사본을 컨테이너 안에 만든 뒤 `node`로 바꿔 서버를 띄웁니다(1.5.0부터. 실제 NAS에서 빌드해 보지는 않았습니다).

**구성 파일(`deploy/docker-compose.yml`).** 서비스 이름 `agentchat-nas`, 컨테이너 이름 `agentchat-vcs`, `restart: always`, 포트 `47862:47862`입니다. 환경에 `LIVE_VIEW_PROXY=1`(역방향 프록시 뒤), `WORK_ALLOW_REMOTE=1`, `NAS_DEFAULT_BACKUP_MOUNT=/backups`를 더합니다. 볼륨은 다음 셋이고, 경로는 구성 파일이 있는 폴더 기준입니다.

| 구성 파일 기준 | 컨테이너 안 |
|---|---|
| `./data` | `/data` |
| `./backups` | `/backups` |
| `../agentchat-secrets` | `/run/secrets/agentchat` (읽기 전용) |

구성 파일의 `build.context`는 `..`이고 `dockerfile`은 `deploy/Dockerfile`입니다. 즉 구성 파일이 저장소의 `deploy/` 폴더 안에 있다고 보고 저장소 전체를 이미지에 넣습니다. 그대로 쓰면 `data`와 `backups`는 `<저장소>/deploy/` 아래에, 마스터 키 폴더는 `<저장소>/agentchat-secrets`에 놓여야 합니다.

**시작 순서(`deploy/start-nas.js`).**

1. `/data` 아래에 `projects`, `handoff`, `handoff/state`, `materials`, `nas-catalog`, `access`, `pending`을 만들고, 빈 `handoff.jsonl`과 기본 설정을 둡니다. `projects` 안에 폴더가 하나도 없으면 `projects/default`(`work-context.json` 포함)를 만들어 기본 작업 폴더로 씁니다.
2. 금고에서 `cluster.token`을 읽고, 없으면 만들어 저장합니다(환경 변수 `CLUSTER_TOKEN`이 있으면 그 값을 저장).
3. 로그인 비밀번호 해시가 없으면, `LIVE_VIEW_TOKEN`(6자 이상)이 있으면 그 값을, 없으면 임의 값을 해시로 저장합니다. 임의 값은 아무도 모르므로 컨테이너 터미널에서 비밀번호를 정해야 합니다(아래 설치 순서 4).
4. `/backups`가 있고 백업 설정이 없으면 `/backups`를 이 컨테이너의 기본 백업 위치로 정합니다(암호화 없음).
5. 환경 변수를 채운 뒤 `live-view.js <포트> --lan`으로 서버를 시작합니다. 로그인은 항상 단방향 해시 모드입니다.

**NAS 서버에서 달라지는 것(`CLUSTER_ROLE=nas-coordinator`).** 대화 턴을 워커로 넘깁니다. `WORK_ALLOW_REMOTE=1`이면 로그인한 다른 기기에서도 백업 상태 확인, 설정 변경, 즉시 백업과 금고 상태 조회를 할 수 있습니다. 같은 접근 조건이 백업 생성·검증·복원 API에도 적용됩니다.

**자료 보관소와 NAS 카탈로그.**

- **자료 보관소**(`WORK_VERSION_LIBRARY`, 컨테이너에서는 `/data/materials`): 프로젝트의 큰 참고 자료를 코드 폴더와 따로 두는 곳입니다. 추적 폴더의 `work-context.json`이 자료를 가리키면 서버가 그 목록을 프롬프트 앞에 붙입니다.
- **NAS 카탈로그**(`NAS_CATALOG_DIR`, 컨테이너에서는 `/data/nas-catalog`): `catalog-registry.json` 파일 하나입니다. 프로젝트 고유코드(`project_id`)마다 이름, GitHub 저장소, 자동 푸시 여부, 기기별 폴더 경로와 자료 경로, 자료 묶음의 버전을 적어 둡니다. 같은 프로젝트가 기기마다 다른 경로에 있어도 고유코드로 이어 주려는 것입니다. 프로젝트 등록 때 갱신됩니다.
- PC에서 `npm run start:pc`로 띄우고 `AGENTCHAT_NAS_ROOT`를 주면 이 둘을 NAS 쪽(`<NAS>/data/materials`, `<NAS>/data/nas-catalog`)에 둡니다. 이때 PC 서버는 조정 서버로서 NAS와 연결되는 것이 아니라 NAS 폴더를 파일로 쓸 뿐입니다.

**설치 순서 요약.** [deploy/NAS-install-guide.ko.md](../../deploy/NAS-install-guide.ko.md)의 순서를 줄인 것입니다(그 안내는 2026-12-09에 코드와 맞춰 고쳤습니다). 직접 NAS에 설치해 보며 확인하지는 않았습니다.

1. NAS에 저장소 사본 전체를 둡니다. 구성 파일은 저장소의 `deploy/docker-compose.yml`을 그 자리에서 씁니다(빌드 경로가 `..`라서 `deploy/` 안에 있을 때 맞습니다).
2. 마스터 키를 먼저 만듭니다. 구성 파일이 키 폴더를 읽기 전용으로 붙이므로 컨테이너가 키를 새로 만들 수 없습니다(코드로 본 결과). Node가 있는 곳에서 `node deploy/vault-cli.js init-key --master-key <저장소>/agentchat-secrets/master.key`로 만들 수 있습니다.
3. Container Manager 등에서 프로젝트를 만들어 빌드하고 시작합니다. 상태가 `healthy`가 되면 `http://<NAS 주소>:47862/`로 열립니다. `/versions`, `/cluster`, `/backup`도 열립니다. `/versions/studio`는 기본으로 닫혀 있어 404입니다.
4. 컨테이너 터미널에서 `node /app/deploy/vault-cli.js set-password`로 로그인 비밀번호를 정합니다. 처음 정할 때 1회용 복구 코드가 한 번 나옵니다. 상태는 `node /app/deploy/vault-cli.js status`로 봅니다.
5. 각 PC에서 워커를 연결합니다([워커 연결하기](#워커-연결하기)). PC에서 NAS 공유를 거쳐 금고에서 토큰을 읽으려면 `--vault-state`에 `<공유>\…\data\handoff\state`, `--master-key`에 `<공유>\…\agentchat-secrets\master.key`를 줍니다.

비밀번호와 금고의 자세한 내용은 [security.md](security.md)에 있습니다.

## Git Smart HTTP와 WebDAV

둘 다 에이전트 작업공간(분기 사본) 기능의 일부입니다. 사람이 대화창에서 직접 쓰는 기능은 아닙니다.

**Git Smart HTTP(`/work-git/<64자 해시>.git/…`).** 작업 상태 폴더의 `project-git/<해시>.git` 저장소를 git의 HTTP 방식으로 내보냅니다. 내려받기(`git-upload-pack`)와 밀어 올리기(`git-receive-pack`)를 모두 받습니다.

- 쓰는 쪽: 원격 워커입니다. 분기 사본에서 도는 턴이나 워크플로 단계를 워커에 보낼 때, 조정 서버는 작업공간을 이 저장소로 내보낸 뒤(`git.publish`) 주소와 분기(`tasks/<분기 id>`)를 작업에 넣습니다. 워커는 `X-Cluster-Token` 헤더를 붙여 얕게 받아 오고(`git clone --depth 1`), CLI를 돌린 뒤 바뀐 것이 있으면 커밋해 `inbox/<이름>` 분기로 밀어 올립니다. 조정 서버는 그 분기를 작업공간에 들여와 작업 폴더에 반영합니다. 읽기 전용·계획 턴은 밀어 올리지 않습니다.
- 다른 기기의 워커는 클러스터 토큰으로 Git에 연결합니다. 로그인한 창에서는 이 PC이거나 `WORK_ALLOW_REMOTE=1`인 경우에 Git에 연결할 수 있습니다. `/work-mount/`는 로그인한 창의 접근 규칙을 따릅니다.
- 조정 서버가 워커에게 알려 주는 주소는 `CLUSTER_ADVERTISE_URL`이 있으면 그것, 없으면 `http://127.0.0.1:<포트>`입니다. 워커는 받은 주소가 127.0.0.1이고 자기 조정 서버 주소는 그렇지 않으면 조정 서버 주소로 바꿔 씁니다.

**WebDAV(`/work-mount/<토큰>/`).** 작업공간의 열린 분기 하나를 파일 트리로 내보냅니다. `OPTIONS`·`PROPFIND`·`GET`·`HEAD`·`PUT`·`DELETE`를 받습니다. 주소의 토큰은 분기마다 따로 만들고 8시간 뒤 만료됩니다.

- 쓰는 쪽: 이 링크는 작업공간 화면의 「마운트」 동작(`op: mount`)으로만 만들어집니다. 그 화면과 API는 지금 기본으로 닫혀 있으므로(`WORK_STUDIO_UI=1`일 때만 열림), 보통 실행에서는 마운트 링크를 만들 길이 없습니다. 모델용 도구에서 이 동작을 부르는 곳은 찾지 못했습니다.

## 확인된 것과 확인하지 못한 것

**시험으로 확인되는 범위.** 아래는 저장소의 시험 코드가 다루는 내용입니다. 이 문서를 쓰면서 시험을 다시 돌리지는 않았습니다.

- `tests/nas-coordinator-test.js`
  1. NAS의 `vault-cli`와 워커가 클러스터 토큰과 로그인 정보를 평문 없이 저장하는지
  2. CLI가 없는 NAS 조정 서버가 대화 턴을 온라인 PC 워커에 넘기는지, 워커가 없을 때 오류 문구, 워커가 보낸 모델 목록과 기본 모델·강도가 전달되는지, 작업 과정·공유 기록·대화 목록에 남는지(워커는 가짜 실행기 사용)
  3. NAS의 단방향 해시 로그인, 비밀번호 변경, 복구 코드
  4. NAS가 다시 시작된 뒤 워커가 다시 붙는지, NAS 공유가 없을 때 로컬 금고로 넘어가는지
  5. 원격 워커 턴의 승인 카드가 Claude·Codex·Antigravity 모두 화면까지 오는지
- `tests/full-upgrade-test.js`: 실제 워커 두 개를 HTTP로 붙여 `compute` 작업 네 개를 팬아웃해 두 워커가 모두 쓰이는지, 한 워커를 끈 뒤 남은 워커가 작업을 받는지, `/work-git/`으로 실제 `git clone`과 `git push`가 되는지. jj·dolt·python이 설치된 PC에서만 돌고, `npm run test:all`은 셋 중 하나라도 없으면 건너뜁니다.
- `tests/system-completion-test.js`도 워커를 붙여 시험합니다(세부 항목은 읽지 않았습니다).

이 시험들은 실제 모델 CLI 대신 가짜 실행기를 쓰므로, 실제 CLI가 워커에서 끝까지 도는지는 시험 범위 밖입니다.

**작성자 환경.** NAS에서 이 구성의 조정 서버 컨테이너를 운영하고 있습니다. 다만 이 문서를 쓰는 시점(2026-12-09)에 작성자 PC에서 워커 프로세스는 돌고 있지 않았고, PC 서버의 클러스터에도 연결된 워커가 없었습니다.

**확인하지 못한 것.**

- 여러 PC 워커로 실제 모델 작업을 나눠 돌린 기록
- NAS 조정 서버에서 실제 Claude·Codex·Antigravity 턴이 워커로 넘어가 끝까지 도는 것
- 가이드의 Synology Container Manager 절차(직접 설치해 보지 않았습니다)
- Tailscale 주소로 원격 노트북을 붙이는 경우
- WebDAV 마운트를 실제 파일 탐색기로 붙이는 경우

## 관련 문서

- [how-it-works.md](how-it-works.md) — 전체 구조와 실행 방식별 차이
- [projects.md](projects.md) — 프로젝트 등록, 자동 푸시, GitHub 리스트
- [backup.md](backup.md) — 자동 백업(NAS 위치 포함)
- [security.md](security.md) — 로그인, 외부 접속, 암호 금고
- [settings-env.md](settings-env.md) — 환경 변수와 실행 인수
- [environment.md](environment.md) — 작성자의 실제 사용 환경
- [operations.md](operations.md) — 운영과 문제 해결

## 근거 코드

- `src/cluster/cluster-coordinator.js` — 등록, 생존 확인, 배정 규칙, 롱폴링, 팬아웃, 토큰 확인
- `src/cluster/worker-agent.js` — 능력 탐지, 작업 실행(`compute`·`agent`), 스트림·승인 중계, 저장소 받기와 밀어 올리기, 재연결
- `bin/worker.js` — 실행 인수, 토큰 찾는 순서, 설정 파일, PID 잠금, NAS 경로 매핑
- `bin/option-a.js` — PC + 로컬 디스크 + NAS 구성
- `src/server/remote-turn.js` — NAS 조정 서버의 턴 위임과 워커 결과 처리 (`shouldUseWorker`, `runRemoteTurn`)
- `src/server/cluster-routes.js` — `/cluster`, `/api/cluster/`, `/work-git/`, `/work-mount/`
- `src/server/model-catalog.js` — 워커와 캐시에서 모델 목록 찾기
- `src/server/cli-events.js` — 워커의 진행 기록 해석과 턴 종료 보류
- `deploy/Dockerfile`, `deploy/docker-compose.yml`, `deploy/start-nas.js`, `deploy/vault-cli.js`, `deploy/NAS-install-guide.ko.md`
- `src/studio/vcs/studio-git-http.js`, `src/studio/vcs/studio-dav.js`, `src/studio/vcs/studio-catalog.js`, `src/studio/core/studio-operations.js`
- `src/auth/secret-vault.js` — 금고와 마스터 키 위치
- `web/cluster.html`, `web/cluster-ui.js`
- `tests/nas-coordinator-test.js`, `tests/full-upgrade-test.js`
