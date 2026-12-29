# 로그인·외부 접속·암호 금고

[English](../en/security.md) | **한국어**

> 2026-12-29 기준 · 1.10.0

이 PC에서 연 창은 로그인 없이 열리고, 다른 기기는 비밀번호로 로그인해야 합니다. 이 문서는 로그인 쿠키와 실패 잠금, 비밀번호 방식 두 가지와 바꾸는 법, `--lan`·`--proxy`·`--tunnel-port`의 뜻과 주의, 운영 비밀값을 담는 암호 금고, 커밋하면 안 되는 파일과 푸시 전 점검을 다룹니다. 휴대폰 등 밖에서 접속하는 길(같은 네트워크, Tailscale, Funnel, NAS 역방향 프록시)은 [remote-access.md](remote-access.md)에 있습니다.

## 목차

- [누가 로그인 없이 여는지](#누가-로그인-없이-여는지)
- [로그인 쿠키](#로그인-쿠키)
- [실패 잠금](#실패-잠금)
- [로그인한 기기 관리 (접속)](#로그인한-기기-관리-접속)
- [비밀번호 방식 두 가지](#비밀번호-방식-두-가지)
- [비밀번호 파일 방식](#비밀번호-파일-방식)
- [해시 방식과 1회용 복구 코드](#해시-방식과-1회용-복구-코드)
- [금고 명령 (deploy/vault-cli.js)](#금고-명령-deployvault-clijs)
- [--lan과 --proxy](#--lan과---proxy)
- [요청 위조 방지](#요청-위조-방지)
- [옆 패널의 파일 보기](#옆-패널의-파일-보기)
- [변경 비교와 작업 기록](#변경-비교와-작업-기록)
- [옆 패널의 터미널과 브라우저](#옆-패널의-터미널과-브라우저)
- [암호 금고](#암호-금고)
- [클러스터와 백업](#클러스터와-백업)
- [같은 PC에서 도는 모델 턴](#같은-pc에서-도는-모델-턴)
- [커밋하면 안 되는 파일](#커밋하면-안-되는-파일)
- [푸시 전 점검](#푸시-전-점검)
- [화면 문구와 실제가 다른 곳](#화면-문구와-실제가-다른-곳)
- [관련 문서](#관련-문서)
- [근거 코드](#근거-코드)

## 누가 로그인 없이 여는지

- **이 PC의 브라우저와 도우미:** 다음을 모두 만족하는 요청만 로그인 없이 통과하고, 이 PC에서만 되는 일(「항상 허용」, 「무중단 적용」, 「서버 다시 시작」, 비밀번호 보기·새로 만들기, 자동 백업 설정 등)을 할 수 있습니다.
  - `127.0.0.1`(127.x 전부)이나 `::1`에서 왔습니다.
  - `Host` 헤더(주소창 이름)가 `localhost`, `127.0.0.1`, `[::1]` 중 하나입니다. 이 PC의 브라우저는 늘 이렇게 보내고, 같은 PC의 HTTP 프록시·터널은 방문자가 친 바깥 이름을 넘깁니다. 자기 이름을 127.0.0.1로 바꿔 접근하는 웹 페이지(DNS 리바인딩)도 이것으로 막힙니다.
  - 전달 헤더(`X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `Forwarded`, `Via`, `X-Real-IP`, `CF-Connecting-IP`, `True-Client-IP`, `Tailscale-Funnel-Request` 등)가 하나도 없습니다. `--proxy`와 상관없이 봅니다.
  - 터널 포트(`--tunnel-port`)로 들어오지 않았습니다. 터널 포트로 들어온 요청은 무엇이 붙어 있든 다른 기기입니다.

  1.2.1까지는 `127.0.0.1`에서 오기만 하면 통과했고, 전달 헤더는 `--proxy`일 때만 봤습니다. 그래서 같은 PC의 터널을 `--proxy` 없이 쓰면 바깥 방문자가 비밀번호 없이 들어오고 「접속」의 비밀번호까지 받을 수 있었습니다.
- **다른 기기:** 로그인 쿠키가 있어야 합니다. 없으면 화면 주소(`/`)는 로그인 화면(`/login`)으로 넘어가고, API는 401을 돌려줍니다.
  - 로그인이 유효한 상태에서 `/login`을 다시 열면 같은 서버의 대화창(`/`)으로 돌아갑니다. 다른 탭에서 먼저 로그인했거나 재연결 중에 세션이 복원된 경우에도 마찬가지입니다. 링크에 붙은 이동 주소는 사용하지 않습니다.
- 서버가 `--lan` 없이 `127.0.0.1`에서만 들으면 다른 기기는 아예 접속할 수 없습니다.

<p align="center">
  <img src="../images/ko/dark/login.png" alt="비밀번호 파일 방식의 로그인 화면" width="460">
</p>

<p align="center">
  <img src="../images/ko/dark/login-hash.png" alt="해시 방식의 로그인 화면: 「비밀번호를 잊으셨나요? 복구 코드로 재설정」이 더 있습니다" width="460">
</p>

## 로그인 쿠키

| 항목 | 값 |
|---|---|
| 이름 | `agentchat` |
| 값 | 로그인할 때마다 새로 만드는 무작위 세션 번호(24바이트). 비밀번호 자체는 쿠키에 넣지 않습니다 |
| 속성 | `HttpOnly`, `SameSite=Lax`, `Path=/` |
| `Secure` | `--proxy`이거나 터널 포트로 들어온 요청이 믿는 프록시를 거쳤고, 프록시가 `X-Forwarded-Proto: https`를 붙였을 때만 |
| 유효 기간 | 로그인한 때부터 30일. 쓰는 동안 늘어나지 않습니다 |
| 저장 위치 | 서버 상태 폴더의 `webchat-logins.json` (만든 시각, 접속 주소, 브라우저 정보 앞 120자, 마지막 사용 시각) |

- 마지막 사용 시각은 10분에 한 번까지만 고쳐 씁니다.
- 로그인 세션 번호만 통과합니다. 1.2.1까지는 비밀번호 파일 방식이고 `--proxy`가 없으면 쿠키 값이 비밀번호와 같아도 통과했습니다. 이 경로는 요청마다 비밀번호를 대조하면서 실패를 세지 않아, 잠금 없이 비밀번호를 맞혀 볼 수 있었으므로 1.3.0에서 없앴습니다.
- 로그인 세션 파일은 자동 백업에 넣지 않습니다([backup.md](backup.md)).
- `webchat-logins.json`과 비밀번호 파일(`TOKEN_FILE`)은 임시 파일을 `0o600`으로 만들고 이름을 바꿔 원자적으로 교체합니다. 쿠키의 `decodeURIComponent`가 실패하면 해당 값을 건너뜁니다. 로그인 세션이 해제되면 해당 세션의 이벤트 스트림(SSE)도 닫습니다.

## 실패 잠금

- **같은 주소에서 15분 안에 10번** 틀리면 그 주소를 **15분** 잠급니다. IPv6 주소는 앞 64비트(/64)가 같으면 한 주소로 셉니다. 집 인터넷 하나가 보통 /64를 통째로 받아, 시도마다 주소를 바꿀 수 있기 때문입니다. 옛 README의 "5회"는 틀린 값입니다.
- **모든 주소를 합쳐 15분 안에 30번** 틀리면 **15분** 동안 다른 기기의 비밀번호 입력을 모두 거절합니다(맞는 비밀번호도). 주소를 바꿔 가며 맞혀 보는 것을 막기 위해서입니다. 대신 누군가 계속 틀리면 그동안 새 기기로 로그인할 수 없습니다. 이미 로그인한 기기와 이 PC의 창은 그대로 씁니다. 횟수는 환경변수 `AGENTCHAT_LOGIN_GLOBAL_LIMIT`로 바꾸고, `0`이면 끕니다.
- 잠긴 동안 로그인 요청은 429로 거절되고, 화면에 "시도가 너무 많습니다. 15분 뒤 다시 시도하거나 복구/재설정하세요."가 뜹니다.
- 해시 방식의 복구 코드 입력 실패도 같은 횟수에 들어갑니다. `loginLimit`은 `/api/auth/change-password`와 `/api/auth/recovery-code`에서 현재 비밀번호를 확인할 때도 적용합니다. `recoverWithCode`는 복구 코드를 대조하기 전에 새 비밀번호 형식을 확인합니다.
- 맞는 비밀번호로 로그인하면 그 주소의 실패 횟수를 지웁니다(모든 주소를 합친 횟수는 그대로).
- 잠금 기록은 서버 메모리에만 있습니다. 서버를 다시 시작하면 사라집니다. 해시 방식에서 비밀번호 파일(`login-auth.json`)이 바뀌어도 모두 풀립니다.
- "주소"는 보통 접속한 기기의 IP입니다. `--proxy`이거나 터널 포트로 들어온 요청이 믿는 프록시를 거쳤으면, 프록시가 덧붙인 `X-Forwarded-For`의 마지막 값을 씁니다([접속 주소와 믿는 프록시](#접속-주소와-믿는-프록시)).
- 서버 콘솔에 "로그인 실패 N회: <주소>"와 잠글 때 "→ 15분 잠금"이 찍힙니다. 모든 주소를 합친 제한에 걸리면 "· 모든 주소를 합쳐 15분 안에 30회 틀려 15분 동안 다른 기기의 로그인을 모두 막습니다"가 붙습니다.

## 로그인한 기기 관리 (접속)

「도구 ▾」 → 「접속」을 엽니다. 이 메뉴가 보이는 조건과 내용은 비밀번호 방식에 따라 다릅니다.

| | 비밀번호 파일 방식 | 해시 방식 |
|---|---|---|
| 메뉴가 보이는 곳 | 이 PC의 창, 서버가 `--lan`, `--proxy`, `--tunnel-port` 중 하나로 떠 있을 때만 | 이 PC와 로그인한 다른 기기 모두 |
| 보이는 것 | 현재 비밀번호와 「복사」, 로그인된 기기 수, 비밀번호 파일 경로, 같은 네트워크 주소 | 인증 방식, 로그인된 기기 수, 복구 코드 등록 여부 |
| 다른 기기 모두 로그아웃 | 「비밀번호 새로 만들기 (모든 기기 로그아웃)」 | 「다른 기기 모두 로그아웃」 (지금 기기는 남음) |
| 비밀번호 바꾸기 | 비밀번호 파일 첫 줄을 고침 | 「비밀번호 변경」 |
| 무중단 적용, 화면만 적용 | 이 PC에서만 가능 | 이 PC에서만 가능 |
| 그 밖 | 「서버 다시 시작」([operations.md](operations.md#서버-다시-시작)) | 「복구 코드 발급」 |

- 기기마다 따로 보고 끊는 목록은 없습니다. 로그인된 기기의 **수**만 보이고, 끊을 때는 한꺼번에 끊습니다.
- 다른 기기에서는 「도구 ▾」 아래쪽 「⎋ 로그아웃」으로 그 기기만 로그아웃합니다. 이 PC의 창에는 이 버튼이 없습니다.

<p align="center">
  <img src="../images/ko/dark/chat-panel-access-hash.png" alt="이 PC의 해시 방식 접속 패널에서 로그인된 기기 수, 다른 기기 모두 로그아웃, 무중단 적용, 화면만 적용, 비밀번호 변경, 복구 코드 발급" width="464">
</p>

## 비밀번호 방식 두 가지

| | 비밀번호 파일 방식 (기본) | 해시 방식 |
|---|---|---|
| 저장 | 비밀번호 원문을 파일 첫 줄에 | scrypt 단방향 해시만 `login-auth.json`에 |
| 켜지는 조건 | 아래 조건이 아닐 때 | 서버 시작 때 환경변수 `LIVE_VIEW_AUTH_MODE=hash`이거나, 상태 폴더의 `login-auth.json`에 비밀번호가 있을 때 |
| 비밀번호 보기 | 이 PC 창의 「접속」 | 볼 수 없음 |
| 잊었을 때 | 이 PC에서 파일을 열어 봄 | 복구 코드, 또는 이 PC·서버에서 금고 명령 |
| 작성자 환경 | 이 방식을 씀 | 쓰지 않음 |

방식은 **서버를 시작할 때 한 번** 정해집니다. 비밀번호 파일 방식으로 돌고 있는 서버에서 `login-auth.json`을 만들어도, 서버를 다시 시작해야 해시 방식으로 바뀝니다. `npm run start:pc`는 상태 폴더에 해시 비밀번호가 있으면 `LIVE_VIEW_AUTH_MODE=hash`를 켜고 서버를 띄웁니다.

## 비밀번호 파일 방식

- **위치:** `<비밀번호 폴더>\password.txt`. 폴더는 기본으로 `<프로그램 폴더>\access\`이고, 환경변수 `LIVE_VIEW_TOKEN_DIR`로 바꿉니다(`npm run start:pc`는 `<데이터>\access\`, `npm run lab`은 `lab-data\access\`). 같은 폴더에 설명 파일 `README.txt`(영어 다음 한국어)가 생깁니다.
- **1.3.0까지의 이름에서 옮기기:** 1.3.0까지는 기본 폴더가 `<프로그램 폴더>\접속용 비밀번호\`, 파일이 `비밀번호.txt`와 `읽어주세요.txt`였습니다. 서버는 시작할 때 한 번 옛 배치를 찾아 새 이름으로 옮기고, 다른 기기가 알던 비밀번호를 그대로 씁니다. 사용자가 할 일은 없습니다.
  - `access\` 폴더가 없고 바로 옆에 `접속용 비밀번호\`가 있으면 그 폴더의 이름을 `access`로 바꿉니다.
  - `password.txt`에 비밀번호가 없으면 옛 `비밀번호.txt`(새 폴더 안, 그다음 옛 폴더 안 순서)의 이름을 `password.txt`로 바꿉니다. 이름을 바꾸지 못하면 비밀번호를 `password.txt`에 옮겨 적고 옛 파일을 지웁니다.
  - `password.txt`에 이미 비밀번호가 있으면 그것이 이깁니다. 옛 비밀번호 파일은 건드리지 않고 남깁니다.
  - 옛 설명 파일 `읽어주세요.txt`는 지우고, 비게 된 옛 폴더도 지웁니다.
  - 모든 단계는 같은 부모 폴더 안에서 이름만 바꿉니다(다른 드라이브로 복사하지 않습니다). `password.txt`를 쓸 수도 없으면 서버는 옛 파일을 계속 읽고 지켜보므로 로그인이 막히지 않습니다. 무엇을 했는지는 서버 콘솔에 찍힙니다.
- **로그인 화면의 안내:** 비밀번호 칸 아래에 "비밀번호: 프로그램 폴더의 `access\password.txt` 첫 줄"이 보입니다. 비밀번호 폴더가 프로그램 폴더 밖에 있으면(`npm run start:pc` 등) "비밀번호: 서버 PC의 `…\agentchat-vcs-local\access\password.txt` 첫 줄"처럼 마지막 폴더 둘과 파일 이름만 보입니다. 로그인하기 전에 보이는 화면이라 전체 경로(사용자 이름이 든 폴더 등)는 보여 주지 않습니다.
- **처음:** 서버를 처음 띄울 때 파일이 없으면 무작위 비밀번호(12자)를 만들어 씁니다. 예전 위치(상태 폴더의 `webchat-token.txt`)에 있던 비밀번호는 옮겨 오고 옛 파일을 지웁니다.
- **바꾸기:**
  - 파일 첫 줄을 원하는 문자열로 고쳐 저장합니다. 서버가 다음 요청 때 바뀐 것을 알아채 새 비밀번호를 쓰고, 다른 기기를 모두 로그아웃시킵니다. 다시 시작할 필요가 없습니다.
  - 이 PC 창의 「접속」 → 「비밀번호 새로 만들기 (모든 기기 로그아웃)」를 누르면 무작위 비밀번호(16자)로 바꾸고 모든 기기를 로그아웃시킵니다.
- **잊었을 때:** 이 PC에서 파일을 열거나 「접속」에서 봅니다.
- 환경변수 `LIVE_VIEW_TOKEN`으로 비밀번호를 줄 수도 있습니다(자세한 우선순위는 [settings-env.md](settings-env.md)).
- 원문이 파일에 있으므로 이 PC의 파일을 읽을 수 있는 사람과 프로그램은 비밀번호를 압니다.

## 해시 방식과 1회용 복구 코드

### 저장 방식

- 비밀번호는 scrypt(N=16384, r=8, p=1, 32바이트, 무작위 솔트 16바이트) 해시로만 저장합니다. 원문은 파일·로그·API 응답 어디에도 남기지 않습니다. 검증할 때는 저장된 scrypt 매개변수도 제한합니다. N은 1,024~1,048,576 사이의 2의 거듭제곱, r은 1~32, p는 1~16이어야 하고 키 길이는 저장된 해시 길이와 지정한 길이에 모두 맞아야 합니다.
- 비밀번호는 앞뒤 공백을 뺀 뒤 6자 이상 256자 이하여야 합니다.
- 복구 코드는 `XXXX-XXXX-XXXX-XXXX` 꼴 16글자입니다(헷갈리는 0·O·1·I를 뺀 32글자 중에서). 이것도 해시로만 저장하고, 발급할 때 **한 번만** 보여 줍니다.

### 처음 설정

해시 방식에는 화면에서 첫 비밀번호를 정하는 곳이 없습니다. 금고 명령으로 정합니다.

```bash
node deploy/vault-cli.js set-password --state "<상태 폴더>"
```

- `<상태 폴더>`는 서버의 상태 폴더입니다: `npm start`면 `<프로그램 폴더>\handoff\state`, `npm run start:pc`면 `%LOCALAPPDATA%\agentchat-vcs-local\handoff\state`.
- 새 비밀번호를 두 번 묻고(화면에 `*`로 표시), 복구 코드가 아직 없으면 하나 만들어 한 번 보여 줍니다.
- 이미 해시 방식으로 도는 서버는 파일이 바뀐 것을 알아채 다시 시작하지 않아도 새 비밀번호를 쓰고, 모든 기기를 로그아웃시키고 잠금을 풉니다. 비밀번호 파일 방식으로 돌던 서버는 다시 시작해야 해시 방식이 됩니다.

### 바꾸기

- 「접속」 → 「비밀번호 변경」에 현재 비밀번호와 새 비밀번호(6자 이상, 두 번)를 넣고 「변경」. 지금 기기는 로그인을 유지하고 다른 기기는 모두 로그아웃됩니다.
- 「외부 비상 복구 코드 (1회용)」에 현재 비밀번호를 넣고 「복구 코드 발급」(이미 있으면 「복구 코드 새로 발급 (기존 폐기)」). 새 코드를 한 번 보여 주고 이전 코드는 쓸 수 없게 됩니다.

### 잊었을 때

1. **복구 코드가 있으면:** 로그인 화면에서 「비밀번호를 잊으셨나요? 복구 코드로 재설정」을 누르고 복구 코드와 새 비밀번호를 넣습니다. 성공하면 비밀번호가 바뀌고, 다른 기기는 모두 로그아웃되며, 지금 기기는 로그인되고, **새 복구 코드**가 한 번 보입니다. 쓴 코드는 다시 쓸 수 없습니다.
2. **복구 코드도 없으면:** 서버가 도는 PC(또는 컨테이너)에서 금고 명령 `set-password`를 실행합니다. 이 PC의 창은 로그인 없이 열리므로, 이 PC 앞에 있다면 `set-password`로 새로 정하면 됩니다.

## 금고 명령 (deploy/vault-cli.js)

실제 경로는 `<프로그램 폴더>\deploy\vault-cli.js`입니다. NAS Docker 컨테이너 안에서는 `/app/deploy/vault-cli.js`입니다.

```bash
node deploy/vault-cli.js <명령> [항목 이름] [--state <상태 폴더>] [--master-key <키 파일>]
```

- `--state`를 주지 않으면 환경변수 `AGENTS_STATE_DIR`, 그것도 없으면 `/data/handoff/state`(컨테이너용 값)를 씁니다. PC에서는 `--state`를 꼭 줍니다.
- `--master-key`는 금고 마스터 키 파일을 직접 가리킵니다(환경변수 `AGENTCHAT_MASTER_KEY_FILE`과 같음).
- 비밀값의 원문, 일부 글자, 길이를 출력하지 않습니다. 예외는 새로 만든 복구 코드 한 번입니다.

| 명령 | 하는 일 |
|---|---|
| `status` | 금고 상태(마스터 키 유무, 키 ID, 저장된 항목 이름, 금고·키 경로)와 로그인 해시 상태 |
| `auth-status` | 로그인 해시 상태만 |
| `set-password` | 로그인 비밀번호를 해시로 저장. 복구 코드가 없으면 하나 발급. `--new-recovery`면 있어도 새로 발급. `--stdin`이나 터미널이 아닌 입력이면 표준 입력 첫 줄을, 환경변수 `VAULT_NEW_PASSWORD`가 있으면 그 값을 씀. `--json`이면 JSON으로 출력 |
| `reset-recovery` | 복구 코드 새로 발급(기존 폐기). 비밀번호가 먼저 있어야 함 |
| `init-key` | 마스터 키가 없으면 만듦 |
| `set <이름> --value <값>` | 금고에 비밀값 저장(값은 환경변수 `VAULT_SECRET_VALUE`로도). `live_view.token`은 거절 |
| `delete <이름>` | 금고 항목 지우기 |
| `ensure-nas-tokens` | 클러스터 토큰이 없으면 만들고, 로그인 비밀번호가 없으면 무작위로 정함. 이때 정한 비밀번호는 **어디에도 보여 주지 않으므로** 곧바로 `set-password`로 다시 정해야 합니다 |

## --lan과 --proxy

| 인수 | 같은 뜻의 환경변수 | 하는 일 |
|---|---|---|
| `--lan` | `LIVE_VIEW_HOST=0.0.0.0` (또는 `::`) | 모든 주소에서 듣습니다. 같은 네트워크·VPN의 기기가 접속할 수 있고, 로그인이 필요합니다. 콘솔과 「접속」에 이 PC의 네트워크 주소가 나옵니다 |
| `--proxy` | `LIVE_VIEW_PROXY=1` | 앞에 역방향 프록시가 있다고 봅니다. 믿는 프록시 주소에서 온 요청은 접속 주소를 프록시가 덧붙인 헤더에서 읽고, HTTPS로 전달되면 쿠키에 `Secure`를 붙입니다. 이 PC 판정은 이 인수와 상관없습니다(전달 헤더가 붙은 요청은 늘 다른 기기) |
| `--tunnel-port=<포트>` | `AGENTCHAT_TUNNEL_PORT=<포트>` | `127.0.0.1:<포트>`에서 한 번 더 듣습니다. 이 포트로 들어온 요청은 모두 다른 기기로 봅니다. 이 PC에서 도는 터널(Tailscale Serve·Funnel, cloudflared 등)을 이 포트로 보냅니다. 이 포트에서는 `--proxy` 없이도 터널이 붙인 헤더로 접속 주소를 읽습니다. 값은 `=`로 붙여 씁니다(띄어 쓰면 서버가 시작하지 않음). 서버 포트와 같은 값은 받지 않습니다 |

`--lan` 없이 `LIVE_VIEW_HOST`에 특정 주소를 주면 그 주소에서만 듣습니다. 실행 방식별 기본값은 [getting-started.md](getting-started.md#실행-방식-네-가지)에 있습니다. `npm run start:pc`는 항상 `--lan --proxy`로 뜹니다.

### 접속 주소와 믿는 프록시

`--proxy`가 켜져 있거나 요청이 터널 포트로 들어왔을 때, 서버는 연결해 온 주소가 **믿는 프록시**일 때만 접속 주소를 요청 헤더에서 읽습니다. 그 밖의 요청은 헤더를 무시하고 연결해 온 주소를 씁니다.

- **믿는 프록시:** 환경변수 `AGENTCHAT_TRUSTED_PROXIES`에 쉼표로 적은 주소나 범위(예: `192.0.2.10, 198.51.100.0/24`)입니다. 없으면 사설망 주소 전부(10.x, 172.16~31.x, 192.168.x, 100.64~127.x, 링크 로컬, IPv6 사설·링크 로컬)를 믿습니다. 이 PC(루프백)는 늘 믿습니다. 주소로 읽지 못한 값은 빼고 서버 콘솔에 알립니다.
- **읽는 헤더:** 기본은 `X-Forwarded-For`의 **마지막 값**입니다. 바로 앞의 프록시가 덧붙이거나 새로 쓴 값이고, 그보다 앞쪽 값은 방문자가 마음대로 적을 수 있습니다. 프록시가 다른 헤더 하나로만 주소를 준다면 `AGENTCHAT_CLIENT_IP_HEADER`에 그 이름(예: `cf-connecting-ip`, `x-real-ip`)을 줍니다. HTTPS 여부는 믿는 프록시가 보낸 `X-Forwarded-Proto`에서 오른쪽 끝의 비어 있지 않은 값으로 판단합니다.
- 1.2.1까지는 `CF-Connecting-IP`, `X-Forwarded-For`의 **첫 값**, `X-Real-IP` 순서로 읽었고, 연결해 온 주소가 프록시인지도 보지 않았습니다. 그래서 프록시 뒤에서도 방문자가 시도마다 이 값을 바꿔 주소별 잠금을 피할 수 있었습니다.

주의:

- 믿는 프록시를 기본값(사설망 전부)으로 두고 `--lan`으로 열면, 같은 네트워크의 기기가 서버에 바로 붙어 `X-Forwarded-For`를 꾸며 주소별 잠금을 피할 수 있습니다. 프록시 주소를 `AGENTCHAT_TRUSTED_PROXIES`에 적어 좁힙니다. 모든 주소를 합친 제한은 그래도 걸립니다.
- 앞에 프록시가 없으면 `--proxy`를 켜지 않습니다. 같은 네트워크나 VPN으로만 쓰면 `--lan`만 씁니다.
- 같은 PC에서 도는 HTTP 프록시·터널을 거친 요청은 `--proxy`와 상관없이 다른 기기로 보입니다. TCP를 그대로 넘기는 터널(`tailscale funnel --tcp`, `ssh -R` 등)은 서버가 알아챌 수 없으므로 반드시 터널 포트로 보냅니다([remote-access.md](remote-access.md)).

## 요청 위조 방지

- 모든 요청에서 `Origin` 헤더가 있으면 `http://<Host>`나 `https://<Host>`와 같아야 합니다. 다르면 403 `forbidden`입니다.
- 상태를 바꾸는 POST 요청에는 `X-Agent-Chat: 1` 헤더가 있어야 합니다. 화면은 이 헤더를 붙여 보냅니다. `/api/login`, `/api/logout`, `/api/restart`, `/api/token/rotate`에도 필요합니다.
- 응답에는 `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`를 붙입니다.
- 무중단 적용, 화면만 적용, 서버 다시 시작, 비밀번호 새로 만들기는 서버 PC에서만 가능합니다. 백업 관리와 금고 상태의 NAS 예외는 [클러스터와 백업](#클러스터와-백업)을 참고하세요.
- 무중단 적용 상태 조회(`GET /api/reload`)와 적용(`POST /api/reload` 또는 `POST /api/reload/window`, JSON 본문 `{}`)은 모두 창 인증과 출처 검사를 통과한 이 PC의 요청에만 허용하며 `X-Agent-Chat: 1` 헤더가 필요합니다. 다른 기기에서는 로그인 후에도 사용할 수 없습니다. 경로나 URL, 강제 적용 옵션은 받지 않습니다. 소스는 서버 권한으로 실행되므로 신뢰하는 파일만 사용하세요. 앱이 관리하는 독립 실행 서버는 [데스크톱 설정 → 업데이트](desktop.md#웹판과-windows-앱-업데이트)에서 갱신하세요.
- 서버는 설치 폴더의 코드를 읽으므로 신뢰할 수 있는 변경만 배포하세요. 요청으로 파일 경로나 URL을 지정할 수 없습니다. 서버 시작 방식이나 인증·저장소를 변경한 경우에는 [일반 재시작](operations.md#서버-다시-시작)이 필요합니다.
- `hooks/handoff.js`는 로컬 기록의 모델 이름·역할·시각·세션 ID 등 필드를 검사합니다. `shared-log.js`는 잘못된 행을 걸러 내고 형식이 잘못된 모델 이름을 대체합니다. `web/chat.html`과 `web/versions.html`은 기록에서 읽은 이름과 속성값 등을 HTML에 넣기 전에 이스케이프합니다.
- 분할 업로드는 파일당 512 MiB, 동시 전송 32개(목록 포함), 목록당 10,000개 항목으로 제한합니다. `open-session.js`는 Claude 앱 링크의 `sessionId`를 `^[0-9a-zA-Z_-]{1,128}$`로 검사합니다. 터미널을 여는 임시 `.cmd`는 UUID 이름으로 새로 만들고 15초 뒤 삭제를 시도합니다.

## 옆 패널의 파일 보기

대화창 오른쪽의 옆 패널은 답 안의 파일 링크와 「바뀐 파일」을 탭으로 엽니다(화면과 사용법은 [옆 패널](side-pane.md)). 파일 내용은 서버가 `GET /api/file?conv=<대화>&path=<파일>[&cwd=<기준 폴더>][&reveal=1]`로 하나씩 내주고, 그림은 `GET /api/file/raw`로 보냅니다. 로그인 검사(위 절들)를 통과한 요청만 여기까지 옵니다. 서버는 폴더 목록을 내주지 않습니다.

**열 수 있는 파일.** 진짜 경로로 판단합니다. 바로가기·링크, `..`, 대소문자, 8.3 짧은 이름은 모두 풀어서 비교합니다. `file-view.js`는 `fs.realpathSync.native`를 호출하기 전에 허용 범위에 없는 UNC 공유와 이를 가리키는 `file://` 경로를 거절합니다.

- 그 대화의 작업 폴더(그 대화의 턴들이 돈 폴더) 아래의 파일
- 등록된 모든 프로젝트 폴더 아래의 파일
- 그 대화의 턴 기록(`turn-files.jsonl`과 작업 기록의 바뀐 파일)에 이름이 나온 파일. 위 폴더 밖에 있어도 됩니다
- 상대 경로는 요청의 `cwd`, 이어서 위 폴더들을 기준으로 찾습니다. 그 밖의 파일은 "이 대화의 작업 폴더, 등록된 프로젝트 폴더, 턴 기록에 나온 파일만 열 수 있습니다."로 거절합니다(403). 폴더를 열려고 하면 "폴더는 열 수 없습니다. 파일을 골라 주세요."입니다.

**어떤 경우에도 열지 않는 것.** 아래 경로 안의 파일은 범위 안에 있어도, 이 PC의 창이라도 "이 파일은 열 수 없습니다(서버의 비밀번호·상태 폴더)."로 거절합니다.

- 서버의 상태 폴더(로그인 세션, 해시 비밀번호, 금고 파일 등이 있는 `<상태 폴더>`)
- `file-scope.js`의 `never()`가 차단하는 별도 작업 상태 폴더(`WORK_STATE_DIR`)와 `cli-accounts` 폴더
- 로그인 비밀번호 폴더(`<프로그램 폴더>\access` 또는 `LIVE_VIEW_TOKEN_DIR`)와 1.3.0까지의 `접속용 비밀번호` 폴더
- 프로그램 폴더의 `option-a.local.json`과 서버 상태 폴더 및 작업 기록 상태 폴더의 `backup-settings.json`
- 두 상태 폴더의 금고 파일과 마스터 키. 기본 위치를 쓰면 `agentchat-secrets` 폴더 전체를 차단합니다. `AGENTCHAT_VAULT_FILE`과 `AGENTCHAT_MASTER_KEY_FILE`로 경로를 정하면 해당 파일을 차단합니다

**비밀로 보이는 이름.** 작업 기록과 같은 규칙(`src/versions/version-inputs.js`의 `sensitive`, `src/versions/file-journal.js`의 `secretDir`·`privateFile`)으로 거릅니다. 경로 어딘가에 `.ssh`, `.aws`, `.codex`, `.claude`, `.gemini`, `agentchat-secrets`, `handoff` 같은 폴더가 있거나, 파일 이름이 `.env` 꼴이거나 `password`, `비밀번호`, `credentials`, `secret`, `master.key`, `login-auth` 같은 말을 담은 경우입니다.

- 이 PC에서 연 창: "비밀값이 들어 있을 수 있는 파일입니다. 확인한 뒤에 엽니다."와 「확인하고 열기」 단추가 보입니다. 누르면 경로를 보여 주며 한 번 더 묻고, 「열기」를 골라야 `reveal=1`로 다시 읽어 엽니다.
- 다른 기기에서 연 창: "비밀값이 들어 있을 수 있는 파일은 이 PC에서 연 창에서만 볼 수 있습니다."로 거절합니다. 확인 단추도 없습니다.

**크기와 형식.**

- 글 파일은 앞 2MB까지만 보냅니다. 화면은 256KB가 넘으면 색 구분 없이, 50,000줄이 넘으면 앞 50,000줄만 그리고, Markdown 미리보기는 512KB까지입니다.
- UTF-8(BOM 포함), UTF-16(BOM 있음), 옛 한국어 Windows 코드 페이지(EUC-KR) 글을 읽습니다. 그 밖의 이진 파일은 크기와 종류만 보여 주고 내용은 보내지 않습니다.
- 그림(png, jpg, gif, webp, svg)은 10MB까지 `/api/file/raw`로 보냅니다. `X-Content-Type-Options: nosniff`와 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`를 붙이므로, svg를 탭에서 따로 열어도 그 안의 스크립트는 돌지 않습니다.
- `/api/file`의 답은 늘 JSON입니다. 브라우저가 파일 내용을 페이지로 실행할 길이 없습니다.
- GET만 받습니다. 브라우저가 알려 주는 출처(`Sec-Fetch-Site`)가 `cross-site`나 `same-site`이면 "다른 사이트에서 온 요청은 받지 않습니다."로 거절합니다. 다른 웹 페이지가 이 브라우저의 로그인 쿠키를 빌려 파일을 읽어 가지 못하게 하려는 것입니다.

## 변경 비교와 작업 기록

- **변경 비교**에서 `/api/diff`는 원격 UNC 경로를 거부하고 대상 경로와 실제 경로에서 보호 폴더와 비밀 파일명(`secretName`)을 검사합니다. 서버 PC의 `reveal=1`은 이름 검사만 해제합니다. `gitDiff`는 `core.fsmonitor=false`, 빈 `core.hooksPath`, `--no-ext-diff`, `--no-textconv`로 저장소의 외부 프로그램 실행을 제한합니다.
- **폴더 선택** 시 `/api/gitinit`, `/api/projects`의 폴더 변경, `/api/work-versions/analyze`는 원격 UNC 경로와 보호된 상태·비밀 폴더를 거부합니다. 원격에서 `/api/work-versions/<id>/file`을 읽거나 `/api/work-versions/file-journal`의 전후 파일을 내려받을 때도 `secretName`을 검사합니다.
- **기록 대상**에서 `turn-files.js`는 거부되거나 실패한 편집의 경로를 뺍니다. 같은 파일의 성공 기록은 유지합니다. `version-inputs.js`, `file-journal.js`, `work-versions.js`는 계정·자격 증명 파일과 비밀 폴더 등을 제외합니다. 상태 폴더 안의 Studio 사본은 DB의 작업과 체크아웃 경로가 모두 일치해야 일반 프로젝트 파일을 스냅샷에 담을 수 있습니다. 사본 안의 비밀 경로와 심볼릭 링크 제한은 유지합니다.

## 옆 패널의 터미널과 브라우저

옆 패널의 터미널 탭은 이 PC에서 셸을 돌리고, 브라우저 탭은 이 PC의 Chrome을 화면 없이 돌립니다([옆 패널](side-pane.md#터미널-탭)). 둘 다 이 PC를 직접 움직이는 기능이라, 보기와 조작을 나눠 다룹니다.

**터미널.**

- 터미널에 입력하는 것은 이 PC에서 명령을 실행하는 것과 같습니다. 명령은 샌드박스 없이 서버를 띄운 사용자의 권한으로 돕니다(Codex CLI로 돌 때도 `dangerFullAccess`).
- 출력 보기(`GET /api/terms`, `GET /api/term`, 이벤트 `term.*`)는 로그인한 모든 기기가 합니다.
- 새 터미널 열기, 입력, 크기 바꾸기, 끝내기, 「입력 끝」(`POST /api/term/*`)은 `X-Agent-Chat: 1` 헤더가 있고 이 PC에서 온 요청만 받습니다. 다른 기기의 요청은 "터미널 조작은 이 PC에서 연 창에서만 할 수 있습니다(⚙ 설정 → 옆 패널에서 다른 기기에도 허용할 수 있습니다)."로 거절합니다(403).
- ⚙ 「옆 패널 → 다른 기기에서 터미널 입력 허용」(`sidePane.remoteTerminal`, 기본 꺼짐)을 켜면 로그인한 모든 기기가 조작할 수 있습니다. 이 스위치는 이 PC의 창에서만 켤 수 있고(다른 기기의 `/api/setting` 요청은 403), 모델의 `settings` 도구로 바꿀 때는 자동 권한에서도 승인 카드를 거칩니다. 원격 턴에서 켜려면 권한 무시에서도 서버 PC의 승인이 필요합니다. 켜 두면 비밀번호를 아는 누구나 이 PC에서 명령을 실행할 수 있게 되므로, 밖에서 접속할 때 필요한 동안만 켜는 것이 좋습니다.
- 셸 환경에서는 서버 전용 변수(`AGENT_CHAT_*`, `AGENTCHAT_*`, `LIVE_VIEW_*`, `CLAUDE*`, `ANTHROPIC*` 등)와 API 과금 변수를 뺍니다. `CLAUDE_CONFIG_DIR`만 남깁니다.
- 다른 사이트에서 온 요청(`Sec-Fetch-Site`가 `cross-site`·`same-site`)은 GET도 거절합니다.

**브라우저.**

- 브라우저는 전용 프로필(`<상태 폴더>/browser-profile-chrome`)을 씁니다. 여기서 한 로그인과 쿠키가 남으므로, 이 브라우저를 조작할 수 있는 사람은 그 로그인을 그대로 씁니다. 프로필은 상태 폴더 안에 있어 옆 패널의 파일 보기로 열 수 없고, 작업 기록과 백업에 들어가지 않습니다.
- 디버깅 포트를 열지 않고 파이프로 조종합니다. 이 PC의 다른 프로그램이 이 브라우저에 붙을 수 없습니다.
- **주소 제한.** `http`·`https`만 엽니다. `file:` 같은 다른 형식은 옆 패널 파일 보기의 범위를 돌아갈 수 있으므로 거절합니다. 이 서버 자신의 주소(이 PC의 이름 어느 것이든 서버 포트·터널 포트)도 거절합니다. 브라우저가 이 PC에서 돌아 서버가 비밀번호 없이 들여보내기 때문입니다. 이 검사는 주소창, 리다이렉트, 틀(frame), 팝업, 페이지 스크립트의 요청 모두에 적용됩니다.
- 모델이 주소를 열 때 `browser-pane.js`의 `resolvesPrivateOrSelf`는 DNS 응답 전체를 검사합니다. `loopHost`·`privateHost`·`selfPatterns`는 끝에 점이 붙은 이름, `::ffff:0:0` 같은 매핑 주소, `.ts.net`, 사설 주소로 연결될 수 있는 와일드카드 DNS 이름 등도 구분합니다. 조회에 실패하면 사설 주소로 취급하며 서버 포트라면 차단합니다.
- 모델이 연 탭의 `tab.navPolicy`는 최상위 페이지가 리디렉션될 때마다 다시 검사합니다. 안전·자동에서는 직접 허용한 출처 외의 사설 주소로 이동할 수 없습니다. 안전에서는 전체 허용을 받지 않은 한 미승인 출처도 차단합니다. 권한 무시에서도 서버 자체로의 이동은 차단합니다.
- 내려받기는 거절하고, 파일 고르는 창은 열지 않으며, 소리는 끕니다.
- 화면 그림 스트림(`GET /api/browser/stream`, `/api/browser/frame`)과 탭 목록은 로그인한 기기에만 갑니다. 다른 사이트에서 온 요청은 GET도 거절합니다. MJPEG 스트림은 프레임을 보낼 때와 15초마다 인증을 확인하고 세션이 해제되면 닫습니다.
- **[Chrome 탭 연결](side-pane.md#chrome-탭-연결)**은 각 프로필에서 지정한 ACC 주소 하나와 탭별 허용 범위를 기억합니다. 사이트 권한은 Chrome이 호스트 단위로 부여하며 확장은 프로토콜과 포트를 포함한 실제 주소도 확인합니다. 믿는 ACC 주소에만 허용하세요. 확장이 로그인 쿠키나 비밀번호를 복사하지 않습니다. 로그인한 ACC 탭이 요청을 전달합니다. 원격은 HTTPS와 브라우저 조작 허용이 필요합니다. 서버 PC용 코드 연결은 임시 루프백 포트만 사용합니다.
- **[Gemini Web](side-pane.md#gemini-web)**은 선택한 한 탭 또는 한 Google 계정으로 연결합니다. 계정 연결에만 Gemini 사이트 권한이 필요합니다. 확장은 화면에 표시된 Google 계정으로 동일 여부를 확인합니다. 서버에는 Google 이메일이나 쿠키를 보내지 않습니다. 이 Chrome 프로필에 임의의 소금값, 서버·계정·대화별 해시와 Gemini 대화 식별자를 저장합니다. 재연결을 선택하면 서버 주소, 계정 확인용 해시와 질문 자동 승인 선택도 저장합니다. 공용 기기에서는 **저장한 대화 연결 지우기**와 **연결 끊기**를 사용하세요.
- **다른 기기·모델의 질문 자동 승인**(`autoApprove`)은 계정 연결에서만 선택할 수 있습니다. 기본값은 꺼짐입니다. 켜면 같은 서버에 HTTPS로 로그인한 모든 기기에서 원격 브라우저 조작이 허용된 동안 직접 질문하거나 검토한 결과를 보낼 수 있고, 같은 대화의 다른 AI 모델(`ask_gemini_web`)도 건별 확인 없이 질문할 수 있습니다. 새 로그인도 포함하며 기기별로 선별하지 않습니다. 접속을 공유한다면 꺼 두세요. 로그인 만료·해제, 원격 조작 해제, 연결 종료, 자동 승인 해제 시 전송 전 검증을 통과할 수 없습니다.
- 자동 승인이 꺼져 있을 때의 모델 질문과 개별 연결의 다른 로그인은 Chrome에서 매번 확인합니다. 질문, 맥락과 공유한 결과에는 Google의 활동 저장 설정이 적용됩니다. ACC 기록은 나중에 모델이 볼 수 있습니다. 비밀값이 없는지 확인하세요.
- Gemini가 제시한 도구 요청은 ACC가 현재 요청과 권한을 확인한 뒤 처리합니다. 다른 모델, 파일 변경과 제한된 명령은 사용자가 실행을 결정합니다. 파일 도구는 프로젝트 경로 밖, 설치·상태 폴더와 보호 대상 이름, 심볼릭 링크, 여러 이름으로 연결된 파일을 거부합니다. 신뢰하는 작업 폴더에서만 실행하세요. 실행을 중지해도 이미 적용한 변경과 전송된 질문은 남을 수 있습니다.
- Gemini 파일 작업은 8.3 짧은 이름 형태를 거부하고 `fs.realpathSync.native`로 각 경로를 다시 검사합니다. 허용된 Git 명령은 작업 폴더 밖에서 시스템 Git을 찾고, `.git/config` 등에 `[filter]`·`[include]`·`[includeIf]` 또는 외부 명령을 실행할 수 있는 설정이 있으면 거부합니다. `node --check`에는 검사한 상대 경로만 넘깁니다.
- Gemini가 위임한 작업은 `noRelay`로 재위임·전송·중단을 막습니다. `ask_gemini_web`은 `safe()`로 질문에서 인식한 비밀값을 가립니다. Chrome·Gemini 연결 토큰은 `safeStrEq`로 바이트 길이를 확인한 뒤 같은 길이끼리 상수 시간에 비교합니다. 원격 Gemini 요청은 HTTPS 출처와 서버가 제공하는 경우 `isHttps`도 확인합니다.
- 확장은 미리보기의 양방향 텍스트 제어 문자와 일부 제어 문자를 대체합니다. 비밀번호 입력란이 있는 양식에서 자동 입력과 제출 버튼 조작을 제한하고, 권한 승인 도중 다른 서버 주소가 저장되면 덮어쓰지 않습니다.
- **로그인을 공유하는 탭**에서 자동·권한 무시와 안전 모드의 저장된 허용은 추가 확인 없이 사이트를 변경할 수 있습니다. 민감한 탭을 연결하지 마세요. **연결 끊기**로 중지하고 **모든 허용 초기화**로 저장한 동작 허용을 지웁니다. ACC 탭의 확장 팝업에서 **이 주소 자동 연결 해제**로 주소를 지웁니다. 원격 조작을 끄면 원격에서 시작한 연결과 코드가 끝납니다. 팝업을 닫아도 연결과 기존 허용 범위는 유지됩니다. 숫자가 표시된 아이콘을 누르면 대기 중인 요청을 확인할 수 있습니다.
- 조작(`POST /api/browser/*`: 주소 이동, 클릭·키 입력, 탭 열고 닫기, 페이지 질문에 답하기, 「계속」)은 `X-Agent-Chat: 1` 헤더가 있고 이 PC에서 온 요청만 받습니다. ⚙ 「옆 패널 → 다른 기기에서 브라우저 조작 허용」(`sidePane.remoteBrowser`, 기본 꺼짐)을 켜면 로그인한 모든 기기가 조작합니다. 이 스위치도 이 PC의 창에서만 켜고, 모델이 바꿀 때는 자동에서도 승인을 묻습니다. 원격 턴에서 켜려면 권한 무시에서도 서버 PC의 승인이 필요합니다.

**모델.** 모델의 `terminal`·`browser` 도구는 사용자가 직접 보낸 턴에만 붙고, 권한에 따라 막히거나 승인 카드를 거칩니다([permissions.md](permissions.md)). 다만 아래 「같은 PC에서 도는 모델 턴」처럼, 명령을 묻지 않고 실행하는 턴(권한 무시, 그리고 자동에서 각 프로그램의 검토가 통과시킨 명령)은 도구를 거치지 않고도 이 PC에서 명령을 실행할 수 있습니다.

## 암호 금고

운영 비밀값을 파일에 평문으로 두지 않으려고 쓰는 저장소입니다.

### 담는 것

| 항목 이름 | 내용 | 넣는 곳 |
|---|---|---|
| `backup.passphrase` | 백업 파일 암호 | 「자동 백업 · 암호 금고」 화면([backup.md](backup.md)) |
| `nas.password` | NAS 계정 암호 | 같은 화면 |
| `cluster.token` | 클러스터 토큰 | NAS 조정 서버·워커([cluster.md](cluster.md)) |

로그인 비밀번호는 금고에 넣지 않습니다(해시 방식은 `login-auth.json`, 파일 방식은 비밀번호 파일). 예전에 금고에 있던 `live_view.token`은 해시 비밀번호를 정할 때 지웁니다.

### 저장 방식

- 항목마다 AES-256-GCM으로 암호화하고, 항목마다 새 12바이트 무작위 nonce와 `agentchat-vault:v1:<항목 이름>`이라는 추가 인증 데이터를 씁니다. 이름이 바뀌거나 파일이 변조되면 풀리지 않습니다.
- 암호문은 상태 폴더의 `secrets.enc.json`에 둡니다(환경변수 `AGENTCHAT_VAULT_FILE`로 바꿈). 파일에는 마스터 키의 지문(SHA-256 앞 16자)이 함께 들어가, 다른 키로 쓰려 하면 거절합니다.
- 항목 이름은 영문·숫자·`.`·`_`·`-`로 80자까지입니다.

### 마스터 키

- 32바이트 무작위 키를 base64로 적은 파일입니다. 처음 비밀값을 저장할 때 만들어집니다.
- **위치:** 환경변수 `AGENTCHAT_MASTER_KEY_FILE`이 있으면 그곳, 없으면 **상태 폴더의 한 단계 위** `agentchat-secrets\master.key`.
  - `npm start`: `<프로그램 폴더>\handoff\agentchat-secrets\master.key`. 상태 폴더 밖이지만 프로그램 폴더 안입니다.
  - `npm run start:pc`: `%LOCALAPPDATA%\agentchat-vcs-local\handoff\agentchat-secrets\master.key`.
  - NAS Docker: 컨테이너 밖 `agentchat-secrets` 폴더를 읽기 전용으로 붙여 `/run/secrets/agentchat/master.key`.
- `vault-cli init-key`는 제한된 권한으로 키 파일을 새로 만들고 기존 키를 덮어쓰지 않습니다. Windows에서는 `icacls`로 상속을 끊고 사용자 SID(확인할 수 없으면 소유자 권한)로 접근을 제한합니다. 그 밖의 운영체제에서는 키 파일에 `0600`을 적용합니다.
- 금고가 쓰는 상태 폴더는 작업 기록 쪽 상태 폴더(`WORK_VERSION_STATE_DIR`, 없으면 대화 쪽 상태 폴더)입니다. 작성자 환경처럼 두 폴더를 나누면 로그인 파일과 금고가 다른 곳에 있습니다([environment.md](environment.md#무엇이-어디에-있는지)).
- **키를 잃으면** 금고 항목을 풀 수 없습니다. 백업 암호 등을 다시 넣어야 합니다. 암호화된 백업과 금고 키의 관계는 [backup.md](backup.md)에 있습니다. 마스터 키와 금고 파일은 자동 백업에 넣지 않습니다.

## 클러스터와 백업

- **작업 배정.** `checkToken`은 토큰이 비었거나 UTF-8 바이트 길이가 다르면 거부하고, 길이가 같으면 `timingSafeEqual`로 비교합니다. 완료 보고에는 `workerId === task.assignedTo`가 필요합니다. 워커의 Claude 승인 중계는 작업별 `AGENT_CHAT_KEY`를 확인합니다.
- **읽기만·계획만.** 원격 턴은 `pushedBranch`를 반영하지 않습니다. 워커의 ACP 승인 요청은 명령이 없는 `read`·`search`만 허용하고 알 수 없는 도구 종류는 거부합니다.
- **전송과 실행.** 워커는 Git 인증 헤더를 `GIT_CONFIG_*` 환경변수로 전달합니다. Git HTTP 요청 본문은 512 MiB로 제한합니다. `nasCwd`는 NAS 루트 안에 있는지 실제 경로까지 확인합니다. Docker 이미지의 `/app`은 root 소유이며 일반 사용자는 쓸 수 없습니다. Compose는 `no-new-privileges`를 적용합니다.
- **원격 백업.** NAS 조정 서버에서 `WORK_ALLOW_REMOTE=1`인 경우 인증된 원격 관리 세션도 백업과 금고 상태에 접근할 수 있습니다. `/api/work-versions/backup`과 하위 설정 경로는 원격 UNC 입력을 거부합니다. 출력·백업 파일과 복구 폴더는 현재 백업 폴더 안으로, 대상 폴더 변경은 기존에 설정된 경로 범위로 제한합니다. 실제 경로도 확인합니다.
- **백업 검증.** `sensitive()`로 민감한 자료와 기록을 제외합니다. 증분 백업 복구 시 `content=`가 있는 FTS 정의를 거부하고 `content_chunks`의 SHA-256을 대조합니다.

## 같은 PC에서 도는 모델 턴

모델 턴은 이 PC에서 실행되므로 서버 API를 `127.0.0.1`로 부를 수 있고, 이 요청은 로그인 없이 통과합니다. 명령을 묻지 않고 실행하는 턴(권한 무시, 자동에서 프로그램의 검토가 통과시킨 명령)이 설정 API를 부르거나, 대화를 지우거나(`/api/delete`), 금고 명령으로 로그인 비밀번호를 바꿀 수도 있다는 뜻입니다. 권한별로 무엇을 막는지는 [permissions.md](permissions.md)에 있습니다. **로컬 관리 API에 별도 비밀번호 인증을 요구하거나 모델 프로세스를 운영체제 수준에서 격리하는 것은 향후 강화 과제입니다.**

모델 도구와 승인 요청에는 중단되지 않은 실행 중 턴의 열쇠(`AGENT_CHAT_KEY`)가 필요합니다. 화면용 API는 이 PC의 요청을 계속 신뢰합니다.

`cleanChildEnv`와 `cleanChildOverrides`는 모델을 실행할 때 `LIVE_VIEW_TOKEN`, `CLUSTER_TOKEN`, `BACKUP_PASSPHRASE`, `AGENTCHAT_MASTER_KEY_FILE`, `AGENTCHAT_VAULT_FILE`, `WORK_VERSION_CONNECTIONS` 등 서버 전용 값을 제거합니다. `codex-models.js`, `terminals.js`, `snapshot-git.js`, `worker-agent.js`도 모델 목록 조회·셸·스냅샷 Git·워커 자식 프로세스에 이런 비밀값을 넘기지 않도록 환경을 정리합니다.

모든 화면에는 화면 동작을 바꾸지 않는 콘텐츠 보안 정책(`object-src 'none'; frame-ancestors 'none'; base-uri 'none'`)이 붙습니다. 플러그인을 띄우지 않고, 다른 사이트가 이 화면을 틀 안에 넣을 수 없고, `<base>` 태그로 상대 주소를 바꿀 수 없습니다. 화면 스크립트가 페이지 안에 들어 있어 `script-src` 제한은 아직 걸지 않습니다.

## 커밋하면 안 되는 파일

`.gitignore`에 들어 있는 것:

| 분류 | 항목 |
|---|---|
| 비밀번호·세션·키 | `/access/`, `password.txt`, `접속용 비밀번호/`, `비밀번호.txt`(앞의 둘은 1.3.0까지의 이름), `webchat-logins.json`, `webchat-token.txt`, `login-auth.json`, `cluster-token.txt`, `native-connections.json`, `credentials.json`, `auth.json`, `secrets.enc.json`, `agentchat-secrets/`, `master.key`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `*.crt`, `.env`, `.env.*` |
| 설정 | `backup-settings.json`, `option-a.local.json`, `worker-models-cache.json`, `*.local.*`, `*.private.*`, `*-local.json` |
| 기록·데이터 | `handoff/`, `lab-data/`, `nas-data/`, `nas-deploy/data/`, `nas-deploy/.env`, `*.sqlite`, `*.sqlite-wal`, `*.sqlite-shm`, `*.db`, `*.log`, `*.bak*`, `*.agbackup`, `backups/`, `deploy/data/`, `deploy/backups/` |
| 개인 운영 파일 | `README.local.md`, `acc-studio-open-proxy.cmd`(작성자의 외부망 열기 파일)와 그 1.3.0까지의 이름 `통합대화창 열기(외부망).cmd` |
| 그 밖 | `node_modules/`, `.DS_Store`, `Thumbs.db` |

**백업 폴더:** `npm start`의 기본 백업 위치 `<프로그램 폴더>\backups\`는 `.gitignore`의 `backups/`로 통째로 걸러집니다. 백업 시점 파일(`*.agbackup`)뿐 아니라 조각 묶음(`agentchat-backup\store\` 아래 `pack-*.agpack`, `pack-*.keys`, `store.json`)도 함께 빠집니다. NAS Docker 구성의 `deploy/data/`, `deploy/backups/`도 걸러집니다. 조각 묶음에는 작업 기록 DB의 파일 내용이 들어 있으므로, 백업 위치를 프로그램 폴더 안의 다른 곳으로 바꿨다면 `git add -A`나 `git add .`을 쓰기 전에 확인합니다.

## 푸시 전 점검

Studio의 `studio-gate.js`와 `studio-catalog.js`는 UTF-16 텍스트에서도 비밀값을 검사합니다. `public-scan.js`는 여러 단계의 하위 도메인을 쓴 DDNS 이름, 개인 계정이 포함된 Unix 경로, IPv4 매핑 IPv6 주소도 검사합니다.

```bash
npm run check
```

`npm run check`는 `node scripts/privacy-check.js`를 먼저 돌리고, 통과하면 화면 점검(`tests/page/page-test.js`)을 돌립니다. 점검만 하려면 `node scripts/privacy-check.js [폴더]`.

`privacy-check.js`가 하는 일:

- git이 커밋에 넣을 수 있는 파일(추적 중인 파일과 `.gitignore`에 걸리지 않은 새 파일)을 모두 읽습니다. 이진 파일과 자기 자신은 건너뜁니다.
- 다음을 찾습니다.
  - 비밀값(`privacy-check.js` 안의 무늬 7개): 개인 키(PEM), AWS 접근 키, GitHub 토큰, OpenAI·Anthropic 키(`sk-…`), Google API 키, Slack 토큰, Tailscale 키. Stripe 토큰은 이 점검에 없습니다.
  - 개인정보와 네트워크 주소(공개 푸시 검사와 같은 규칙, `src/studio/vcs/public-scan.js`): 이메일 주소, 사람 이름이 든 Windows 사용자 경로(`<드라이브>:\Users\<이름>`, Git Bash의 `/c/Users/<이름>`. `USER`·`Public`·`Administrator` 같은 일반 계정 이름과 `%USERNAME%` 같은 자리표시는 뺌), IP(사설망·Tailscale/CGNAT·공인 IPv4, 전역·사설 IPv6. 문서용 예시 대역과 공용 DNS는 뺌), DDNS·원격 접속 주소(Synology·QNAP·ipTIME·ASUS·DuckDNS·No-IP·`ts.net`·ngrok·Cloudflare 임시 터널 등).
- 예외: AI 공동 작성자 주소(`noreply@anthropic.com`, `codex@openai.com`, `gemini@google.com`), `@github.com` 주소, 서비스 주소(`noreply@`·`git@`로 시작하는 주소, `users.noreply.github.com`, `localhost`·`local`, 예시 도메인), `tests/` 안의 `@local` 주소와 정해진 시험용 가짜 값.
- 찾으면 `FAIL`과 함께 종류·파일·줄을 출력하고 종료 코드 1로 끝납니다. 없으면 `PASS`.

이 점검은 정해진 무늬만 찾습니다. 사람 이름, 사용자 폴더 아래의 폴더 이름(실명이 든 프로젝트 폴더 등), 프로젝트 이름 같은 것은 찾지 못합니다. 패턴으로 알 수 없는 것(실명, 집 도메인 등)은 공개 저장소로 자동 푸시할 때 프로젝트의 금지어로 막을 수 있고, 손으로 돌리는 `node scripts/privacy-check.js`도 저장소 밖의 금지어 목록(`--deny <파일>`, 환경변수 `AGENTCHAT_PRIVACY_DENY_FILE`, 또는 git이 무시하는 `scripts/privacy-deny.local.txt`, 한 줄에 하나)을 읽어 같이 찾습니다. 목록이 없으면(CI 등) 그 부분은 건너뛰었다고 알립니다. 찾은 곳은 파일·줄·금지어 번호로만 알리고 금지어 자체는 출력하지 않습니다([projects.md](projects.md#78-푸시-전-비밀값-검사)). 공개하기 전에는 사람이 한 번 더 봅니다.

## 화면 문구와 실제가 다른 곳

| 곳 | 화면 문구 | 실제 |
|---|---|---|
| 로그인 화면(해시 방식), 「접속」 패널(해시 방식) | 복구 코드도 잃으면 "Synology DSM Container Manager 터미널에서 `node /app/deploy/vault-cli.js set-password`" | 경로는 1.5.0에서 고쳤습니다. 이 안내는 PC 서버에서도 NAS 컨테이너만 가리킵니다. PC에서는 `node deploy/vault-cli.js set-password --state "<상태 폴더>"`입니다 |
| 「서버 다시 시작」 거절 문구 | "시작 프로그램의 「acc-studio-autostart.vbs」로 루프를 먼저 띄운 뒤…" | 이 파일은 작성자 PC에만 있고 저장소에 없습니다([operations.md](operations.md#루프가-없을-때)) |
| 옛 README 6장 | 5회 실패 시 15분 잠금 | 15분 안에 10회 실패 시 15분 잠금 |
| 옛 README 6장 | 금고 명령 `node nas-deploy/vault-cli.js` | `node deploy/vault-cli.js` |
| 옛 README 6장 | 마스터 키는 "프로젝트/상태 폴더 바깥" | 상태 폴더 밖이지만, `npm start`에서는 프로그램 폴더 안(`handoff\agentchat-secrets\`)입니다 |

## 관련 문서

- [remote-access.md](remote-access.md) — 밖에서 접속하기: 같은 네트워크, Tailscale, Funnel, NAS 역방향 프록시
- [getting-started.md](getting-started.md) — 다른 기기에서 접속하기
- [permissions.md](permissions.md) — 권한과 승인 카드, 같은 PC 턴의 API 접근
- [backup.md](backup.md) — 백업 암호와 금고 키
- [cluster.md](cluster.md) — 클러스터 토큰
- [settings-env.md](settings-env.md) — `LIVE_VIEW_*`, `AGENTCHAT_*` 환경변수
- [operations.md](operations.md) — 「무중단 적용」, 「화면만 적용」, 「서버 다시 시작」, 문제 해결
- [environment.md](environment.md) — 작성자의 외부 접속 구성

## 근거 코드

- `src/server/server-listeners.js` — 기본 주소와 포트, 프록시 사용 여부, 이 PC에서만 받는 터널 포트
- `src/server/window-http.js` — 요청 출처 검사(`sameOrigin`), 워커와 창 인증 순서, `/api/reload`, 응답 헤더
- `src/server/window-access.js` — 파일·해시 방식의 비밀번호 확인, 로그인 화면(`loginPage`), 세션 발급과 만료, 로그인 실패 제한, 비밀번호 변경과 복구, `/api/meta`에 보낼 접속 정보
- `src/server/token-files.js` — 비밀번호 폴더·파일 이름과 1.3.0까지의 이름에서 옮기기(`settle`), 설명 파일 `README.txt`
- `src/server/file-scope.js` — 옆 패널의 파일 열람 범위와 차단 목록
- `src/server/file-view.js` — `/api/file`, `/api/file/raw`에서 실제 경로와 비밀값 이름 확인
- `src/server/terminals.js` — 터미널 조작을 이 PC로 제한(`canInput`), 셸 환경(`shellEnv`)
- `src/server/browser-pane.js` — 브라우저 조작 제한(`canControl`), 주소 검사(`checkUrl`, `loopHost`), 내려받기·파일 선택·소리 막기, 전용 프로필
- `src/server/request-trust.js` — 이 PC 판정(`isLocal`), 믿는 프록시, 접속 주소(`clientIp`), `isHttps`
- `src/server/login-limit.js` — 주소별·전체 실패 제한, IPv6 /64
- `src/auth/login-auth.js` — scrypt 해시, 복구 코드
- `src/auth/secret-vault.js` — 금고, 마스터 키 위치와 권한, 백업 설정의 비밀값
- `deploy/vault-cli.js` — 금고 명령
- `deploy/Dockerfile`, `deploy/docker-compose.yml` — 컨테이너 안 경로와 키 위치
- `bin/option-a.js` — PC 실행기의 해시 방식 선택
- `src/backup/backup-incremental.js` — 백업 폴더 구조
- `web/chat.html` — 「접속」 패널, 「⎋ 로그아웃」
- `.gitignore`, `scripts/privacy-check.js`, `src/studio/vcs/public-scan.js`
