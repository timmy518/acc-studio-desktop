# ACC Studio 작업 버전 시험판

[English](../../en/design/work-versions.md) | **한국어**

이 PC에서 `npm run lab` (또는 `node bin/lab.js`)로 실행합니다. [대화창](http://127.0.0.1:47862/)의 메뉴에서 [작업 버전](http://127.0.0.1:47862/versions)을 엽니다. Node.js 24.21에서 시험했습니다. 운영 대화창은 47831 포트를 사용합니다. 시험판에는 별도 포트, 프로젝트 폴더, 작업 DB와 핸드오프 로그가 있습니다. 실제 모델로 보내는 요청은 해당 PC의 CLI 로그인과 선택한 권한을 사용합니다.

## 작업 하나 따라가기

1. 작업 버전 화면에서 바뀐 파일명이나 요청을 검색하고 작업을 엽니다. 검색은 저장된 전체 작업을 대상으로 하며 한 번에 200개씩 표시합니다.
2. 파일명을 누르면 시작 전과 종료 후의 내용을 볼 수 있습니다. 실행 이력에서 도구, 관찰한 완료 상태, 테스트 출력, 승인 응답을 확인합니다. 선언한 워크플로와 실제 이력은 각각 열 수 있습니다.
3. **사용 자료**에서 자료 목록 버전, ID, SHA-256, 전달한 발췌를 확인합니다. **모델에 전달한 맥락**에서는 해당 턴의 하네스 프롬프트와 첨부 식별자를 볼 수 있습니다.
4. **시작 전 파일로 분기** 또는 **종료 후 파일로 분기**를 누르면 새 작업 폴더가 만들어집니다. 그 링크를 열어 담당 모델을 선택합니다. 부모 작업의 요청과 해당 복원 시점에 해당하는 인계 요약이 새 분기의 첫 턴에 들어갑니다.
5. 지침이나 절차만 실험하려면 **구성 버전 편집 및 새 분기에 적용**에서 세 모델의 지침과 워크플로를 편집하고 이름을 붙여 저장합니다. 저장할 때는 모델 호출이 없습니다. 목록에서 저장 버전을 고르고 분기하면 해당 설정을 새 폴더에 반영합니다. 이전 구성을 다시 선택해 비교 실험할 수 있습니다.

작업 기록의 **코드 변경**에서 파일을 고르면 저장된 시작·종료 파일의 줄 단위 변경(Diff)을 봅니다. **통합 보기**, **나란히 보기**, **원문**으로 전환할 수 있습니다. 부모 작업이 있으면 비교 기준을 부모 작업 종료 시점으로 바꿀 수 있습니다. 프로젝트 폴더에 `.git`이 없어도 동작하며, Git 실행 파일이 없는 환경에서는 내장 순수 JS Myers Diff 엔진이 자동으로 동일한 줄 단위 차이를 계산합니다.

## 프로젝트와 자료 배치

- `lab-data/projects/<폴더>`에 시험 프로젝트의 사본을 둡니다. 대화창 폴더 칸에는 그 절대 경로를 넣습니다. 각 프로젝트는 `projects` 바로 아래에 둡니다.
- 프로젝트의 `work-context.json`이 프로젝트 ID, 모델별 지침, 워크플로, 자료 목록 버전을 정합니다. 샘플은 `lab-data/projects/demo/work-context.json`입니다. 경로가 달라도 동일한 `project_id`를 쓰면 같은 프로젝트의 구성 버전을 공유합니다. 진행 중인 프로젝트의 ID는 고정합니다.
- 자료 항목의 `source`가 `library`이면 `lab-data/materials/<project_id>/`를, `project`이면 해당 프로젝트 폴더를 기준으로 `path`를 해석합니다. `id`, `version`과 파일 바이트의 해시를 기록합니다. 분기에서 공용 자료의 같은 버전은 당시 저장한 바이트를 사용합니다. 새 자료판을 쓰려면 자료 항목의 `version`을 갱신합니다.
- 작업 DB는 `lab-data/handoff/state/work-versions.sqlite`에 있습니다. 파일과 자료를 내용별로 한 번씩 저장하고 작업에서 이를 참조합니다. 파일시스템 백업은 서버를 종료한 뒤 `lab-data` 전체를 복사하는 편이 간단합니다.
- 원래 시험 프로젝트에 Git 저장소가 있으면 시작·종료 시점의 HEAD도 연결합니다. 작업 중 커밋하지 않은 파일은 체크포인트에 담습니다. 복원 폴더는 독립적인 작업 사본입니다. 원래 저장소의 Git 이력은 원래 위치에 있습니다.

## 시험판 범위

버전 이력에는 하네스가 전달한 입력 및 CLI가 공개한 도구·결과를 저장합니다. 모델 ID를 CLI가 제공하지 않은 경우 요청한 설정과 확인 가능한 실행기를 표시합니다. 프로젝트에 있는 지시문과 스킬 파일은 해시로 추적합니다. 외부 CLI 내부 프롬프트, 비공개 모델 상태, 설치된 전역 플러그인 전체 환경은 이 기록으로 재현할 수 없습니다.

파일 체크포인트 한도는 파일당 512 MiB, 합계 2 GiB, 항목 50,000개입니다(환경변수 `WORK_MAX_FILE_BYTES`, `WORK_MAX_TOTAL_BYTES`, `WORK_MAX_ENTRIES`로 바꿀 수 있습니다). Git 메타데이터와 재설치 가능한 일부 의존성 폴더는 대상에서 제외합니다. 심볼릭 링크, 지정된 비밀 파일명, 한도를 넘은 파일 등은 시점에 담기지 않습니다. 그 시점에서 분기하면 그 파일들을 빼고 새 폴더를 만들고 복사하지 않은 목록을 보여 줍니다(1.5.0부터. 그 전에는 분기를 막았습니다). Studio의 체크포인트와 반영 검사는 비밀 파일명 규칙으로 빠진 파일만 문제로 보지 않습니다. 텍스트 미리보기는 16 MiB(`WORK_DIFF_MAX_BYTES`)까지입니다. 화면의 안내 문구는 아직 128 KiB라고 적혀 있습니다. 일반 작업 기록의 도구 결과 본문은 앞 4,000자까지입니다. 선언한 입력 자료는 최대 16개, 개별 1 MiB, 합계 8 MiB이며 모델에 넣는 텍스트 발췌는 자료당 2,000자, 전체 8,000자까지입니다. 프롬프트·첨부·도구 출력에 넣은 내용은 로컬 DB에 남으므로 시험 프로젝트에 공유 가능한 자료를 사용합니다.

여러 모델이 한 폴더를 동시에 사용하면 각 파일 차이는 그 시간대 전체 폴더에서 관찰한 변경입니다. GUI에서 동시 사용 여부를 볼 수 있습니다. 프로세스가 갑자기 종료되어 종료 기록이 없는 작업은 시작 시점 체크포인트로 분기할 수 있습니다.

## 검증

- `node tests/work-versions-test.js`는 독립 임시 폴더와 가짜 CLI로 파일·맥락·구성·워크플로 기록, 시점 복원, 다른 모델 인계, 실패 및 재시작을 검증합니다.
- `node tests/page/page-test.js`, `node tests/shared-conversation/shared-test.js`, `node tests/codex-appserver/fake-test.js`는 기존 대화창과 실행기를 검증합니다.


## 에이전트 작업공간

> **2026-12-08부터 모델 전용입니다.** 작업 기록의 「에이전트 작업공간 열기」 링크와 `/versions/studio` 화면, 그 화면이 쓰던 `/api/work-versions/<id>/studio` API는 닫혀 있습니다(서버를 `WORK_STUDIO_UI=1`로 시작할 때만 열림, 기존 시험용). 모델은 두 도구로 씁니다.
>
> - **`work_branch`** (`src/studio/core/studio-branch.js`, `POST /api/work-branch`): 등록된 프로젝트 폴더의 턴이 받습니다. 서버가 턴마다 만든 열쇠(`WORK_BRANCH_KEY`)가 그 턴의 MCP 프로세스에만 넘어가고, 서버는 이 PC에서 온 요청이고 그 턴이 실행 중이며 열쇠가 맞을 때만 받습니다. `status` · `fork`(agent, title: 지금 폴더 상태로 그 모델의 사본) · `run`(branch, instruction: 담당 모델이 사본에서 한 턴, 위임처럼 결과 대기, 같은 대화의 다른 턴과 서로 기다리거나 끊지 않음, 한 턴에 6번) · `diff` · `merge` · `close`.
> - **`merge`**는 분기 전 상태(base)·지금 폴더·분기 끝 상태로 3-way 병합합니다. 겹친 곳은 `choices`(path, use=folder·branch·base·text)로 정합니다. 프로젝트 `.gitignore`가 제외하는 새 파일은 쓰지 않습니다. 구문·보안 검사와 (있으면) 시험을 통과해야 하고, 시험이 없는 프로젝트는 구성에 `allowNoTests: false`가 없으면 시험 없이 합칩니다. 검사 중에 폴더가 바뀌면 쓰지 않고 다시 부르라고 답합니다. 합친 사본 폴더는 지웁니다.
> - **권한**: 읽기 전용·계획 턴은 `status`·`diff`만 됩니다. 안전 턴은 합치기 전에 「분기 합치기」 승인 카드로 묻습니다(「이 대화 동안 허용」이면 그 턴 안에서는 다시 묻지 않음). 자동 턴은 검사를 통과하면 바로 합칩니다. 구성의 `gates.requireReview`가 켜진 프로젝트는 자동이어도 묻습니다.
> - 분기 턴의 세션은 대화에 보이지만, 사용자가 그 모델에게 다음 메시지를 보낼 때 이어받지 않습니다(`sessions.branchSessions`).
> - **`work_version`**: 분기 사본 안에서 도는 턴이 쓰는 기존 도구입니다(아래 설명 그대로).
> - NAS 자동 백업·암호 금고 설정은 `/backup` 페이지(대화창 도구 ▾ 메뉴)로 옮겼습니다.
> - 시험: `node tests/work-branch/work-branch-test.js` (포트 47859, 가짜 CLI, 28개 검사).
>
> 아래는 화면이 있던 때의 설명입니다. 엔진 기능은 그대로입니다.

작업 기록에서 **에이전트 작업공간 열기**를 누르고, 기준을 고른 뒤 담당 모델별로 작업 분기를 만듭니다. 분기 시 기존 파일은 해시로 공유됩니다. **이 분기에서 대화**를 눌렀을 때만 실행 폴더를 만듭니다. 같은 파일의 다른 JavaScript 최상위 선언과 JSON의 서로 다른 키는 자동 병합할 수 있습니다. 겹친 변경은 양쪽 내용 해시를 가진 충돌 체크포인트로 남습니다. 다른 파일은 계속 편집할 수 있고 **병합 검토**에서 충돌 파일을 선택해 해결합니다.

- **파일·자료**에서 프로젝트 파일, `private/codex/` 같은 모델별 자료, `shared/claude/` 같은 공유 자료를 편집합니다. 공유 경로는 모두 읽고 해당 모델이 씁니다. 저장 시 이전 버전과 선점 정보를 확인합니다. 파일 상세에는 해시, 기록상 작성자와 검증 상태가 표시됩니다. 이 접근 제어는 작업공간의 데이터 및 도구 인터페이스에 적용됩니다. PC 관리자와 같은 OS 계정으로 실행한 외부 프로그램의 접근 범위는 운영체제 권한으로 결정됩니다.
- **병합 검토**에서 실제 Git 형태의 줄 차이를 확인하고, 변경을 여러 검토 요청으로 나누거나 의존성을 정해 제출합니다. 정책, JavaScript·JSON 구문, 선택한 린트 규칙, 독립된 임시 폴더의 Node 테스트를 확인합니다. 시험 파일이 바뀐 경우 이전 버전의 시험도 실행합니다. 검증된 후보만 main에 반영합니다. `gates.requireReview`를 켜면 정확히 해당 버전에 대한 사용자 승인이 필요합니다. `gates.tests`에는 Node로 직접 실행할 수 있는 프로젝트 시험 파일을 지정합니다. 테스트 없는 병합은 구성에 `allowNoTests: true`를 명시한 경우 허용합니다.
- **작업 이력**에서 코드와 공개된 요청·답변·도구 이벤트를 함께 확인하고 원하는 시점에서 다시 분기합니다. 프로젝트 저장 지점에는 main, 작업 분기, 선점, 스택, 시험 구성과 배포 채널을 담습니다. 복원 직전의 상태도 별도 지점으로 보존합니다. 기존 제공자 세션을 역재생하는 방식과 차이가 있습니다. 이전 출력과 에이전트가 볼 수 있는 자료를 새 턴에 전달하며, 내부 추론·외부 도구에서 이미 일어난 효과는 복원 범위 밖입니다. 긴 기록은 다시 주입할 때 발췌하고 전체 이벤트는 저장소에서 조회할 수 있습니다.
- **분기 SQLite**에서 DB를 만들어 SQL 한 문장을 실행하거나 기본 키 기준 행 차이를 표시할 수 있습니다. 불일치하는 스키마·제약 또는 같은 행을 양쪽에서 고친 경우 수동 검토 대상으로 보냅니다. 외부에서 실행 중인 데이터베이스는 일관된 단일 파일 백업으로 가져옵니다. 이 기능의 DB 엔진은 SQLite입니다.
- **에이전트 구성·평가·배포**에서 모델별 지침·모델·추론 설정·허용할 작업공간 도구·자료 경로·워크플로·검사와 평가를 버전으로 저장합니다. 분기에 시험 적용 후 실제 그 구성으로 실행한 기록을 평가합니다. 1–99%는 카나리, 100%는 안정 배포입니다. 에러 기준에는 실패한 작업, 보고된 도구 오류와 정의한 기대 결과 불일치가 포함됩니다. 자동 복귀는 해당 배포 기간 카나리 작업만 집계합니다. 적용 범위는 이 시스템이 관리하는 프로젝트 작업 분기입니다.
- **Git 연동**은 별도 로컬 bare 저장소에 main, 열린 분기, 체크포인트 메타데이터를 내보냅니다. Git CLI에서 `clone --filter=blob:none --no-checkout`을 사용할 수 있습니다. 수정한 커밋은 로컬 Git의 `inbox/<이름>`에 푸시한 뒤 선택 분기로 가져옵니다. HTTP Git은 읽기를 제공합니다. 대화 원문 내보내기는 별도 선택이며 한 번 내보낸 원문은 기존 Git 이력에 남습니다. 현재 Windows 가져오기는 일반 파일만 지원합니다. 심볼릭 링크·서브모듈·실행 비트가 있는 트리는 가져오기 전에 거절합니다.
- **WebDAV**는 실제 파일을 풀지 않고 목록과 바이트 범위를 조회하고, ETag 조건으로 파일을 쓰거나 삭제하는 경로입니다. 발급 주소는 8시간 유효합니다. Windows 탐색기의 네이티브 드라이브 마운트는 이 시험에서 확인하지 않았습니다. 대형 산출물은 내용 단위로 나눠 SHA-256으로 중복 제거합니다.

## 원격 샌드박스 작업자

선택적으로 `node bin/gateway.js <인증서설정.json>`을 같은 PC에서 실행합니다. `key`, `cert`, `ca`는 서버 키·인증서·작업자 CA 파일 경로입니다. `host` 기본값은 루프백이며 `port` 기본값은 47863입니다. `workers`의 각 항목에 인증서 SHA-256 `fingerprint`, `role`, 프로젝트 ID `project`, 해당 프로젝트의 완료 기록 ID `seed`를 지정합니다. 필요한 경우 Tailscale 주소를 host로 지정합니다. 키 파일과 실제 연결 기기는 관리자가 준비합니다.

작업자 클라이언트는 상호 TLS 인증으로 `POST /sessions`에 작업 이름과 선택적 수명 `ttlMinutes`를 보냅니다. 응답의 session·revision으로 `GET /sessions/<id>`, `GET /sessions/<id>/files/<상대경로>`, `POST /sessions/<id>`를 사용합니다. POST 작업은 `read`, `edit`, `claim`, `submit`, `close`입니다. `edit`의 `changes` 배열과 `expected` 버전은 한 트랜잭션으로 처리됩니다. 작업자 인증서 하나가 만든 세션만 접근할 수 있습니다. 폴더를 열지 않은 종료·만료 분기는 보관되고 이력은 유지됩니다. `gitReadAll: true`는 같은 프로젝트의 내보낸 **전체 Git 참조**에 읽기 권한을 주므로 프로젝트 수준 접근이 필요한 인증서에만 설정합니다. 작업공간 DB는 조정 서버의 로컬 디스크에 둡니다.

## 검증 명령

- `node --test tests/studio-test.js tests/semantic-acceptance.js tests/studio-gateway-test.js`는 분기·병합·DB·카나리 및 샌드박스 인증을 검사합니다. 인증서 시험에 OpenSSL이 필요합니다. Git for Windows의 OpenSSL도 사용할 수 있습니다.
- `node tests/work-versions-test.js`는 가짜 CLI 세 모델을 사용하는 대화창을 격리해 시험합니다. 실제 HTTP 경로, 여러 턴 뒤의 복원, Git 부분 클론, WebDAV 쓰기와 재접속을 포함합니다.
- `node tests/studio-scale.js`는 네 프로세스가 같은 로컬 DB에 분기와 병합 요청을 동시에 기록합니다. `STUDIO_FORKS_PER_WORKER`와 `STUDIO_WRITERS`로 부하를 조정합니다. 이 측정은 여러 호스트에 걸친 Git 서비스의 처리량과 구분됩니다.

## MySQL·PostgreSQL 자료 연결과 라우팅

연결 목록은 시험판 안의 `lab-data/native-connections.json`에 둡니다. 다른 경로를 쓸 때는 `WORK_VERSION_CONNECTIONS`를 지정합니다. 연결을 등록하면 해당 프로젝트의 **파일·자료 → MySQL·PostgreSQL 표**에서 목록을 열 수 있습니다. 본인 계정의 DB를 연결하려면 이 형식으로 프로젝트와 읽을 표를 지정합니다.

```json
{"connections":[{"id":"research","project":"프로젝트 ID","engine":"postgres","host":"127.0.0.1","port":5432,"database":"sandbox","schema":"public","user":"work_versions","passwordEnv":"WORK_DB_SECRET_RESEARCH","tables":["items"],"allowPublish":false}]}
```

`engine`은 `mysql` 또는 `postgres`입니다. 비밀번호는 WORK_DB_SECRET_ 접두사의 서버 시작 환경변수로 전달합니다. 조정 서버가 읽은 뒤 자식 프로세스에 상속할 환경에서 제거합니다. 원격 호스트에는 서버를 검증할 신뢰 CA 파일 `caFile`을 함께 설정합니다. 읽기와 내보내기 권한은 DB 계정에도 적용합니다.

가져온 자료는 기본 키 기반 `.table.json` 파일로 저장됩니다. 분기에서 행을 편집하고, 다른 행의 변경을 병합하고, 원본과 결과의 차이를 볼 수 있습니다. `allowPublish`를 켜면 안전한 무작위 이름으로 새 DB 표를 만들고 값을 다시 읽어 검증합니다. 그 표를 다른 SQL 도구에서 수정한 뒤 같은 분기에 다시 가져올 수 있습니다. 마지막으로 받은 원본·분기 편집·외부 변경을 기본 키별로 비교합니다. 같은 행이 양쪽에서 다르게 바뀌면 작업을 중단하고 현재 분기 내용을 보존합니다. 원본 표를 갱신하는 경로는 없습니다. 이 연결은 표의 값·기본 키·널 허용을 다루며 인덱스, 트리거, 외래 키, 전체 DB 스키마 및 DB 권한 복제는 지원 범위 밖입니다. 정수·고정소수·텍스트·논리형 표를 지원합니다. 행 20,000개 또는 직렬화 12 MiB를 넘거나 지원하지 않는 형식이면 중단합니다. 테스트 엔진의 위치를 `STUDIO_TEST_DOLT`, `STUDIO_TEST_DOLTGRES`로 지정하고 `node --test tests/studio-native-test.js`를 실행하면 실제 프로토콜로 재검증할 수 있습니다.

구성 JSON의 `routing`에는 시작 노드 `entry`와 `nodes`를 지정합니다. 조건 노드는 `contains`, `yes`, `no`를 사용합니다. 실행 노드는 `agent`, 선택적 `mode`와 `instruction`을 사용합니다. **경로 미리보기**는 요청이 거칠 단계와 모델을 보여줍니다. **이 경로로 턴 실행**은 선택한 버전에서 새 분기를 만들고 해당 모델에 한 턴을 보냅니다. 실제 선택한 경로와 구성 버전은 작업 기록에 남습니다. 여러 모델을 순서대로 실행하는 기존 팀·토론 기능은 메인 대화창에서 사용합니다.

## 2차 고도화 (네이티브 `jj`·`Dolt`·다언어 병합·세션 되감기·다단계 DAG·NAS/Tailscale 분산)

- **작업공간 협업**에서는 `work_version`과 대화 조회·질문·메모 같은 기본 창 도구를 함께 사용할 수 있습니다. 일반 턴에서 다른 모델을 실행할 수 없습니다.
- **네이티브 Jujutsu(`jj 0.48.0`) 백엔드 (`src/studio/vcs/studio-jj.js`)**: 스테이징 없는 커밋, `jj op log`, 다단계 `jj undo`/`jj op restore`, 일급 충돌 커밋, `jj workspace add` 격리 작업공간을 지원합니다.
- **다언어 심볼 선점 + 전 언어 3-way 텍스트 병합 (`src/studio/core/studio-symbols.js`, `src/studio/core/studio-merge.js`)**: JS/TS/Python/Rust/Go/Java/C/C++ 최상위 선언 선점과 `git merge-file` 기반 모든 텍스트 파일 3-way 병합(git이 없는 PC에서는 일반 텍스트의 자동 병합 대신 "git이 없어 할 수 없다"고 알림), 충돌 시 인라인 `<<<<<<< main / ======= / >>>>>>> task` 편집 해결을 지원합니다.
- **다중 런타임·보안 게이트 & 의존성 기반 스택 (`src/studio/ops/studio-gate.js`, `src/studio/core/studio-operations.js`)**: 시크릿 노출 검사, Python `py_compile`, 커스텀 명령 게이트(`gates.commands`: `pytest`, `python -m unittest`, `npm test` 등), import/require 의존성 위상 정렬 스택 분할을 지원합니다.
- **네이티브 Dolt(`2.8.0`) SQL DB 브랜칭 (`src/studio/db/studio-dolt.js`)**: 세션별 `agent-<taskId>` 브랜치에서 전체 SQL(DDL/`ALTER TABLE`/`DATE`/`JSON`/`DECIMAL` 등) 실행, `dolt diff`, 충돌 감지·해결 병합, `HEAD~1` 롤백을 지원합니다.
- **실제 세션 체크포인트 되감기 + 역할 기반 컨텍스트 (`src/studio/core/studio-rewind.js`, `src/studio/core/studio-runtime.js`)**: Claude·Codex 세션 JSONL 파일의 정확한 체크포인트 라인까지 복제·절단해 새 UUID로 재개하며, `roles` 기반 동적 경로 권한과 전체 모델 이력 조회(`allActors`)를 지원합니다.
- **다단계 DAG 워크플로 & 자동 샌드박스 회귀 평가 (`src/studio/ops/studio-workflow.js`)**: `condition`/`agent`/`gate(재시도)`/`parallel(병렬 팬아웃)` 노드로 구성된 다단계 그래프 실행과 격리 분기 자동 회귀 평가를 지원합니다.
- **임의 실제 프로젝트 등록 · NAS 자료 목록 · GitHub 비공개 자동 동기화 · 기존 프로젝트 정리 분석기 (`src/studio/vcs/studio-catalog.js`, `/cluster`)**: [다기기 클러스터·NAS·프로젝트 관리](http://127.0.0.1:47862/cluster) 화면에서 외부 실제 프로젝트 등록, `project_id`+`catalog_version` 연계, GitHub 푸시, 읽기 전용 기존 폴더 분류 분석을 할 수 있습니다.
- **읽기·쓰기 HTTP Git & Tailscale 다기기 분산 코디네이터 (`src/studio/vcs/studio-git-http.js`, `src/cluster/cluster-coordinator.js`, `src/cluster/worker-agent.js`, `deploy/`)**: 원격 `git push`(`git-receive-pack`)와 여러 PC 워커 간 병렬 연산 팬아웃·주 PC 종료 시 자동 페일오버, NAS용 `Dockerfile`/`docker-compose.yml`/`start-nas.js` 배포킷을 제공합니다([deploy/NAS-install-guide.ko.md](../../../deploy/NAS-install-guide.ko.md) 참조).
- **통합 검증**: `node --test tests/full-upgrade-test.js`(11건, jj·dolt·python이 설치된 PC에서), `tests/studio-test.js`·`semantic-acceptance.js`·`studio-gateway-test.js`·`work-diff-test.js`(32건), `tests/work-versions-test.js`(21건), `tests/studio-scale.js`(1,024분기·16병합), `tests/page/page-test.js`, `tests/page/studio-layout-test.js`(실제 Chrome 레이아웃) 모두 통과.
- **3중 연결 컨텍스트 평문 아카이브 · 라벨링 · FTS5 색인 · 컴팩션 복구 (`src/studio/ops/studio-context-index.js`)**: 코드 수정 이전의 사전 대화까지 포함한 각 턴의 검색용 본문을 원문 그대로 1회 저장(`context_archive`)하고, 자동/수동 라벨(`constraint`/`decision`/`bugfix`/`requirement`/`code_change`/`manual_edit`/`context_edit`/`review`/`conflict_resolve`/`merge`/`git_import`/`todo`/`error`/`pinned`) + 파일·심볼 언급 + 당시 활성 결정 스냅샷(`active_decisions`)을 SQLite FTS5 `trigram`(한글 부분 검색 지원)으로 색인합니다.
  - **분기·리비전 조상 계보(DAG) 격리**: 작업공간 분기 내 검색(`scope: 'branch'` 기본값), 사전 논의 역추적(`context-trace`), 활성 결정 스냅샷, 컴팩션 복구 인덱스는 현재 리비전의 `parent`/`other` 조상 계보 + 공유 사전 논의만 포함하며, 병합되지 않은 형제 분기나 되돌리기(Undo/Rewind) 이후 리비전의 결정은 엄격히 격리됩니다(병합 후 `main`/새 분기는 자동 계승).
  - **비AI 수동 작업 자동 색인**: 브라우저 수동 파일/맥락 편집(`write`), 체크아웃 폴더 체크포인트(`checkpoint`), 코드 검토 승인/수정 요청 메모(`decide`), 충돌 해결 선택(`resolve`), 병합 큐 커밋(`drain`), WebDAV·Git inbox 반영까지 모두 자동 색인·라벨링됩니다.
  - Claude(`compact_boundary`)·Codex(`thread/compacted`)·전 모델 공통 토큰 급감(`token_drop`) 컴팩션을 감지하면 다음 턴에 `[압축(컴팩션) 컨텍스트 복구 인덱스]`를 자동 1회 주입하며, 모델은 `context_index`(일반 턴) / `work_version(search-context/get-context/pin-context/context-trace)`(작업공간)로 원문과 앞뒤 턴(`window`)을 핀포인트 조회할 수 있습니다(`node --test tests/context-index-test.js` 6건 통과).

## 컨텍스트 보호와 운영 점검

- 검색 기록은 원문을 그대로 둡니다(사용자의 2026-12-08 결정). 기존 대화 원본, CLI 세션 파일, 이전 백업은 별도로 관리합니다. 압축 복구문은 기본 4,000자 범위에서 현재 요청·분기 파일과 관련 있는 결정을 먼저 표시합니다. 결정 대체는 작업 기록의 해당 항목에서 실행합니다.
- 프로젝트 동기화는 푸시할 커밋과 그 조상들의 커밋·파일 내용을 검사합니다. 의심 값, 불완전한 이력, Git 읽기 오류가 발견되면 푸시를 중단합니다. 테스트·보안·설정 경로에 대한 변경은 해당 분기의 현재 리비전을 승인한 뒤 병합합니다.
- Studio의 **운영 점검**(작업공간 화면 안에 있어 지금은 서버를 `WORK_STUDIO_UI=1`로 시작할 때만 열림)에서 현재 프로젝트의 통합 체크포인트를 저장하고 코드·jj·Dolt·자료 목록 상태를 대조할 수 있습니다. 선점 회수와 정리 미리보기에서 나오는 항목을 확인한 뒤 실행하세요. 여러 프로젝트가 공유하는 객체는 서비스를 종료한 상태에서 `node bin/ops-health.js gc-objects <state-directory>`로 검사하며 실제 정리는 `--apply`로 선택합니다.

## NAS 백업과 새 기기에서의 복원

수동 백업은 서버 계정이 쓸 수 있는 전용 공유 폴더를 출력 경로로 지정합니다. 백업 암호는 로컬에서 설정하고 별도로 보관하세요. 별도의 PC에서도 같은 암호가 필요합니다.

1. `BACKUP_PASSPHRASE`를 로컬 환경에 설정하고 `node bin/backup.js create --out <새-백업파일>`을 실행합니다. 다른 상태 폴더를 지정할 때는 `--state`를 사용합니다. 기본 배치 밖의 공용 자료 폴더, 프로젝트 작업 영역, 카탈로그는 각각 `--library`, `--area`, `--catalog`로 지정할 수 있습니다.
2. `node bin/backup.js verify --in <백업파일>`은 임시 폴더에서 복원 검사를 실행합니다. 다른 기기에서 `node bin/backup.js restore --in <백업파일> --to <새-폴더>`를 실행하면 복원한 상태 디렉터리와 자료 경로를 돌려줍니다. 저장소가 포함된 경우 해당 기기에 jj와 Dolt 실행 파일이 필요합니다.
3. 복원된 상태 디렉터리를 시험판에서 사용하도록 연결하고, GitHub에서 복원한 코드 폴더를 같은 프로젝트 ID로 등록합니다. 자료 라이브러리는 응답의 `materialPaths.library`를 사용합니다. 코드 폴더 내부 참조 자료는 `backup-materials/project-inputs.json`에 기록된 상대 경로에 복사합니다. 새 기기에서 자료 버전, 과거 작업과 코드 변경의 연결, jj 작업 이력을 열어 확인합니다.

백업에는 Studio의 SQLite 작업 DB, 자료 목록과 이력, 등록된 자료 폴더의 실제 파일, 카탈로그에 발행한 자료 버전, Studio의 jj 저장소·작업공간, 로컬 Git 내보내기 저장소, 네이티브 Dolt 저장소가 포함됩니다. 새 자료 버전은 발행할 때 카탈로그의 `material-objects`에 해시별로 보관합니다. 예전에 덮어쓴 버전의 원본이나 동일 해시의 사본을 찾을 수 없으면 해당 버전을 표시하고 백업을 중단합니다. 외부 SQL 서버 원본과 각 모델 앱의 개인 프로필은 이 백업 범위 밖입니다. 여러 저장소를 같은 시점에 보존하려면 쓰기 작업을 마친 뒤 백업합니다.

작업 성공 후 자동 백업을 쓰려면 `/backup` 페이지(대화창 도구 ▾ 메뉴)에서 NAS 백업 폴더 경로를 입력해 저장하거나, 서버 시작 계정에 `NAS_BACKUP_DIR`(기존 NAS 전용 폴더의 절대 경로)을 설정합니다.
- **암호 금고 (`src/auth/secret-vault.js`)**: 화면에서 입력하는 백업 파일 암호(`backup.passphrase`)나 NAS 로그인 암호(`nas.password`)는 설정 JSON(`backup-settings.json`)이나 로그에 평문으로 저장되지 않고, 별도 마스터 키(`agentchat-secrets/master.key`, 현재 사용자 전용 권한)와 항목별 Nonce·AAD를 사용하는 **AES-256-GCM 암호 금고(`secrets.enc.json`)**에만 암호화 보관되어 서버 재시작 후에도 자동 유지됩니다.
- **경로 전용 vs 아카이브 암호화 선택**: 이미 Windows에 로그인·연결된 개인 NAS 폴더를 쓰는 경우 경로만 설정하면 무결성 검증 아카이브(`AGBK03`)로 바로 자동 백업되며, 백업 파일 자체도 암호화하고 싶으면 `백업 파일도 암호화`를 켜고 암호를 금고에 저장하면 `AGBK02`(AES-256-GCM)로 저장됩니다.
- **샌드박스 평가 · 워크플로 인계 · 원격 워커 · 비공개 자동 푸시**:
  - `샌드박스 드라이런(미리보기)`은 구조 검증용이며 배포 승인을 해제하지 않습니다. `샌드박스 실제 평가(배포용)`만 격리 분기에 후보 구성을 바인딩해 실제 실행하고 통과 시 배포를 허용합니다.
  - 다단계 DAG 워크플로는 앞 단계 모델이 하위 분기에서 수정한 코드 리비전을 다음 모델과 `gate` 테스트로 그대로 인계하며, 성공 시 부모 분기에 결과를 반영합니다.
  - 원격 Tailscale 워커(`bin/worker.js` · `src/cluster/worker-agent.js`)는 `kind: 'agent'` 작업을 받아 Smart HTTP Git으로 분기를 클론해 모델 실행 후 변경본을 `inbox/`로 푸시·반영합니다.
  - 등록 프로젝트에서 `auto_push`를 켜면 작업/병합 성공 시 기본으로 **비공개(private) GitHub 저장소**에만 자동 푸시(저장소가 없으면 프로젝트별 비공개 저장소를 자동 생성, 전체 커밋 히스토리 시크릿 스캔 통과 필수)하고 `#agent-managed` 토픽 및 비공개 `AI-Agents` Stars List에 자동 분류합니다. 공개 저장소는 프로젝트가 `/cluster`에서 「공개 저장소에도 푸시」를 허용했을 때만 푸시하고, 그때는 공개 푸시 검사를 거칩니다. 자동 푸시는 `/cluster` 등록 목록에서 프로젝트마다 켜고 끕니다. 상태는 같은 목록의 「마지막 자동 푸시」 줄에서 확인합니다(작업공간 화면의 **운영 점검 → GitHub 자동 푸시 상태**는 `WORK_STUDIO_UI=1`일 때만 열림).
