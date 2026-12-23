# NAS 중앙 서버로 이전하기

[English](../en/nas-central.md) | **한국어**

ACC Studio 1.10.0부터 NAS의 Docker 컨테이너 하나에서 여러 기기의 요청을 받습니다. 이 방식을 쓰려면 [전용 Compose 구성](../../deploy/central/compose.yaml)을 선택하세요. 기존 PC 서버와 [기존 클러스터](cluster.md)의 저장 위치나 실행 방식은 업데이트만으로 바뀌지 않습니다.

## 무엇이 어디에 남나요

| 위치 | 보관하는 내용 |
| --- | --- |
| NAS의 `instance/data` | 대화, 세션 연결 정보, 설정, 첨부, 토큰 사용 기록, 실행 대기열과 결과, 프로젝트 원본, 버전 DB |
| NAS의 `instance/keys` | 작업 기록과 금고를 여는 기존 키. 데이터와 함께 복구하되 별도로 보호합니다. |
| NAS의 `instance/backups` | 서버 백업. 프로젝트 원본과 키를 포함한 전체 복구 지점은 아래의 `snapshot`으로 별도 보관합니다. |
| 실행 PC | 모델 CLI와 구독 로그인, 워커 프로필, 작업 사본, 다운로드 캐시, 아직 NAS가 받지 못한 결과 |
| 열람 기기 | 로그인한 서버의 화면과 초안. Windows의 최근 대화 발췌본은 직접 켜야 저장합니다. |

NAS 볼륨 안의 일반 파일 시스템에 `data`를 두세요. SQLite DB를 PC의 네트워크 드라이브에서 열거나 두 컨테이너가 같은 폴더를 쓰면 안 됩니다. 두 기기가 동시에 접속해도 같은 서버에서 대화와 작업을 읽습니다. 여러 주소가 같은 NAS를 가리키는지 확인하는 서버 ID는 공개 식별자입니다. 로그인과 HTTPS 인증서 검사는 따로 적용됩니다.

**워커별 로그인** · 실행 PC에서 [AI 계정 관리](settings.md#ai-계정-관리)로 로그인하면 연결한 중앙 서버에서 해당 PC와 별칭을 선택할 수 있습니다. 워커는 계정 구분값과 별칭을 알리며 로그인 파일은 PC에 둡니다. 지정한 PC에 그 프로필이 있어야 실행됩니다. 같은 이름의 다른 계정으로 대체하지 않습니다. 기본값인 「기존 CLI 로그인」은 배정된 PC의 CLI 설정을 따릅니다.

**Antigravity 여러 계정** · 각 실행 PC에서 Google에 로그인하고 **현재 계정 저장**으로 별칭을 정합니다. 중앙 서버에서 대화를 열고 **AI 계정 관리 → Antigravity → 이 대화**에서 별칭과 PC를 고릅니다. 각 PC는 현재 로그인과 일치하는 별칭 하나만 알립니다. 다른 PC를 선택한 대화에서는 동시에 다른 계정으로 작업할 수 있습니다. 선택한 계정을 사용할 수 없으면 해당 PC에서 원래 계정으로 다시 로그인하거나 대화에서 다른 PC를 선택하세요.

## 프로젝트마다 필요한 PC 용량

「도구 ▾ → NAS 중앙 서버 · 작업 설정」 또는 `/cluster`에서 프로젝트와 실행 PC를 선택하세요. 「예상 용량 계산」은 조건에 맞는 파일의 수와 합계, 추가 캐시 예상량과 연결된 PC의 여유 공간을 보여 줍니다. 저장 전에 확인하세요.

<p align="center">
  <img src="../images/ko/dark/cluster-nas.png" alt="NAS 프로젝트의 가져올 파일과 예상 용량" width="100%">
</p>

| 선택 | 원본과 작업 방식 |
| --- | --- |
| NAS 원본에서 작업 사본 받기 (`copy`) | NAS가 원본을 보관합니다. 가져올 경로를 비워 두면 동기화 대상 전체를 받습니다. 일부만 지정하면 해당 파일과 하위 폴더만 받습니다. |
| 대화와 첨부만 받기 (`chat`) | 빈 작업 폴더에서 시작합니다. 새로 만든 동기화 대상 파일은 NAS로 보냅니다. |
| 지정한 PC의 기존 폴더 사용 (`bound`) | 그 PC에서 직접 수정합니다. 원본은 PC에 남고 NAS에는 대화와 작업 기록, 감지한 파일 이름이 남습니다. 원본을 따로 백업하세요. |
| 원본 연결 전까지 보류 (`hold`) | 대화를 열람할 수 있고 해당 프로젝트의 새 실행은 차단됩니다. |

- 경로는 프로젝트 기준으로 한 줄에 하나씩 `src`, `public/icons`, `package.json`처럼 씁니다. 제외 목록에 `build`를 넣으면 모든 깊이의 해당 이름을 제외하고, `src/build`를 넣으면 그 경로 아래만 제외합니다. 와일드카드는 쓰지 않습니다.
- 금고, `.env`, `.git`, `node_modules`와 일부 민감한 파일명은 복사에서 제외합니다. 이름만으로 모든 비밀을 판별할 수 없으므로 포함 범위를 검토하세요. 링크, 특수 파일, Windows에서 사용할 수 없는 이름과 대소문자만 다른 이름은 미리 정리하세요. Git 이력은 기존 저장소에 보관하세요.
- PC는 긴 파일 목록을 나누어 받습니다. 작은 프로젝트 파일은 한 번에 합계 512KiB, 128개까지 묶고 큰 파일은 여러 조각으로 받습니다. 첨부의 전체 개수와 용량은 이 전송 단위를 넘어도 됩니다.
- PC의 다운로드 캐시는 기본 2GiB이며 `--cache-gib 0`으로 끌 수 있습니다. 프로젝트별 상한과 PC 상한 중 작은 쪽을 적용합니다. 캐시를 줄여도 실행 중인 파일, 보관하기로 한 사본, 미전송 결과는 지우지 않습니다.
- 선택한 파일 512MiB와 첨부 80MiB를 새로 받는다면 작업에 592MiB가 필요합니다. 파일을 모두 캐시하면 최대 512MiB가 더 필요합니다. 병렬 작업, 빌드 중간 파일, 이전에 보관한 사본과 복구 폴더는 별도입니다. 전체 빌드에 100GiB가 필요하다면 그만큼의 작업 공간이 필요합니다.
- 서버 1.11.4부터 같은 대화에서 GPT, Claude, Antigravity가 한 PC 폴더(`bound`)를 함께 쓸 수 있습니다. 같은 기기에서 보내거나 다른 노트북에서 이어 보내도 됩니다. 여러 모델을 한 번에 선택하거나 한 모델이 다른 모델에 사용자 지시를 전달할 때도 적용됩니다. 동시에 두 작업을 실행하려면 워커에 두 자리가 필요합니다.
- 두 AI가 같은 파일을 동시에 고치면 한쪽 변경을 덮어쓸 수 있습니다. 수정할 파일을 나누거나 한쪽을 읽기 전용으로 실행하세요. 같은 대화에서 같은 AI에 연달아 보낸 일반 요청은 순서대로 처리합니다. 별도 대화에서 같은 폴더를 수정하거나 다른 프로젝트에 연결한 상위·하위 폴더를 수정할 때도 쓰기 작업은 차례를 기다립니다. PC 경로는 워커에 남고 NAS에는 폴더 별칭의 관계만 전달됩니다. 한 폴더에는 워커 프로필 하나만 연결하세요.
- 쓰는 작업에서 NAS는 시작할 때의 해시를 비교한 다음 변경분을 반영합니다. 다른 기기가 같은 파일을 먼저 바꾸면 전체 변경 묶음을 보류합니다. NAS 원본과 PC의 `central/runs/<작업 번호>/files`를 비교해 필요한 부분만 반영하세요. 확인된 사본을 유지하면 다음에 같은 세션에서 일치하는 파일을 재사용합니다.

## 1. 기존 서버를 보존하고 이전을 연습합니다

Node.js 24가 있는 PC의 프로그램 폴더에서 실행합니다. 먼저 기존 설치 폴더, 시작 명령, 데스크톱 연결 설정, 원본 프로젝트, 대화와 첨부, 작업 버전 DB, DB 암호화에 사용한 키를 백업하세요. 실행 중인 SQLite 파일 한 개만 복사하면 WAL에 있는 변경이 빠질 수 있습니다. `stage`는 SQLite 백업 API로 DB 사본을 만듭니다. 다른 파일과 같은 시점을 보장하려면 최종 이전 전에 쓰기를 멈춰야 합니다.

프로젝트별 계획 파일을 접근이 제한된 폴더에 둡니다. 왼쪽 경로는 기존 서버가 기록한 폴더입니다. 원본이 다른 곳에 있으면 `source`에 실제 경로를 넣습니다. 화면에 표시할 NAS 경로와 PC 폴더의 대응표는 출력 폴더의 `paths.json`에만 보관하세요.

```json
{
  "C:/Projects/storefront": {
    "mode": "copy",
    "archiveAll": true,
    "include": ["src", "public/icons", "package.json"],
    "exclude": ["dist", "build"],
    "cacheGiB": 2
  },
  "C:/Projects/local-tools": { "mode": "bound" }
}
```

```powershell
node deploy/central-data.js size --plan "D:/Private/projects.json"
node deploy/central-data.js stage --preview --handoff "D:/Original/handoff" --db "D:/State/work-versions.sqlite" --master-key "D:/Keys/master.key" --password-file "D:/Private/password.txt" --plan "D:/Private/projects.json" --worker-id primary --native --out "D:/Private/rehearsal"
node deploy/central-data.js verify --out "D:/Private/rehearsal"
```

- `size`는 복사할 프로젝트의 NAS 원본 크기와 한 번씩 실행할 때의 PC 작업 파일 크기를 비교합니다. DB, 대화, 백업과 빌드 산출물은 추가로 계산하세요. `archiveAll: true`로 지정하면 제외 규칙을 지킨 원본 전체를 NAS로 옮기고 `include`는 PC 작업 범위에만 적용합니다. 생략하면 선택한 경로만 이전합니다.
- 기본값은 지정하지 않은 폴더를 보류하는 것입니다. `--bind-existing`은 실제로 존재하는 기존 C 드라이브 폴더를 실행 PC에 일괄 연결합니다. 임시 폴더까지 포함될 수 있으므로 `paths.json`을 확인하고 필요한 폴더만 계획 파일에서 지정하는 편이 안전합니다. `--native`는 동일한 모델 로그인과 세션이 있는 원래 PC에서만 사용하세요.
- **계정 선택 확인** · `stage`는 기본 계정과 대화별 선택이 저장돼 있으면 `report.json`의 `counts.accountChoices`에 선택 수를 기록합니다. 별칭으로 지정한 프로필과 해당 세션, 사용량, 하위 작업 사용량, 한도는 `--worker-id`에 지정한 PC에 연결합니다. 기존 CLI 로그인은 자동 선택을 유지합니다. 로그인 파일은 PC에 남습니다. PC를 연결한 뒤 **AI 계정 관리**에서 기본값과 대화별 선택을 확인하세요. 지정한 PC나 계정을 사용할 수 없으면 해당 PC를 다시 연결하거나 다른 계정을 직접 선택하세요. 선택 정보가 잘못돼 이전이 중단되면 원본 PC에서 계정 설정을 확인하고 새 출력 폴더로 다시 실행하세요.
- 로그인 해시가 있는 서버는 `--password-file` 대신 `--login-hash`에 그 파일을 지정하세요. 기존 본문에 남은 첨부 경로는 `--upload-prefix "D:/Original/handoff/uploads/"`로 변환할 수 있습니다. 기존 로그인 쿠키와 자동 푸시 설정을 가져오지 않습니다. NAS에서 별도로 사용하는 외부 자료 경로는 다시 확인하세요.
- `report.json`의 대화·세션·첨부·사용량·작업 행 수, `changed`와 `preview`를 확인하세요. `verify`는 파일별 해시, 키, DB 무결성과 서버 ID를 검사합니다. 첫 기동으로 DB가 바뀌기 전에 실행하세요. 새 출력 폴더만 사용할 수 있습니다. `--preview` 사본은 운영 전환을 거부합니다.

- DB 옆의 `project-git`에 ACC가 관리하는 Git 저장소가 있으면 Git을 설치한 PC에서 이전하세요. `stage`가 객체와 참조를 복사해 `git fsck`로 검사하고 훅, 원격 주소와 기기 설정은 제외합니다. 보고서의 `counts.managedGit`과 `counts.verifiedJournal`을 확인하세요. 검증 시 원래 키로 암호화된 파일 이력 본문을 모두 열어 보고 빈 프로젝트 폴더까지 디렉터리 목록을 대조합니다.

## 2. NAS에서 읽기 전용으로 시작합니다

실제 프로젝트와 비밀값은 소스 저장소와 빌드 경로 밖에 보관하세요. 배포용 소스의 `deploy/central` 디렉터리에만 아래와 같이 연결합니다. 예행연습과 최종 전환에는 서로 다른 전용 인스턴스 디렉터리를 쓰세요. 운영 중인 컨테이너를 대상으로 실행하지 마세요.

1. 이전 시 `data`와 `keys`를 각각 `instance/data`와 `instance/keys`로 안전하게 복사하고 `instance/backups`, `instance/tls`, `instance/network-state`를 만듭니다. `worker`는 실행 PC에 남깁니다. 복사한 `manifest.json`으로 NAS에서 다시 `verify`한 뒤 별도로 보관합니다. 처음부터 빈 서버를 만들 때만 프로그램 루트에서 `node deploy/central-prepare.js deploy/central/instance`를 실행합니다.
2. NAS 관리 권한으로 `deploy/central`에서 다음 명령을 실행합니다. `central`이 준비되면 `tailscale`이 시작됩니다. `status`의 `standby`가 `true`인지 확인합니다. 사용자, 데이터, 키와 네트워크 상태의 접근 권한을 제한하세요.

```sh
docker compose up -d --build
docker compose exec -u node central node deploy/central-control.js status
docker compose exec -u node central node deploy/vault-cli.js auth-status
docker compose exec tailscale tailscale status
docker compose exec tailscale tailscale serve status
```

첫 로그인 암호가 없거나 새로 설정하려면 컨테이너의 비공개 콘솔에서 `docker compose exec -u node central node deploy/vault-cli.js set-password`를 실행하세요. 표시되는 복구 코드는 별도로 안전하게 보관하세요. 기존 서버에서 가져온 비밀번호는 새 서버의 로그인 화면에서 직접 확인합니다.

<p align="center">
  <img src="../images/ko/dark/chat-nas-standby.png" alt="운영 전환 전에 보는 읽기 전용 대화 화면" width="100%">
</p>

## 3. 세 접속 주소를 확인합니다

| 경로 | 준비와 확인 |
| --- | --- |
| 내부망 HTTPS | `instance/tls`에 신뢰할 수 있는 인증서 체인 `fullchain.pem`과 개인 키 `privkey.pem`을 두고 Compose의 `.env`에 `ACC_LAN_IP`를 NAS의 내부 주소로 지정한 다음 컨테이너를 다시 생성합니다. 예를 들어 내부 DNS가 NAS를 가리키면 `https://lan.example.org:47873`을 씁니다. 인증서 이름이 일치해야 합니다. 인증서가 없으면 이 수신 포트는 열리지 않습니다. |
| Tailscale 전용 HTTPS | NAS의 `tailscale` 컨테이너에서 로그인 안내를 확인하여 개인 네트워크에 기기를 등록합니다. 필요하면 비공개 콘솔에서 `docker compose exec tailscale tailscale login`을 사용합니다. 네트워크에 HTTPS를 켜고 허용된 기기에서만 443에 연결하도록 접근 정책을 설정합니다. `tailscale serve status`에 표시된 실제 이름을 쓰세요. |
| 기존 HTTPS | NAS 역방향 프록시에서 기존 경로를 보존한 채 별도 테스트 호스트를 `http://127.0.0.1:47872`에 연결합니다. 원래 Host와 HTTPS 전달 헤더를 설정하세요. 원래 대상 주소를 기록해 둡니다. |

[Tailscale 컨테이너 설정](https://tailscale.com/docs/features/containers/docker/docker-params)과 [Serve](https://tailscale.com/docs/features/tailscale-serve)를 사용합니다. ACC 컨테이너가 네트워크를 소유합니다. 별도 컨테이너가 인증된 HTTPS를 **로그인이 필요한 터널 포트 47864**로 연결합니다. Funnel은 꺼져 있습니다. `network-state`를 다른 기기로 복제하지 마세요. NAS 자체 관리용 [Synology Tailscale](https://tailscale.com/docs/integrations/synology)은 별도로 설정할 수 있습니다.

초기 로그인은 최신 컨테이너 로그의 주소로 진행하세요. 이 주소는 공유하지 마세요. `TS_BOOT_TIMEOUT`을 `30m`로 설정해 인증 중 60초마다 컨테이너가 종료되는 것을 방지합니다. 이 시간은 컨테이너의 시작 제한입니다. 로그인 링크가 만료되면 새로 발급하세요. 기존 프로젝트에서는 Compose 파일을 갱신한 뒤 [DSM의 프로젝트](https://kb.synology.com/ko-kr/DSM/help/ContainerManager/docker_project?version=7)에서 **작업 → 빌드**를 실행하고 **시작**하세요. 다시 시작만 하면 기존 설정이 유지됩니다. [HTTPS 인증서](https://tailscale.com/docs/how-to/set-up-https-certificates)를 발급하면 해당 기기의 전체 도메인 이름이 공개 기록에 남습니다.

브라우저에서는 작동하는 주소를 직접 여세요. 주소마다 `/api/central/identity`의 `id`를 비교하고, 로그인 전 대화 접근이 차단되고 로그인 후 같은 대화가 열리는지 확인합니다. 다른 서버, 다른 데이터 사본 또는 아직 기존 PC 서버를 가리키는 프록시를 대체 주소로 등록하면 안 됩니다.

## 4. 하나의 서버만 쓰기 가능하게 전환합니다

1. 원래 서버의 작업과 예약 실행을 확인하고 입력을 멈춥니다. 작업이 모두 끝나면 기존 자동 시작과 쓰기 프로세스를 정지합니다. 원본 폴더와 설정을 그대로 남깁니다.
2. 빈 새 출력 폴더로 `stage`를 다시 실행합니다. 이번에는 `--preview`를 뺍니다. `changed`와 `preview`가 모두 `false`여야 합니다. `verify`를 통과한 최종 사본을 2단계대로 배치합니다. 서버 ID와 워커 폴더는 최종 사본의 것으로 바꿉니다. 연습용 워커를 계속 쓰지 마세요.
3. 대화·첨부·작업 이력·사용량과 프로젝트 원본을 확인합니다. `SERVER_ID` 자리에 `status`로 확인한 최종 서버 ID를 넣습니다. 서버는 작업이 모두 끝났는지 확인하고 검증된 백업을 만든 뒤 쓰기를 허용합니다. 백업이 실패하면 읽기 전용 상태를 유지합니다.

```sh
docker compose exec -u node central node deploy/central-control.js activate SERVER_ID
docker compose exec -u node central node deploy/central-control.js status
```

## 5. 실행 PC를 연결합니다

첫 PC에는 최종 이전 폴더의 `worker`를 사용합니다. 새 설치 또는 추가 PC에는 다음 명령으로 PC마다 별도의 워커 프로필을 발급합니다. 두 번째 명령의 경로를 실제 발급 경로와 비어 있는 비공개 수신 폴더로 바꾸세요. 이 폴더를 해당 PC에만 안전하게 전달하고 전송용 사본을 정리합니다. 프로필에는 클러스터에 접근할 수 있는 암호 금고와 그 키가 함께 있습니다.

```sh
docker compose exec -u node central node deploy/central-control.js enroll SERVER_ID
docker compose cp central:/tmp/acc-worker-XXXXXX ./worker-transfer
```

실행 PC에 같은 버전의 프로그램과 사용할 모델 CLI를 설치하고 해당 계정으로 로그인합니다. 첫 줄은 최초 설정과 실행입니다. 다음에 실행할 때는 둘째 줄만 사용하세요. 등록한 주소가 하나면 `--alternatives`를 생략합니다.

```powershell
node bin/worker.js --home "D:/Private/worker" --coordinator https://lan.example.org:47873 --alternatives https://studio.example.org,https://proxy.example.org --max-jobs 2
node bin/worker.js --home "D:/Private/worker"
```

### 실행 PC의 Chrome 연결

서버와 워커를 1.11.3 이상으로 맞추고 사용할 PC에서만 아래처럼 실행합니다. 중앙 서버의 ID가 등록된 프로필이 필요합니다. 실행할 때마다 옵션을 지정하세요. 워커를 중지하면 해당 PC의 연결이 종료됩니다.

```powershell
node bin/worker.js --home "D:/Private/worker" --chrome-tabs
```

**다른 기기에서 브라우저 조작 허용**을 켜야 합니다. 기존 PC에서 켠 설정은 이전 시 유지됩니다. NAS에서 설정을 바꾸려면 직접 보낸 대화에서 모델에게 `sidePane.remoteBrowser` 변경을 요청하고 권한 모드에 따라 승인하세요. [Chrome 탭 연결](side-pane.md#chrome-탭-연결)에서 **Chrome을 사용할 PC**를 고르고 그 PC에서 코드를 입력하세요. 같은 이름이 두 개면 워커 ID도 확인하세요. 연결할 탭은 직접 선택합니다. PC의 연결 포트는 로컬에서만 열리고 워커가 기존 NAS 연결을 통해 요청과 결과를 전달합니다. 읽기 전용 이전본은 워커를 받지 않습니다.

워커는 자격 증명 없이 주소별 서버 ID와 운영 상태를 확인한 후 연결합니다. PC 폴더를 직접 연결하려면 `--bindings`로 `{"source":"C:/Projects/local-tools"}` 같은 JSON 파일을 지정하고 화면에서 해당 PC와 `source`를 고르세요. 신뢰하는 PC만 연결하세요. 워커에서 CLI가 실행할 수 있는 범위는 해당 Windows 계정과 모델의 실행 권한에 따릅니다.

## 중단과 재접속

- 실행 가능한 PC가 없으면 요청이 NAS DB에 대기합니다. 연결한 PC는 작업을 인수한 뒤에만 CLI를 시작합니다. 서버가 중간에 재시작되면 미인수 요청만 다시 배정합니다. 긴 작업에는 설정한 턴 제한 시간을 적용합니다.
- 중앙 서버를 재시작하거나 메모리에서 완료된 작업이 사라진 뒤에도 `GET /api/job?id=작업번호`로 결과를 확인할 수 있습니다. 서버는 완료 기록에서 상태를 읽고 현재 대화 기록에서 답변을 가져옵니다. 답변을 별도 보관하지 않으며 삭제한 대화의 결과는 조회할 수 없습니다. 모델의 조회 권한은 기존 대화 범위로 유지됩니다.
- 같은 탭에서 응답을 받지 못한 전송을 같은 내용으로 다시 보내면 요청 번호를 재사용합니다. 다른 기기에서 새로 보낸 지시는 별개입니다. 결과가 불명확할 때는 먼저 대기열과 작업 기록을 확인하세요. 파일 충돌 검사는 외부 서비스에서 수행한 동작을 되돌리지 않습니다.
- PC가 잠시 오프라인이면 원래 워커를 같은 프로필로 다시 연결하세요. 완료된 결과와 보내지 못한 진행 기록을 이어 보냅니다. CLI 실행 도중 PC 프로세스가 종료되면 사본을 보관하고 자동 재실행을 피합니다. 해당 PC에서 작업이 끝났음을 직접 확인한 경우에만 「중단 상태 확인」과 작업 번호로 뒤늦은 반영을 차단합니다.
- 원래 PC의 모델 세션을 쓸 수 있으면 이어갑니다. 다른 PC는 NAS에 남은 대화 이력을 사용합니다. 모델별 로컬 세션이나 구독 로그인이 기기 사이에 복제되지는 않습니다. 워커는 승인 요청과 세션에 허용된 대화 도구를 중앙 서버에 중계합니다.
- Codex 워커는 턴 종료 시 그 세션에서 시작된 하위 작업의 사용량을 읽어 NAS에 보냅니다. 사용량 원장에는 해시로 바꾼 작업 식별자, 집계 시각, 모델, 토큰 수만 넣습니다. 같은 누적치를 다시 받아도 증가분만 집계합니다.
- NAS 전체가 꺼지면 Windows 데스크톱에서는 선택해 둔 최근 발췌본을 읽거나 별도 비상 작업 공간을 열 수 있습니다. 비상 기록은 자동 합치지 않습니다. 서버 복구 후 필요한 내용만 원래 대화에 직접 전달하세요.

## 전환 취소와 전체 복구

**쓰기 전환 전**에는 시험 컨테이너만 멈추면 됩니다. 기존 서버를 멈췄다면 원래 시작 명령과 접속 주소를 복원하세요. **쓰기 전환 후**에는 원래 서버를 먼저 켜지 마세요. 새 요청을 중지하고 작업과 전송을 모두 마친 뒤 다음 절차를 따릅니다. `SERVER_ID`를 실제 값으로 바꾸세요. 마지막 세 줄은 Node.js 24가 설치되어 있고 인스턴스 폴더를 안전하게 읽을 수 있는 환경에서 실행합니다.

```sh
docker compose exec -u node central node deploy/central-control.js rollback SERVER_ID
docker compose exec -u node central node deploy/central-control.js status
docker compose stop
node ../central-data.js snapshot --from ./instance --out /private/cutover-backup
node ../central-data.js verify --out /private/cutover-backup
node ../central-data.js restore --from /private/cutover-backup --out /private/restored
```

`rollback`은 검증된 백업을 만들고 중앙 서버를 읽기 전용으로 둡니다. 스냅샷은 컨테이너가 멈춘 뒤에 만드세요. 데이터와 프로젝트 원본, 원래 키, 검증 목록을 별도 보호된 디스크에도 보관하세요. 로그인 쿠키, TLS 개인 키와 Tailscale 기기 상태는 복제하지 않습니다. `restore`는 빈 새 경로에서만 복구하며 파일과 DB를 다시 검사합니다.

- 같은 중앙 버전으로 복구하려면 기존 인스턴스를 분리해 보존하고 새 복구 폴더를 `instance`로 연결합니다. 인증서와 접속 경로를 복원한 뒤 읽기 전용으로 대조하고 다시 전환합니다. 같은 서버 ID의 복사본 두 개를 동시에 열지 마세요.
- 이전 PC 방식으로 돌아가려면 새 서버를 정지한 채 원래 시작 명령·연결 설정·프록시 대상을 복구합니다. 이전 서버에는 전환 이후의 작업이 자동 반영되지 않습니다. 보관한 새 스냅샷에서 필요한 대화와 파일을 대조하고, 각 서버의 DB를 서로 덮어쓰지 마세요.

[기존 클러스터 설명](cluster.md) · [보안과 접속 권한](security.md) · [프로그램 운영](operations.md)
