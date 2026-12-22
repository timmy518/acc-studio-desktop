# ACC Studio 상세 문서 (한국어)

[English](../en/README.md) | **한국어**

> 2026-12-15 기준 · 1.9.0

ACC Studio Desktop과 내장 서버의 사용 방법을 안내합니다. 같은 내용과 구조의 영어판은 [영어판 상세 문서](../en/README.md)에 같은 파일 이름으로 있습니다. 저장소 맨 위 README로 돌아가려면 [한국어 README](../../README.ko.md) 또는 [English README](../../README.md)를 여세요. 문서에 들어간 화면 그림의 목록은 [그림 목록](../images/ko/catalog.md)에 있습니다(화면 테마는 하나라 그림도 한 가지 모양입니다).

## 처음이라면 이 순서로 읽으세요

Windows 앱을 설치하거나 기존 서버에 접속하려면 [데스크톱 안내](desktop.md)부터 읽으세요. 아래 순서는 서버를 직접 운영할 때 참고하세요.

1. [environment.md](environment.md) — 작성자가 실제로 어떻게 쓰는지 먼저 봅니다.
2. [getting-started.md](getting-started.md) — 설치하고 첫 대화를 보냅니다. 훅 등록을 꼭 합니다.
3. [screens.md](screens.md) — 화면 어디에 무엇이 있는지 봅니다.
4. [features.md](features.md) — 쓸 수 있는 기능을 훑어봅니다.
5. [permissions.md](permissions.md) — 권한을 고르기 전에 읽습니다.
6. [version-control.md](version-control.md) — 작업 기록을 보는 법을 익힙니다.

그다음은 필요한 문서를 아래 목록에서 고릅니다.

## 시작하기

- [desktop.md](desktop.md) — Windows 앱 설치, 세 가지 연결 방식과 빌드 검증.
- [environment.md](environment.md) — 작성자의 실제 사용 환경. PC 한 대 + NAS 구성, 무엇이 어디에 있는지, 이 환경에서 확인하지 못한 것.
- [getting-started.md](getting-started.md) — 설치와 초기 설정. 준비물, 첫 실행, 처음 쓰는 사람이 손봐야 하는 것, 훅 등록, 실행 방식 네 가지, 업데이트와 삭제.
- [how-it-works.md](how-it-works.md) — 동작 원리. 요청 하나가 답과 기록이 되기까지의 순서, 공유 기록과 훅, 자료가 저장되는 곳, 주소 목록.

## 화면과 기능

- [screens.md](screens.md) — 화면 안내. 대화창·로그인·작업 기록·백업·클러스터 화면을 그림으로 설명합니다.
- [lead-mode.md](lead-mode.md) — 지휘 모델 선택, 하위 에이전트 직접 지정과 자동 선택, 추가 지시·중단·동시 실행 한도.
- [features.md](features.md) — 기능 목록과 사용법. 보내기, 대화 다루기, 모델끼리 함께 일하기, 끝난 턴의 표시(완료·중지됨·실패), 예약, 스냅샷, 사용량, 컨텍스트 사용률, 화면 모양과 색, ⚙ 설정 패널 등.
- [side-pane.md](side-pane.md) — 옆 패널. 답의 파일 링크와 「바뀐 파일」을 탭으로 여는 오른쪽 패널, 원문·미리보기·그림·턴의 변경 보기, 열 수 있는 파일의 범위, 터미널 탭(셸, 모델의 명령과 입력 요청, Codex 명령의 실행 출력), 브라우저 탭(이 PC의 Chrome, 모델이 연 페이지와 「계속」, 주소 제한), [로그인한 Chrome 탭 연결](side-pane.md#chrome-탭-연결), 새로고침과 다시 시작, 다른 기기에서의 제한, 폭과 휴대폰 배치.
- [permissions.md](permissions.md) — 권한과 승인 카드. 안전·자동·권한 무시·읽기만·계획만이 모델마다 하는 일, 승인 카드, 보안상 한계.

## 작업 기록(버전관리)

- [version-control.md](version-control.md) — 작업 기록. 무엇이 언제 기록되는지, `/versions` 보는 법, 지난 시점에서 다시 작업하기, 저장 위치와 크기.
- [projects.md](projects.md) — 프로젝트 등록과 자동 푸시. 폴더 묶음 프로젝트, 작업 기록 등록 폴더, GitHub 자동 푸시의 조건과 커밋 모양.
- [backup.md](backup.md) — 자동 백업과 복원. 백업 위치, 담기는 것, 보존 규칙, 암호화, 명령으로 복원하기.

## 에이전트

- [agent-tools.md](agent-tools.md) — 모델이 쓰는 내부 도구. 도구마다 하는 일, 인수, 제공 조건, 권한별 차이, 기다리는 시간.
- [mcp.md](mcp.md) — MCP 서버 구성. MCP 서버 세 개, 턴마다 각 CLI에 붙이는 방식, 내 MCP 서버를 더하는 법.
- [agent-settings.md](agent-settings.md) — 에이전트에게 맡길 수 있는 일. 설정 맡기기, 다른 대화·다른 모델 다루기, 기록과 작업 분기, 한계.

## 설정

- [settings.md](settings.md) — 설정 전체 목록. 화면에서 바꾸는 설정의 기본값, 고를 수 있는 값, 적용 시점, 에이전트에게 맡길 수 있는지.
- [settings-env.md](settings-env.md) — 환경변수·실행 인수·설정 파일. 실행 명령과 인수, 환경변수 전부, 설정 파일과 상태 파일의 위치.

## 운영·보안

- [remote-access.md](remote-access.md) — 밖에서 접속하기. 같은 네트워크, Tailscale 앱, Tailscale Funnel, NAS 역방향 프록시 중 고르는 법과 길마다 설정 순서. 연결 프로그램은 공식 앱을 직접 받아 씁니다.
- [security.md](security.md) — 로그인·외부 접속·암호 금고. 이 PC 판정, 로그인 쿠키와 실패 잠금, 비밀번호 방식 두 가지, `--lan`·`--proxy`·`--tunnel-port`, 커밋하면 안 되는 파일.
- [nas-central.md](nas-central.md) — NAS 중앙 서버 이전과 롤백, Tailscale 접속, PC 작업 용량과 오프라인 복구.
- [cluster.md](cluster.md) — 다기기 클러스터와 NAS Docker. 워커 연결, 작업을 보내고 받는 방식, NAS Docker 구성, Git Smart HTTP·WebDAV.
- [operations.md](operations.md) — 운영과 문제 해결. 서버 상시 실행, 「서버 다시 시작」, Claude CLI 자동 업데이트, 과금 주의, 로그, 문제 해결 표, 시험.

## 그 밖의 문서

- [그림 목록](../images/ko/catalog.md) — 문서에 쓰인 화면 그림과 찍은 방법. 영어 화면 그림의 목록은 [영어판 그림 목록](../images/en/catalog.md)에 있습니다.
- [history.md](history.md) — 개발 연혁 요약. 2026-11-04 첫 문제 정의부터 첫 공개판까지 무엇을 왜 바꿨는지 정리했습니다.
- 심화 설계 문서: [design/work-versions.md](design/work-versions.md)(작업 버전 시험판), [design/context-versions.md](design/context-versions.md)(턴 컨텍스트), [design/records-by-conversation.md](design/records-by-conversation.md)(대화 단위 작업 기록).
- 변경 기록 [CHANGELOG.ko.md](../../CHANGELOG.ko.md), 기여·이슈 안내 [CONTRIBUTING.ko.md](../../CONTRIBUTING.ko.md).
- 영어판 상세 문서: [docs/en](../en/README.md).
