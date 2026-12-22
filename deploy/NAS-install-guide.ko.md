# NAS 기본 코디네이터와 PC 워커 설치

[English](NAS-install-guide.md) | **한국어**

> 이 글은 기존 `deploy/docker-compose.yml`용입니다. 새로 설치하려면 [NAS 중앙 서버 설정과 롤백](../docs/ko/nas-central.md)을 확인하세요. 프로젝트 크기와 작업 방식에 따라 PC에 임시 사본과 캐시 공간이 필요합니다.

모든 VCS DB(SQLite WAL)·컨텍스트 FTS5 색인·`jj`·Dolt·자료 목록·백업을 **NAS 컨테이너 내부 로컬 파일시스템**에만 두고, PC·노트북은 구독 CLI 실행 워커로만 연결하는 구성입니다.

> 확인 범위: 2026-12-09에 `deploy/`의 파일(`Dockerfile`, `docker-compose.yml`, `start-nas.js`, `vault-cli.js`)과 서버 코드에 맞춰 고쳤습니다. Synology Container Manager에서 처음부터 직접 설치해 보며 확인하지는 않았습니다. 코드로만 확인한 단계와 확인하지 못한 단계는 그 자리에 적었습니다.

## 1. 폴더 구조 (Synology Container Manager 기준)

구성 파일 `deploy/docker-compose.yml`은 빌드 경로가 `..`(저장소 맨 위)이고 볼륨 경로도 구성 파일이 있는 폴더 기준입니다. 그래서 NAS에 **저장소 사본 전체**를 두고, 구성 파일은 저장소의 `deploy/` 안에 있는 그대로 씁니다. 아래 `agentchat-vcs`는 예시 이름입니다.

```text
/volume1/docker/agentchat-vcs/      # 저장소 사본 (맨 위 폴더)
├── agentchat-secrets/
│   └── master.key          # AES-256-GCM 마스터 키 (2절 2단계에서 미리 만듦, 컨테이너에 :ro 읽기 전용 마운트)
├── deploy/
│   ├── docker-compose.yml  # Container Manager 프로젝트 파일 (build.context: ..)
│   ├── Dockerfile
│   ├── start-nas.js        # 컨테이너 시작 스크립트
│   ├── vault-cli.js        # 금고·로그인 비밀번호 명령
│   ├── data/               # SQLite WAL, FTS5, jj, Dolt, 자료 카탈로그, secrets.enc.json (처음 시작할 때 생김)
│   └── backups/            # NAS 자동 백업 저장소 (기본: 경로 전용 무결성 아카이브 AGBK03)
├── src/
└── …                       # 저장소의 나머지 파일
```

- 마스터 키(`master.key`)와 암호 금고(`secrets.enc.json`)가 분리되어 있으며, 클러스터 토큰·백업 암호·NAS 계정 암호는 금고에 암호문으로만, 웹 로그인 비밀번호는 단방향 해시로만 저장되어 **어디에도 평문으로 저장되지 않습니다.**
- `agentchat-secrets/`, `deploy/data/`, `deploy/backups/`는 `.gitignore`에 있어 git에 올라가지 않습니다.
- 이미지를 빌드할 때는 `.dockerignore`가 `deploy/data/`, `deploy/backups/`, `agentchat-secrets/`와 모든 폴더의 `*.sqlite`, `secrets.enc.json`, `*.key` 같은 파일을 뺍니다. 그래서 데이터가 생긴 뒤 이미지를 다시 빌드해도 기록, DB, 로그인 해시, 암호문 금고가 이미지 안으로 복사되지 않습니다(1.1.0에서 고침. 파일로 확인했고 빌드해 보지는 않았습니다).

## 2. Synology Container Manager에서 빌드·실행

1. 저장소를 NAS의 `/volume1/docker/agentchat-vcs`에 둡니다(예: `git clone https://github.com/timmy518/acc-studio-desktop.git /volume1/docker/agentchat-vcs`, 또는 PC에서 공유 폴더로 복사).
2. **마스터 키를 먼저 만듭니다.** 구성 파일이 `../agentchat-secrets`를 읽기 전용으로 붙이므로, 키가 없으면 컨테이너가 첫 시작 때 키를 만들지 못해 클러스터 토큰을 저장하다 오류로 끝나고, `restart: always` 때문에 다시 시작하기를 되풀이합니다(코드로 본 결과). Node 24가 있는 PC에서 NAS 공유를 연결하고, 저장소 사본 폴더에서 다음을 실행합니다. 키 파일 형식은 32바이트를 base64(또는 16진수 64자)로 적은 한 줄입니다.

   ```powershell
   node deploy\vault-cli.js init-key --master-key "<NAS_MOUNT>\docker\agentchat-vcs\agentchat-secrets\master.key"
   ```

   NAS에 SSH로 들어가 `openssl rand -base64 32`의 출력을 `agentchat-secrets/master.key`에 저장해도 같은 형식이 됩니다. 이 방법은 NAS에서 직접 해 보지 않았습니다. 키를 잃으면 금고의 값(클러스터 토큰, 백업 암호 등)을 풀 수 없으니 따로 보관합니다.
3. DSM → **Container Manager → 프로젝트 → 생성**
4. 경로에 `/docker/agentchat-vcs/deploy` 선택 → 기존 `docker-compose.yml` 사용(Container Manager가 이 파일 이름을 바로 알아보는지는 확인하지 못했습니다)
5. **빌드 및 시작** 클릭 (`Node 24 + Git + jj 0.48.0 + Dolt 2.8.0 + gh 2.69.0 + Python 3 + SQLite3` 자동 설치, amd64·arm64. 모델 CLI는 이미지에 들어가지 않습니다)
6. 상태가 `healthy`가 되면 브라우저에서 **`http://<NAS-IP>:47862/`**(대화창)으로 접속합니다. `/versions`, `/cluster`, `/backup`도 열립니다. 예전 안내의 `/versions/studio`는 지금 기본으로 닫혀 있어 404입니다(서버를 `WORK_STUDIO_UI=1`로 시작할 때만 열림).

## 3. 웹 로그인 비밀번호 & 비상 복구 코드 관리 (단방향 `scrypt` 해시)

- **첫 시작 때의 비밀번호**: 로그인 비밀번호 해시가 없으면 `start-nas.js`는 환경변수 `LIVE_VIEW_TOKEN`(6자 이상)을 처음 비밀번호로 저장하고, 없으면 **아무에게도 보여 주지 않는 무작위 비밀번호**로 정합니다. 구성 파일에는 `LIVE_VIEW_TOKEN`이 없으므로 그대로 시작하면 무작위 비밀번호가 되고, 컨테이너 로그에 `set-password`를 실행하라는 안내가 나옵니다. 그러니 첫 시작 직후 아래 방법 1로 비밀번호를 정합니다.
- 운영 토큰(`cluster.token`, 백업 암호 등)은 AES-256-GCM 암호 금고(`secrets.enc.json`)에 보관됩니다.
- **웹 로그인 비밀번호와 1회용 비상 복구 코드**는 복호화 자체가 불가능한 **단방향 `scrypt` 해시**(`deploy/data/handoff/state/login-auth.json`, 컨테이너 안에서는 `/data/handoff/state/login-auth.json`)로만 저장됩니다.
- 비밀번호를 변경하면 **컨테이너를 재시작하지 않아도 즉시 반영**되며, 기존 로그인과 15분 잠금(10번 틀리면 걸림)이 자동으로 초기화됩니다.

```bash
# 방법 1 (Synology DSM → Container Manager → 컨테이너 agentchat-vcs → 터미널 → bash)
node /app/deploy/vault-cli.js set-password

# 방법 2 (PC PowerShell에서 NAS 마운트 경로로 직접 재설정, 저장소 사본 폴더에서 실행)
node deploy\vault-cli.js set-password --state "<NAS_MOUNT>\docker\agentchat-vcs\deploy\data\handoff\state"

# 상태 확인 (평문·일부 글자 절대 미출력)
node /app/deploy/vault-cli.js status
```

- **외부 비상 복구**: `set-password` 최초 실행(또는 로그인 후 「도구 ▾」 → 「🔑 접속」 → 「복구 코드 발급」) 시 1회용 복구 코드(`XXXX-XXXX-XXXX-XXXX`)가 한 번 표시됩니다. 외부에서 비밀번호를 잊었을 때 로그인 화면의 **「비밀번호를 잊으셨나요? 복구 코드로 재설정」**에서 바로 새 비밀번호로 바꿀 수 있습니다.
- 복구 코드까지 분실했다면 위 **방법 1(DSM 터미널)** 또는 **방법 2(집 PC)**로 언제든 강제 재설정할 수 있습니다.

## 4. Windows PC / 노트북을 연산 워커로 연결 (로컬 디스크 점유 거의 0)

워커로 쓸 기기에는 저장소 사본, Node 24, 그 기기에서 돌릴 CLI(로그인까지)가 있어야 합니다. PC에서 최초 1회 실행하면 클러스터 토큰이 PC의 로컬 AES-256-GCM 금고에 암호화 보관되며, 이후에는 인자 없이 실행됩니다. 아래 명령은 저장소 사본 폴더에서 실행합니다(`npm run worker -- …`로 써도 같습니다).

```powershell
# 방법 A: NAS 공유 폴더의 금고에서 토큰을 직접 복호화해 연결 (토큰 복사 불필요)
node bin/worker.js --coordinator http://<NAS-IP>:47862 --vault-state <NAS마운트>\docker\agentchat-vcs\deploy\data\handoff\state --master-key <NAS마운트>\docker\agentchat-vcs\agentchat-secrets\master.key

# 방법 B: 원격 노트북(Tailscale 등)에서 최초 1회 토큰 지정 후 로컬 금고에 암호화 저장
node bin/worker.js --coordinator http://<NAS-Tailscale-IP>:47862 --token <CLUSTER_TOKEN> --max-jobs 3

# 2회차부터는 이 한 줄만 실행
node bin/worker.js
```

- 방법 B의 토큰 값: 컨테이너가 처음 만든 토큰은 금고에만 있고 화면(`/cluster`의 연결 명령도 `<CLUSTER_TOKEN>` 자리표시)이나 `vault-cli.js`로 꺼내 볼 수 없습니다. 방법 B를 쓰려면 토큰을 직접 정합니다. 컨테이너 터미널에서 `node /app/deploy/vault-cli.js set cluster.token --value <새 토큰>`을 실행한 뒤 컨테이너를 다시 시작하거나, 구성 파일의 `environment`에 `CLUSTER_TOKEN=<새 토큰>`을 넣고 다시 시작하면 `start-nas.js`가 그 값을 쓰고 금고에 저장합니다(코드로 본 결과). 이미 붙어 있던 워커는 새 토큰으로 다시 연결해야 합니다.
- PC 워커는 작업할 때만 OS 임시 폴더에 해당 분기를 클론해 Claude/Codex/Antigravity를 실행하고, 변경본을 Smart HTTP Git으로 NAS에 푸시한 뒤 임시 폴더를 즉시 삭제합니다.
- PC를 끄면 NAS에 연결된 다른 PC/노트북 워커로 자동 페일오버됩니다.
