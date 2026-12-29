# ACC Studio Desktop — Agent Chat & Code

[![CI](https://github.com/timmy518/acc-studio-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/timmy518/acc-studio-desktop/actions/workflows/ci.yml)

**Agent Chat & Code Studio Desktop(ACC Studio Desktop)**은 Claude Code, Codex, Antigravity를 한 창에서 사용하고 대화별 작업 이력을 관리하는 Windows 앱입니다. [웹판](https://github.com/timmy518/acc-studio)과 별도로 이 저장소의 `main`에서 Windows 앱과 내장 서버를 함께 빌드합니다.

[English](README.md) | **한국어**

**Windows 데스크톱 0.6.2** · [데스크톱 빌드](https://github.com/timmy518/acc-studio-desktop/actions/workflows/ci.yml?query=branch%3Amain)의 성공한 실행에서 `-Setup.exe` 파일 하나를 받으세요. WebView2가 없으면 함께 설치합니다. [연결 방식 선택](docs/ko/desktop.md)에서 **독립 실행**으로 내장 서버를 시작하거나, **기존 로컬 서버 연결**로 이 PC의 웹판을 이어 쓰거나, **원격 서버 연결**로 다른 PC의 HTTPS 주소에 로그인하세요. 원격 모드에서는 서버 PC에만 모델 CLI와 구독 로그인이 필요합니다. 원격 재연결 시 앱이 로그인 상태를 다시 확인하고 열어 둔 대화와 저장된 초안을 복원합니다. 설치 파일을 직접 실행하기 전에는 트레이에서 「프로그램 종료」를 선택하세요.

**독립 실행은 내장 서버 1.10.0으로 시작하며 웹판 정식 버전을 자동으로 받습니다.** 0.6.0 이상을 한 번 설치하면 [데스크톱 설정 → 업데이트](docs/ko/desktop.md#웹판과-windows-앱-업데이트)에서 웹판 자동 적용을 관리할 수 있습니다. 호환되는 기능은 실행 중에 반영되고, 나머지는 다음 시작 때 적용됩니다. Windows 앱 자체는 알림을 확인한 후 설치하세요. 0.6.2부터는 독립 실행 서버가 적용 후 복구를 요청하면 다음 부팅 버전도 마지막 정상 기동본으로 되돌립니다.

<p align="center">
  <img src="docs/images/ko/dark/chat-overview.png" alt="대화창 전체: 강조색 머리줄, 왼쪽 대화 목록, 가운데 대화, 아래 두 줄 입력줄, 오른쪽 사용량 패널" width="100%">
</p>

> 그림은 모두 가짜 CLI로 돈 시연용 서버에서 찍었습니다(가상의 프로젝트, 컴퓨터 이름 `DEMO-PC`). 한국어 문서에는 한국어 화면, 영어 문서에는 영어 화면 그림을 실었습니다. 화면 테마는 터미널 양식의 한 가지(어두운 바탕, 연두색 강조색, 고정폭 글꼴)뿐이라 그림도 한 가지 모양입니다. 그림 목록은 [docs/images/ko/catalog.md](docs/images/ko/catalog.md)(영어 화면은 [docs/images/en/catalog.md](docs/images/en/catalog.md))에 있습니다.

> **밖에 열기 전에 확인하세요.** 권한 「권한 무시」에서는 모델이 명령을 묻지 않고 실행하고, 「자동」에서도 각 프로그램의 검토가 통과시킨 명령은 묻지 않고 실행합니다. 서버를 `--lan`이나 `--proxy`로 띄워 다른 기기에 열면, 로그인한 기기는 이 PC로 요청을 보내 이 PC에서 명령을 실행시킬 수 있습니다(「안전」의 승인 카드도 그 기기에서 누를 수 있습니다). `npm run start:pc`는 항상 `--lan --proxy`로 뜹니다. 기본 방식(비밀번호 파일)에서는 서버를 처음 띄울 때 파일이 없으면 무작위 12자 비밀번호를 만들어 `<프로그램 폴더>\access\password.txt`에 적습니다(환경변수 `LIVE_VIEW_TOKEN`이 있으면 그 값을 씁니다). 그래서 비밀번호 없이 다른 기기에 열리는 상태는 없지만, 이 파일을 읽을 수 있는 사람은 비밀번호를 알고, 파일 첫 줄을 고치면 그 글이 그대로 비밀번호가 됩니다. 밖에 열기 전에 이 PC 창의 「도구 ▾」 → 「접속」에서 비밀번호를 확인하세요. `--proxy`는 역방향 프록시나 터널이 앞에 있을 때만 켭니다. 프록시 없이 켜면 접속 주소를 꾸며 실패 잠금을 피할 수 있고, 반대로 같은 PC에서 도는 프록시를 쓰면서 빼면 바깥 요청이 이 PC의 요청으로 보여 로그인 없이 통과합니다. 자세한 것은 [로그인·외부 접속·암호 금고](docs/ko/security.md)에 있습니다.

**[AI 계정 관리](docs/ko/settings.md#ai-계정-관리)** · PC에서 **도구 ▾ → AI 계정 관리** 또는 **⚙ 설정 → AI 계정 관리**를 여세요. Claude와 Codex는 계정을 추가해 대화마다 고를 수 있습니다. Antigravity는 **현재 계정 저장**으로 여러 계정의 별칭을 기억하고, **다른 계정으로 로그인**으로 전환합니다. 한 Windows 사용자에서는 한 번에 하나의 Google 계정이 모든 Antigravity 대화에 적용됩니다.

## 목차

1. [무엇을 하는 프로그램인가](#무엇을-하는-프로그램인가)
2. [작성자의 사용 환경](#작성자의-사용-환경)
3. [빠른 시작](#빠른-시작)
4. [문서 안내](#문서-안내)
5. [화면 한눈에](#화면-한눈에)
6. [알아둘 점](#알아둘-점)
7. [저장소 구조](#저장소-구조)
8. [문서와 그림 고치는 법](#문서와-그림-고치는-법)
9. [변경 기록과 기여 안내](#변경-기록과-기여-안내)
10. [기여자 (Contributors)](#기여자-contributors)
11. [라이선스](#라이선스)

## 무엇을 하는 프로그램인가

Node 서버 하나가 이 PC에 설치된 CLI(`claude`, `codex`, `agy`)를 프로세스로 띄우고, 그 출력을 브라우저에 실시간으로 넘깁니다. 모델 API를 직접 부르지 않으므로 각 CLI에 로그인해 둔 구독을 그대로 씁니다([동작 원리](docs/ko/how-it-works.md)).

- **세 CLI를 한 창에서 씁니다.** 입력줄 첫 줄의 탭에서 「Claude」, 「GPT (Codex)」, 「Antigravity」 중 하나를 고르고, 둘째 줄에서 모델과 강도(Claude면 「↯ 울트라코드」도)를 골라 보냅니다. 「여러 모델」은 같은 글을 여러 모델에 한꺼번에 보내고, 모델마다 「■ 모델 · 강도 ▾」 단추로 모델과 강도를 따로 정합니다. 한 대화 안에서 모델을 바꿔 이어 갈 수 있고, 이 창 밖에서 쓴 CLI 세션도 훅을 거치면 같은 목록에 나타납니다. 이 PC의 브라우저와 휴대폰 브라우저 모두에서 엽니다. → [기능 목록](docs/ko/features.md), [화면 안내](docs/ko/screens.md)
- **Codex 모델 선택.** ACC Studio가 실행하는 CLI에서 모델과 지원 강도를 가져옵니다. GPT-6.3-Astra가 제공되면 `persistent`로 장시간 작업을 요청할 수 있습니다. 자동 권한 검토 결과는 해당 작업 카드에서 확인합니다.
- **Codex 대화 복구.** 임시 실행 등으로 이어갈 세션이 사라지면, 로컬 `app-server`가 이를 확인한 경우 같은 창의 저장 기록으로 새 세션을 시작합니다. [복구 조건](docs/ko/operations.md#문제-해결-표)
- **진행 과정을 보고, 명령은 카드로 승인합니다.** 턴이 도는 동안 생각·찾기·읽기·명령·수정 단계가 카드에 한 줄씩 흐릅니다. Claude가 하위 에이전트를 쓰면 그 에이전트는 상태·시간·도구 수·토큰이 붙은 한 줄로 묶이고 눌러서 펼치며, 하위 에이전트가 쓴 토큰은 사용량 패널에 따로 셉니다. 권한 「안전」에서 모델이 명령을 실행하려 하면 승인 카드가 뜨고, 「허용」·「이 작업에서 같은 도구 계속 허용」·「거부」 중 하나를 누릅니다. 10분 안에 답하지 않으면 거부됩니다. 권한은 안전·자동·권한 무시·읽기만·계획만 다섯 가지입니다. 끝난 턴은 완료, 회색 「■ 중지됨」, 빨간 「✕ 실패」로 구분되어 자기 요청 바로 아래에 남고, 새로고침 뒤에도 그대로 보입니다. → [권한과 승인 카드](docs/ko/permissions.md), [끝난 턴의 표시](docs/ko/features.md#57-끝난-턴의-표시-완료중지됨실패)
- **긴 작업의 마지막 단계까지 봅니다.** 「작업 과정」과 [작업 기록](docs/ko/version-control.md)의 「수행 단계」에서 500개를 넘긴 단계도 100개씩 볼 수 있습니다. 범위를 고르거나 「마지막 단계」를 눌러 바로 이동합니다.
- **파일 크기와 개수에 상한 없이 첨부합니다.** 입력줄의 「＋」로 고르거나 붙여넣거나 끌어다 놓으세요. [파일별 진행률](docs/ko/features.md#27-첨부) 옆의 「✕」로 해당 파일만 취소할 수 있습니다. 모든 파일이 올라가면 보내세요.
- **구독 한도와 토큰 사용량을 확인합니다.** 「도구 ▾ → 사용량」을 열면 5시간·주간 사용률과 리셋 시각이 맨 위에 나옵니다. 그 아래에서 오늘·최근 7일·전체 사용량과 최근 7일 API 환산액을 확인하세요. 다른 기간은 「조회 기간 ↓」을 눌러 기간을 고르거나 시작일과 종료일을 입력하고 「적용」을 누르세요. 한국 시간 기준으로 양 끝 날짜를 포함합니다. 하루만 보려면 두 날짜를 같게 지정하세요. [일별·모델별 사용량](docs/ko/features.md#102-사용량-패널)에서 `gpt-6.3-astra` 등 모델별 금액도 볼 수 있습니다. 서버는 모델별 토큰 기록을 기한 없이 보관합니다. 「전체 기간」을 선택하면 처음 기록한 날부터 볼 수 있습니다. [단가와 계산 방법](docs/ko/operations.md#사용량-탭의-환산액)
  - 「모델별」에서 Opus 5.6의 본 대화와 하위 작업 금액을 따로 확인할 수 있습니다. 토큰과 API 사용 시간이 모두 0이고 하위 작업도 없는 Claude 기록의 누적액은 다음 턴의 기준으로만 씁니다. Gemini Orchestrator는 기획과 실행을 합친 토큰에 선택한 기획 모델의 단가를 적용합니다.
- **컨텍스트가 얼마나 찼는지 봅니다.** 입력칸 아래의 퍼센트 단추가 고른 대화에서 그 모델 세션의 컨텍스트 사용률을 보여 주고, 누르면 Claude·Codex·Antigravity마다 「23% 사용 (46k / 200k 토큰)」과 막대가 나옵니다. 막대의 눈금은 ⚙의 「새 세션 기준」이고, 눈금을 넘으면 다음 턴은 맞춤 맥락 묶음을 들고 새 세션으로 시작합니다. Claude는 `claude -p /context`로 읽은 창 크기(모델 호출 없음), Codex는 Codex 앱과 같은 값을 쓰고, Antigravity는 추정치입니다. → [컨텍스트 사용률](docs/ko/features.md#111-컨텍스트-사용률)
- **옆 패널에서 파일·터미널·브라우저를 엽니다.** 답 안의 파일 링크나 「바뀐 파일」을 누르면 대화 오른쪽 옆 패널에 탭으로 열립니다. 줄 번호와 색 구분이 붙은 원문, 마크다운 미리보기, 그림, 그 턴의 변경(지운 줄·넣은 줄)을 오가며 봅니다. 그 대화의 작업 폴더와 등록된 프로젝트 폴더의 파일만 열고, 비밀번호·상태 폴더는 열지 않으며, `.env` 같은 비밀값 파일은 이 PC에서 확인한 뒤에만 엽니다. 같은 패널의 「새 터미널」은 그 대화의 폴더에서 셸을 열고, 모델이 실행하는 명령과 Codex 명령의 출력도 실시간으로 보여 줍니다. 모델이 로그인 같은 입력을 부탁하면 「입력이 필요합니다」가 뜬 그 탭에서 칩니다. 「새 브라우저 탭」은 이 PC의 Chrome을 화면 없이 띄워 웹 페이지를 보고 누르게 하고, 모델은 페이지를 열고 읽으며 로그인 같은 일은 「계속」으로 사람에게 맡깁니다. 다른 기기에서는 터미널과 브라우저를 보기만 합니다(⚙에서 허용 가능). → [옆 패널](docs/ko/side-pane.md)
- **로그인한 기기에서 Chrome 탭을 연결합니다.** [옆 패널 → 파일 ▾ → Chrome 탭 연결](docs/ko/side-pane.md#chrome-탭-연결)에서 확장을 받습니다. 각 Chrome 프로필에서 ACC 주소를 한 번 허용하면 이후에는 대화를 열고 공유할 탭의 확장 아이콘만 누르면 됩니다. 다른 기기에서 쓸 때는 서버 PC에서 원격 브라우저 조작을 켜세요. Chrome 116 이상에서 아이콘 아래에 팝업이 열립니다. 팝업을 닫아도 연결은 유지되며, 아이콘의 **ON**은 연결 중, 숫자는 승인을 기다리는 건수입니다. 공유를 끝내려면 **연결 끊기**를 누릅니다.
- **[Gemini Web 연결과 협업](docs/ko/side-pane.md#gemini-web)**. PC판 1.10.0과 Chrome 확장 1.5.2에서 메인 PC에 계정을 한 번 연결하면 ACC 대화마다 별도 Gemini 대화를 열고 이어갑니다. 확장 팝업에서 **다른 기기·모델의 질문 자동 승인**을 켜면 같은 서버에 HTTPS로 로그인한 다른 기기와 이 대화의 다른 AI 모델(`ask_gemini_web`)에서 바로 질문할 수 있습니다. 공유할 맥락과 파일 작업을 검토하고 GPT·Claude·AGY에 일을 나누거나 답변을 비교할 수 있습니다.
- **턴마다 작업 기록을 남깁니다.** 요청, 모델에 실제로 보낸 프롬프트, 도구 호출의 입력과 출력, 답, 파일의 전후 내용을 한 덩어리로 남깁니다. 「작업 기록」 화면(`/versions`)에서 파일 전후 차이를 보고, 지난 턴의 시작 전이나 완료 후 상태로 분기해 다시 작업합니다. git과 따로 돌아가며, git이 없어도 동작합니다. → [작업 기록](docs/ko/version-control.md)
- **누가 보냈는지 확인하세요.** 직접 입력하면 **사용자 → Claude**, 지휘 모델이 일을 맡기면 **AI 위임 · Claude #1 → Codex**로 표시됩니다. “공개 설정을 유지하라고 지휘 모델에 전해 줘”라고 Claude에게 말하면 원문이 **Claude · 사용자 지시 전달 #13 → Codex**로 전달됩니다. [메시지와 메모의 차이](docs/ko/agent-tools.md#send_to_conversation)를 확인하세요.
- **작업 중에도 바로 답하세요.** 모델 간 질문이나 [지휘 모델의 지시](docs/ko/lead-mode.md#진행-확인과-중단) 바로 아래에 해당 답변이 연결됩니다. 새 **Send** 메시지는 카드 아래에 보이다가 다음 단계가 시작되면 그 단계 바로 위로 이동합니다. 작업이 끝나면 **작업 과정**을 펼쳐 문답과 AI 메모를 다시 볼 수 있습니다. 사용자 알림과 [답변 요청](docs/ko/screens.md#사용자-알림과-답변-요청)은 입력창 위에 뜹니다. 보기를 누르거나 직접 입력해 답하세요.
- **한 모델에 지휘를 맡깁니다.** 「옵션 ▾ → 지휘 모드」에서 지휘 모델을 고릅니다. 직접 지정에서는 같은 모델도 서로 다른 역할과 추론 강도로 여러 번 추가할 수 있습니다. 자동 선택에서는 지휘 모델이 작업 난이도에 맞게 모델과 강도를 고릅니다. 두 방식 모두 CLI가 새로 제공하는 모델과 강도를 Studio 업데이트 없이 쓸 수 있습니다. Antigravity(Gemini) 지휘 모델에서 **권한 무시**를 선택하면 Codex와 Antigravity 작업자에게 맡긴 안전·자동 작업도 승인 없이 실행됩니다. 읽기 전용 작업은 그대로 유지됩니다. [지휘 모드 사용법](docs/ko/lead-mode.md)
- **창에 관한 일을 말로 맡깁니다.** "Codex 기본 모델을 바꿔 줘"처럼 말하면 모델이 설정 도구로 창 설정을 바꿉니다. 지난 기록 찾기, 모델별 작업 분기도 맡길 수 있습니다. 권한에 따라 바로 되거나, 승인 카드가 뜨거나, 거절됩니다. → [에이전트에게 맡길 수 있는 일](docs/ko/agent-settings.md), [MCP 서버 구성](docs/ko/mcp.md)
- **폴더를 프로젝트로 묶고, 끝난 턴을 자동으로 푸시합니다.** 폴더 여러 개를 한 프로젝트로 묶어 대화마다 정합니다. 작업 기록에 등록한 폴더는 턴이 끝나면 바뀐 파일을 커밋하고 GitHub에 푸시할 수 있습니다. 등록 폴더의 변경은 기본적으로 해당 프로젝트에서만 추적합니다. 12시간 넘게 계속되는 작업도 끝날 때까지 다른 턴과 구분합니다. 여러 턴이 같은 밀리초에 시작하거나 끝나도 처리 순서에 따라 각 턴이 고친 파일을 구분합니다. 자동 푸시는 `/cluster`의 등록 목록에서 프로젝트마다 켜고, 공개 저장소에는 그 프로젝트가 허용했을 때만 공개 푸시 검사를 거쳐 푸시합니다. → [프로젝트 등록과 자동 푸시](docs/ko/projects.md)
- **작업 기록의 정정 내역을 확인합니다.** 대화에서 분리한 버전은 예전 링크로 원본을 볼 수 있습니다. 변경 목록을 복원한 버전은 확인에 사용한 Git 커밋을 보여 줍니다. → [작업 기록](docs/ko/version-control.md)
- **자동으로 백업하고, 다른 기기에서도 접속합니다.** 아무 설정 없이 이 PC 폴더에 백업하고, NAS나 외장 디스크를 「추가 위치」로 더합니다. 다른 기기는 비밀번호로 로그인합니다. 이미 로그인한 기기에서 `/login`을 열면 대화창으로 돌아갑니다. 다른 PC를 워커로 붙이는 클러스터도 있습니다. → [자동 백업과 복원](docs/ko/backup.md), [로그인·외부 접속·암호 금고](docs/ko/security.md), [다기기 클러스터](docs/ko/cluster.md)
- **소스에서 서버를 실행할 때** 서버 PC에서 「무중단 적용」을 누르면 진행 중인 턴과 승인 카드, 실시간 연결을 유지합니다. 서버 변경을 미루려면 「화면만 적용」을 선택하세요. 재시작이 필요한 변경은 작업을 마친 뒤 「서버 다시 시작」을 누르세요. 적용이 끝나면 각 창에서 「⟳ 새로고침」으로 쓰던 글을 유지한 채 갱신합니다. 웹판과 데스크톱판이 같은 서버에 연결되면 같은 단가로 사용량을 계산합니다. [적용 범위와 확인 방법](docs/ko/operations.md#무중단-적용)
- **새 대화를 동시에 실행합니다.** 「설정 → 동시 실행」에서 모델별로 1~4개 또는 **무제한**을 고릅니다(기본 3개). 한도에 걸리면 대기 이유와 설정 단추가 표시됩니다. 같은 모델이 같은 대화나 세션에서 작업 중일 때만 「끊고 바로 실행」이 나타납니다. → [동시 실행 설정](docs/ko/settings.md)

## 작성자의 사용 환경

이 프로그램을 만든 사람이 날마다 쓰는 구성입니다. 문서의 측정값(백업 시간·크기 등)은 모두 이 환경 기준입니다. 자세한 것은 [docs/ko/environment.md](docs/ko/environment.md)에 있습니다.

- **PC 한 대가 중심입니다.** Windows 11 Pro PC에서 서버와 Claude Code CLI, Codex CLI, Antigravity CLI가 모두 돕니다. 모델 턴은 전부 이 PC에서 실행됩니다.
- **서버는 늘 켜져 있습니다.** Windows 로그인 때 시작 프로그램이 자동 실행 루프를 띄우고, 루프가 서버를 `47831` 포트에 `--lan --proxy`로 실행합니다(포트는 루프가 실행 인수로 줍니다). 서버가 끝나면 루프가 다시 띄웁니다. 이 루프 스크립트는 저장소에 없습니다([운영과 문제 해결](docs/ko/operations.md#서버를-늘-켜-두기)).
- **NAS는 더한 것입니다.** Synology NAS의 공유 폴더를 PC에 드라이브 문자로 연결해 두고, 프로그램 실행 사본·대화 기록·자료 보관소·추가 백업을 둡니다. NAS의 역방향 프록시(HTTPS)가 집 밖의 접속을 PC 서버로 넘깁니다.
- **API 키는 쓰지 않습니다.** 세 CLI는 구독 로그인만 쓰고, 자동 실행 루프가 API 키 환경변수를 지운 뒤 서버를 띄웁니다(서버도 시작할 때 API 과금 환경변수를 한 번 더 지웁니다).

| 무엇 | 어디 |
|---|---|
| 서버와 세 CLI의 실행 | PC |
| 프로그램 실행 사본, 대화 기록 `handoff.jsonl`, 상태 파일, 접속 비밀번호 파일 | NAS 공유 폴더 (PC에 드라이브 문자로 연결) |
| 작업 기록 DB(SQLite), 분기 저장소(jj·Dolt), 금고 마스터 키 | PC 로컬 디스크 (`%LOCALAPPDATA%\agentchat-vcs-local`) |
| 자료 보관소, NAS 카탈로그 | NAS의 Docker 폴더 |
| 자동 백업 | PC 기본 위치 + NAS 「추가 위치」 |
| 집 밖 접속 | NAS 역방향 프록시(HTTPS) → PC 서버. 예비로 Tailscale |
| 훅 설정 | 세 CLI의 사용자 설정 파일에 손으로 등록 |

**NAS 없이 PC 한 대로도 씁니다. 이것이 기본입니다.** 저장소의 기본 실행(`npm start`)은 NAS 없이 모든 기록을 프로그램 폴더 안에 둡니다. 작성자 환경은 그 위에 NAS를 더한 형태입니다. 두 구성의 차이는 [environment.md](docs/ko/environment.md#nas-없이-pc-한-대만-쓰는-경우와-무엇이-다른지)에 표로 있습니다.

**이 환경에서만 확인했습니다.** 확인하지 못한 것은 다음과 같습니다.

- macOS와 Linux에서 서버를 돌려 본 적이 없습니다. 코드에 Windows 전용 경로 탐색과 기능이 있습니다(CLI 위치, 「다른 앱에서 열기」 등).
- Safari와 Firefox에서 화면을 본 기록이 없습니다. 작성자는 PC 브라우저와 휴대폰 브라우저로 쓰며, 브라우저 종류별로 따로 확인하지는 않았습니다.
- 해시 방식 로그인은 쓰지 않습니다. 비밀번호 파일 방식만 매일 씁니다.
- Antigravity가 실행 중인 턴에 다른 모델의 질문을 받는 경로는 실제 턴으로 시험하지 않았습니다.
- 다른 기기를 워커로 붙이는 구성(`npm run worker`)은 쓰지 않습니다.

## 빠른 시작

**Windows 앱 사용자**는 [설치 파일 받기와 연결 방식 선택](docs/ko/desktop.md)을 따라 하세요. 아래 순서는 소스에서 서버를 직접 실행할 때 사용합니다.

> **확인한 환경은 Windows 11 PC 한 대뿐입니다.** macOS·Linux에서는 서버를 돌려 본 적이 없고, Safari·Firefox에서도 화면을 확인하지 않았습니다. 확인하지 못한 것의 목록은 [작성자의 사용 환경](#작성자의-사용-환경)에 있습니다.

자세한 순서와 설명은 [설치와 초기 설정](docs/ko/getting-started.md)에 있습니다.

### 1. 준비물

- **Node.js 24와 npm.** 서버는 Node에 들어 있는 `node:sqlite`를 씁니다. 확인: `node --version`. 24보다 낮은 버전이면 서버와 `bin/`의 실행 파일이 필요한 버전을 알려 주고 바로 끝납니다(`package.json`의 `engines`에도 `>=24`로 적혀 있습니다).
- **모델 CLI 하나 이상.** 설치하고 구독 계정으로 로그인해 둡니다.

| CLI | 버전 확인 | 로그인 상태 확인 |
|---|---|---|
| Claude Code CLI (`claude`) | `claude --version` | `claude auth status` |
| Codex CLI (`codex`) | `codex --version` | `codex login status` |
| Antigravity CLI (`agy`) | `agy --version` | `agy usage` (계정 한도가 나오는지) |

- **선택 도구.** `git`, `jj`, `dolt`, `gh`, `python`, `tailscale`이 있으면 자동으로 찾아 씁니다. 없어도 대화는 됩니다. `jj`와 `dolt`는 없으면 `npm ci`가 프로그램 폴더에 함께 설치합니다. 옆 패널의 터미널은 `node-pty`(선택 설치, `npm install node-pty`)나 Codex CLI가 있을 때, 브라우저 탭은 Chrome 또는 Chromium이 있을 때 생깁니다.

### 2. 설치

```bash
git clone https://github.com/timmy518/acc-studio-desktop.git
cd acc-studio-desktop
npm ci
```

`npm ci`는 순수 JavaScript 패키지 세 개(`acorn`, `mysql2`, `pg`)를 설치하고(네이티브 컴파일 없음), 끝에 jj 0.48.0과 Dolt 2.8.0을 공식 GitHub 릴리스에서 받아 SHA-256을 확인한 뒤 프로그램 폴더의 `tools\bin`에 넣습니다. 이미 PC에 있는 도구는 받지 않고, 받지 못해도 설치는 끝나며 나중에 `npm run tools`로 다시 합니다. 건너뛰려면 `AGENTCHAT_SKIP_TOOLS=1`을 줍니다. → [jj와 Dolt 함께 설치](docs/ko/getting-started.md#jj와-dolt-함께-설치)

### 3. 훅 등록

대화 화면은 공유 기록(`handoff.jsonl`)에서만 기록을 읽고, 그 기록을 적는 것은 각 CLI에 등록한 훅입니다. 서버는 훅을 자동으로 등록하지 않으므로, **훅을 등록하지 않으면 끝난 턴이 대화 화면에 남지 않습니다**(진행 중인 카드는 보이지만 끝난 뒤 사라집니다).

- Claude: `%USERPROFILE%\.claude\settings.json`에 `hooks/handoff.js --agent claude`를 세 번(`--event stop`·`start`·`prompt`) 등록합니다.
- Codex: `%USERPROFILE%\.codex\hooks.json`에 `hooks/handoff.js --agent codex`를 같은 세 이벤트로 등록합니다.
- Antigravity: `%USERPROFILE%\.gemini\config\hooks.json`에 `hooks/handoff-agy.js`를 `session-start`·`pre-invocation`·`stop`으로 등록합니다.
- 쓰는 CLI만 등록하면 됩니다. 설정 예와 확인 방법은 [훅 등록하기](docs/ko/getting-started.md#훅-등록하기-공유-기록)에 있습니다.

### 4. 실행

```bash
npm start
```

- 포트를 주지 않으면 **47862**를 씁니다. 실행 방식이 무엇이든 기본 포트는 47862입니다. 바꾸려면 `npm start -- 47831`처럼 숫자를 붙이거나 환경변수 `PORT`를 씁니다.
- 실행 인수가 없으면 `127.0.0.1`에서만 듣습니다. 기록은 모두 `<프로그램 폴더>\handoff\` 아래에 생깁니다.
- 같은 포트에 서버가 이미 돌고 있으면 새 서버는 종료 코드 3으로 끝납니다.
- 시작할 때 API 과금 환경변수(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` 등)를 지우고, 지웠으면 그 이름을 콘솔에 적습니다([과금 주의](docs/ko/operations.md#과금-주의)).

### 5. 브라우저에서 열기

`http://127.0.0.1:47862/`를 엽니다. 이 PC에서 연 창은 비밀번호를 묻지 않습니다.

### 6. 첫 대화

1. 입력줄 위에서 받는 모델(「Claude」, 「GPT (Codex)」, 「Antigravity」)을 고릅니다.
2. 「권한」에서 「안전 · 명령은 물어봄」을 고릅니다. 처음에는 이것을 권합니다.
3. 입력창 아래 ⌂ 칸의 작업 폴더를 확인합니다. 처음에는 사용자 홈 폴더가 들어 있습니다. 칸이 보이지 않으면 「권한·폴더 ▾」를 눌러 펼칩니다.
4. 요청을 쓰고 「보내기」를 누릅니다(Enter). 이때부터 그 CLI의 구독 한도를 씁니다.
5. 승인 카드가 뜨면 명령과 작업 폴더를 확인하고 답합니다.
6. 끝나면 「도구 ▾」 → 「작업 기록 · 턴별 변경 이력」(`/versions`)에서 그 턴을 엽니다.

기존 세션과 섞지 않고 먼저 해 보려면 `npm run lab`을 씁니다. 예제 폴더(일부러 틀린 `sum.js`와 `test.js`)를 만들어 둡니다([격리 시험판](docs/ko/getting-started.md#격리-시험판으로-먼저-해-보기)).

### 처음 쓰는 사람이 꼭 손봐야 하는 것

자세한 것은 [getting-started.md](docs/ko/getting-started.md#처음-쓰는-사람이-직접-손봐야-하는-것)에 있습니다.

- **훅 등록.** 위 3단계입니다. 등록하지 않으면 끝난 턴이 대화 화면에 남지 않고, 모델을 바꿔 이어 갈 때 넘겨주는 이전 대화와 자동 제목·요약도 비어 있습니다.
- **CLI의 로그인 방식.** 서버가 지우는 것은 환경변수뿐입니다. CLI에 API 키로 로그인해 두었거나(`codex login --with-api-key` 등) CLI 설정 파일이 키를 넣으면 구독 대신 키로 과금될 수 있으니, 각 CLI의 로그인 상태를 확인합니다(`codex login status`, Claude Code의 `/status` 등, [과금 주의](docs/ko/operations.md#과금-주의)).

필요하면 바꾸는 것:

- **처음 열 때의 작업 폴더.** 사용자 홈 폴더입니다. 다른 폴더에서 일하려면 ⚙ → 「창을 처음 열었을 때」 → 「작업 폴더」에 넣거나, 서버를 띄울 때 `AGENTS_DEFAULT_CWD`를 줍니다. 가리킨 폴더가 없으면 건너뛰고 다음 값을 쓰므로, 첫 요청이 폴더 때문에 거절되지는 않습니다. 홈 폴더 자체는 작업 기록이 폴더 전체를 찍지 않는 곳이라, 실제 작업 폴더를 정해 두기를 권합니다.
- **프로젝트 목록 미리 넣기(선택).** 프로젝트 등록부는 비어 있는 채로 시작합니다. 프로그램 폴더에 `projects.local.json`(git에 올라가지 않는 파일, 형식은 `src/projects/local-seed.js` 머리 주석)을 두면 처음 시작할 때 한 번 그 묶음을 넣습니다. 없어도 됩니다.
- **작업 기록 대상 폴더.** `npm start`는 "등록한 폴더만 기록"으로 켜집니다. 프로젝트로 등록한 폴더, `work-context.json`이 있는 폴더, 프로젝트 영역(작성자 환경에 맞춘 바탕 화면 아래 묶음 폴더 두 개) 바로 아래 폴더만 기록됩니다([프로젝트 등록](docs/ko/projects.md)).
- **API 키로 쓰고 싶을 때.** `AGENTCHAT_ALLOW_API_KEYS=1`을 주고 서버를 띄우면 API 과금 환경변수를 지우지 않습니다.

### 실행 방식 네 가지

| 명령 | 기본 주소 | 데이터 위치 | 쓰는 경우 |
|---|---|---|---|
| `npm start` | `127.0.0.1:47862` | `<프로그램 폴더>\handoff\` | 기본. PC 한 대에서 쓸 때 |
| `npm run start:pc` | `0.0.0.0:47862` (항상 `--lan --proxy`) | `%LOCALAPPDATA%\agentchat-vcs-local\` | 데이터를 프로그램 폴더 밖에 두고 NAS를 붙일 때 |
| `npm run lab` | `127.0.0.1:47862` (고정) | `<프로그램 폴더>\lab-data\` | 처음 시험할 때 |
| `npm run worker` | 서버 없음 | `%LOCALAPPDATA%\agentchat-worker\` | NAS 조정 서버에 이 PC를 워커로 붙일 때 |

`npm run start:pc`와 `npm run lab`은 둘 다 47862를 쓰므로, 함께 띄우려면 `start:pc`에 `PORT`를 따로 줍니다. 다른 기기에서 접속하려면 같은 네트워크는 `npm start -- 47862 --lan`을 씁니다. 밖에서는 Tailscale 앱이나 Tailscale Funnel(이 PC의 터널을 `--tunnel-port=47864`로 연 터널 포트로 보냄), 또는 NAS 같은 다른 기기의 역방향 프록시(`--lan --proxy`)를 씁니다. 연결 프로그램은 각 서비스의 공식 앱을 직접 받아 씁니다([밖에서 접속하기](docs/ko/remote-access.md)).

## 문서 안내

상세 문서는 [docs/ko/](docs/ko/README.md)에 있고, 같은 내용과 구조의 영어판은 [docs/en/](docs/en/README.md)에 있습니다. 처음이라면 사용 환경 → 설치와 초기 설정 → 화면 안내 → 기능 목록 순서로 읽기를 권합니다.

| 묶음 | 알고 싶은 것 | 읽을 문서 |
|---|---|---|
| 시작하기 | 작성자가 실제로 쓰는 구성, 무엇이 어디에 있는지, 확인하지 못한 것 | [environment.md](docs/ko/environment.md) 작성자의 실제 사용 환경 |
| | 준비물, 설치, 첫 실행, 훅 등록, 실행 방식 네 가지, 업데이트와 삭제 | [getting-started.md](docs/ko/getting-started.md) 설치와 초기 설정 |
| | 요청 하나가 답과 기록이 되기까지의 순서, 파일이 남는 곳, 주소 목록 | [how-it-works.md](docs/ko/how-it-works.md) 동작 원리 |
| 화면과 기능 | 화면마다 어디에 무엇이 있는지 (그림) | [screens.md](docs/ko/screens.md) 화면 안내 |
| | 대화창에서 쓸 수 있는 기능 전부와 사용법 | [features.md](docs/ko/features.md) 기능 목록과 사용법 |
| | 파일·터미널·브라우저를 탭으로 여는 오른쪽 패널, 열 수 있는 범위, 모델이 터미널과 브라우저를 쓰는 법, 다른 기기에서의 제한 | [side-pane.md](docs/ko/side-pane.md) 옆 패널 |
| | 권한 네 가지가 모델마다 하는 일, 승인 카드, 보안상 한계 | [permissions.md](docs/ko/permissions.md) 권한과 승인 카드 |
| 작업 기록(버전관리) | 무엇이 언제 기록되는지, `/versions` 보는 법, 지난 시점에서 다시 작업하기 | [version-control.md](docs/ko/version-control.md) 작업 기록 |
| | 폴더 묶음 프로젝트, 작업 기록 등록 폴더, GitHub 자동 푸시의 조건 | [projects.md](docs/ko/projects.md) 프로젝트 등록과 자동 푸시 |
| | 백업 위치, 담기는 것, 보존 규칙, 암호화, 명령으로 복원하기 | [backup.md](docs/ko/backup.md) 자동 백업과 복원 |
| | 지휘 모델 선택, 직접 지정과 자동 선택, 진행 확인과 중단 | [lead-mode.md](docs/ko/lead-mode.md) 지휘 모드 |
| 에이전트 | 모델이 부르는 도구 하나하나의 인수, 제공 조건, 권한별 차이 | [agent-tools.md](docs/ko/agent-tools.md) 모델이 쓰는 내부 도구 |
| | MCP 서버 세 개와 턴마다 붙는 방식, 내 MCP 서버를 더하는 법 | [mcp.md](docs/ko/mcp.md) MCP 서버 구성 |
| | 설정 맡기기, 다른 대화·다른 모델 다루기, 기록 찾기를 말로 시키는 법 | [agent-settings.md](docs/ko/agent-settings.md) 에이전트에게 맡길 수 있는 일 |
| 설정 | 화면에서 바꾸는 설정 전부: 기본값, 고를 수 있는 값, 적용 시점 | [settings.md](docs/ko/settings.md) 설정 전체 목록 |
| | 실행 명령과 인수, 환경변수 전부, 설정 파일과 상태 파일의 위치 | [settings-env.md](docs/ko/settings-env.md) 환경변수·실행 인수·설정 파일 |
| 운영·보안 | 휴대폰 등 밖에서 접속하는 길: 같은 네트워크, Tailscale 앱, Funnel, NAS 역방향 프록시 | [remote-access.md](docs/ko/remote-access.md) 밖에서 접속하기 |
| | 이 PC 판정, 로그인과 실패 잠금, `--lan`·`--proxy`·`--tunnel-port`, 암호 금고, 커밋하면 안 되는 파일 | [security.md](docs/ko/security.md) 로그인·외부 접속·암호 금고 |
| | 다른 PC를 워커로 붙이기, NAS Docker 구성, Git Smart HTTP·WebDAV | [cluster.md](docs/ko/cluster.md) 다기기 클러스터와 NAS Docker |
| | 서버 상시 실행, 「무중단 적용」과 「서버 다시 시작」, 과금 주의, 로그, 문제 해결, 시험 | [operations.md](docs/ko/operations.md) 운영과 문제 해결 |

## 화면 한눈에

| 화면 | 주소 | 하는 일 | 다른 기기에서 |
|---|---|---|---|
| 대화창 | `/` | 세 모델에 요청을 보내고 답·진행 과정·승인 카드를 봄 | 비밀번호로 로그인한 뒤 열림(30일 유지) |
| 로그인 화면 | `/login` | 다른 기기가 처음 들어올 때 비밀번호를 넣음 | 로그인하지 않은 기기가 `/`를 열면 이리로 감 |
| 작업 기록 | `/versions` | 대화별 통합 기록, 프로젝트별 타임라인, 파일 전후 차이, 분기 | 열림. `WORK_ALLOW_REMOTE=0`이면 이 PC에서만 |
| 다기기 클러스터 | `/cluster` | 워커 상태, 설치된 도구, 프로젝트 등록, 프로젝트별 GitHub 자동 푸시와 공개 저장소 푸시 허용 | 작업 기록과 같음 |
| 자동 백업 | `/backup` | 백업 상태, 즉시 백업, 위치·보존 설정 | 화면은 열리지만 상태 읽기와 설정은 이 PC에서만 |

예전 사람용 작업공간 화면(`/versions/studio`)은 닫혀 있어 404를 돌려줍니다(`WORK_STUDIO_UI=1`이면 열림). 화면마다 자세한 그림은 [화면 안내](docs/ko/screens.md)에 있습니다.

**작업 기록 · 대화별 통합 기록.** 대화를 고르면 턴 카드가 새 것부터 나옵니다.

<p align="center">
  <img src="docs/images/ko/dark/versions-overview.png" alt="작업 기록 화면의 대화별 통합 기록" width="100%">
</p>

**수행 단계.** 도구 호출마다 넘긴 입력과 돌려받은 결과가 나옵니다.

<p align="center">
  <img src="docs/images/ko/dark/versions-steps.png" alt="작업 기록 턴 카드의 수행 단계" width="100%">
</p>

**코드 전후 비교.** 바뀐 파일 목록과 파일별 차이, 「시작 전 분기」·「종료 후 분기」 단추가 나옵니다.

<p align="center">
  <img src="docs/images/ko/dark/versions-diff.png" alt="작업 기록 턴 카드의 변경 Diff" width="100%">
</p>

## 알아둘 점

- **대화 기록 검색**은 별도 프로세스에서 실행합니다. 검색이 5초를 넘기면 해당 요청만 종료합니다. 다른 창이 Codex 세션을 열어 두었다면 마지막 작업이 완료됐는지 확인한 뒤 같은 대화에서 새 세션으로 이어갈 수 있습니다. [검색과 세션 복구 안내](docs/ko/operations.md#문제-해결-표)
- **각 CLI의 구독 로그인을 그대로 씁니다.** 이 프로그램은 모델을 CLI로만 부르고 API 키를 넣지 않습니다. 다만 과금은 사용자가 확인해야 합니다([과금 주의](docs/ko/operations.md#과금-주의)).
  - 서버와 워커는 어느 실행 방식이든 시작할 때 API 과금 환경변수 16개(`OPENAI_API_KEY`, `CODEX_API_KEY`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `CLAUDE_CODE_USE_BEDROCK` 같은 공급자 전환 변수 등, 전체 목록은 `src/server/launch-guard.js`)를 지웁니다. `AGENTCHAT_ALLOW_API_KEYS=1`이면 그대로 둡니다. CLI에 저장된 API 키 로그인은 막지 못합니다.
  - Antigravity 설정에 「AI 크레딧 사용(Use AI Credits)」이 켜져 있으면 서버는 Antigravity 턴을 실행하지 않습니다. `AGY_ALLOW_CREDITS=1`로 이 차단을 풉니다.
  - 각 CLI 자체의 설정(Claude의 추가 사용량, Codex 크레딧 등)은 바꾸지 않습니다. 사용량 패널에 표시만 합니다.
  - 입력줄의 「↯ 울트라코드」 단추를 켜면 Claude가 여러 에이전트를 돌려 한도를 많이 씁니다. ⚙의 「이름 없는 새 대화에 제목 붙이기」는 대화당 Haiku를 한 번 부릅니다.
- **검증된 환경은 Windows 11 PC 한 대입니다.** macOS·Linux, Safari·Firefox는 확인하지 못했습니다([작성자의 사용 환경](#작성자의-사용-환경)).
- **화면 글자는 한국어와 영어 중에 고릅니다.** ⚙ 설정 맨 위의 「화면 언어 · Language」에서 바꿉니다. 「자동」은 서버가 도는 컴퓨터의 언어(또는 `AGENTCHAT_LANG`)를 따릅니다. 고른 값은 서버에 저장되어 모든 기기에 적용됩니다. 화면, 로그인 화면, 서버 안내 문구가 바뀌고 음성 입력도 고른 언어를 따릅니다. 창이 모델에게 쓰는 글(안내문, 위임·알림·검토의 표시)도 고른 언어를 따르고, 자동 제목·대화 요약·일일 다이제스트도 그 언어로 만들어지며, 대화 내용은 번역하지 않습니다. 문서의 그림은 한국어 문서에는 한국어 화면, 영어 문서에는 영어 화면을 찍은 것이고, 스크린샷 도구는 한국어가 보이는 영어 그림을 거부합니다.

**새 대화**를 누르면 바로 입력할 수 있습니다. 입력하는 동안 서버가 이 폴더에서 선택한 모델의 이전 세션 연결을 정리합니다. ACC는 CPU와 메모리 여유에 맞춰 백그라운드 작업량을 조절합니다. 선택한 모델과 동시 실행 설정은 그대로 유지됩니다.

## 저장소 구조

[운영 안내](docs/ko/operations.md#성능-측정과-원인-확인)에서 `npm run bench`로 작업 기록 조회, 대화 목록과 파일 저장 시간을 재는 방법을 확인할 수 있습니다. 파일 분할 가속 모듈은 앱에 포함되어 있어 별도 설치가 필요 없습니다.

| 폴더 | 내용 |
|---|---|
| [`desktop/`](desktop/) | Windows 앱, 내장 서버 시작 코드, 설치 프로그램과 패키지 빌드 |
| `bin/` | 실행 명령: `server.js`(`npm start`), `option-a.js`(`start:pc`), `lab.js`(`lab`), `worker.js`(`worker`), `backup.js`(`backup`), `ops-health.js`(저장소 정리), `gateway.js`(시험용 게이트웨이) |
| `hooks/` | CLI 훅 `handoff.js`·`handoff-agy.js`·`handoff-project.js`와 MCP 서버 `agentchat-mcp.js`·`approval-mcp.js`·`claude-mcp.js` |
| `src/server/` | 서버 진입점 [`live-view.js`](src/server/live-view.js)는 환경 설정을 읽고 서비스를 연결합니다. [`server-timers.js`](src/server/server-timers.js)가 시작 후 작업을 예약하고 [`server-listeners.js`](src/server/server-listeners.js)가 포트를 엽니다. |
| `src/i18n/` | 서버 문구의 영어 사전 `en.json` |
| `src/versions/` | 작업 기록 `work-versions.js`, 차이 계산 `work-diff.js`, 입력 자료, 파일 기록 |
| `src/studio/` | 분기·병합·되감기(`core/`), git·jj·Smart HTTP·WebDAV·카탈로그·공개 푸시 검사(`vcs/`), Dolt·SQL 표(`db/`), 검사·도구 탐지·맥락 색인·게이트웨이(`ops/`) |
| `src/backup/` | 자동 백업, 시점·전체 백업, 대화 기록 백업, 복원 |
| `src/projects/` | 프로젝트 등록부, 프로젝트 목록 미리 넣기 `local-seed.js`(`projects.local.json` 읽기), 지난 기록 정정 |
| `src/cluster/` | 조정 서버와 워커 |
| `src/auth/` | 해시 방식 로그인, 암호 금고 |
| `web/` | 화면: `chat.html`(대화창), 테마와 공용 모양 `chat-ui.css`, 옆 패널 `side-pane.js`·`side-terminal.js`·`side-browser.js`(터미널 화면은 `vendor/xterm/`의 xterm.js, MIT), 컨텍스트 사용률 `context-usage.js`, `versions.html`, `backup.html`, `cluster.html`, 코드 비교, 닫아 둔 `studio.html`, 화면 글자 바꾸기 `i18n.js`와 영어 사전 `i18n/en.json` |
| `deploy/` | NAS Docker(`Dockerfile`, `docker-compose.yml`, `start-nas.js`), 금고 명령 `vault-cli.js`, NAS 설치 안내 `NAS-install-guide.ko.md`(한국어)·`NAS-install-guide.md`(영어) |
| `scripts/` | 개인정보 점검 `privacy-check.js`, 문서 그림 찍기 `docs-shots/`, 두 언어판 문서 검사·동기화 기록·그림 줄 정리 `docs/`, 화면 글자 번역 도구 `i18n/`, 모든 시험 차례로 돌리기 `run-all-tests.js`, commit-msg 훅 설치 `install-git-hooks.js` |
| `docs/` | 상세 문서 한국어판 `ko/`와 영어판 `en/`, 심화 설계 문서 `ko/design/`·`en/design/`, 그림 `images/<언어>/dark/`와 언어별 그림 목록 `images/<언어>/catalog.md`, 두 언어판 동기화 기록 `i18n-sync.json`, README 대기 목록 |
| `tests/` | 단위·통합 시험과 가짜 CLI로 도는 서버 시험 |
| `.github/workflows/` | CI `ci.yml`: push와 PR마다 Windows·Node 24에서 `npm ci` → `npm run check` → `npm test` |
| 맨 위 파일 | `README.md`(영어)·`README.ko.md`(한국어), 변경 기록 `CHANGELOG.md`·`CHANGELOG.ko.md`, 기여 안내 `CONTRIBUTING.md`·`CONTRIBUTING.ko.md`, 에이전트가 따를 저장소 규칙 `AGENTS.md`, `LICENSE`, `NOTICE` |

### 기능별 서버 파일

항목을 펼치면 해당 소스 파일을 열 수 있습니다. [구현 안내](docs/ko/how-it-works.md#근거-코드)에는 같은 순서로 주요 함수가 나옵니다.

<details>
<summary>서버 시작과 재시작</summary>

| 파일 | 역할 |
|---|---|
| [`live-view.js`](src/server/live-view.js) | 환경 설정과 경로 읽기, 서비스 연결과 시작 |
| [`launch-guard.js`](src/server/launch-guard.js) | Node.js 버전 확인과 API 과금 환경변수 제거 |
| [`server-listeners.js`](src/server/server-listeners.js) | 접속 주소·포트 선택, 중복 실행 검사, 기본 서버와 터널 포트 열기 |
| [`server-timers.js`](src/server/server-timers.js) | 공유 기록 분할, 한도 조회, 예약 작업 확인과 시작 후 정리 시점 |
| [`restart-guard.js`](src/server/restart-guard.js) | 재시작을 기다려야 하는 작업, 저장된 파일의 문법과 자동 실행 루프 확인 |
| [`live-reload.js`](src/server/live-reload.js) | 후보 파일 대조, 요청과 턴 처리 코드 전환, 기존 턴의 실행 코드 유지 |
| [`window-http.js`](src/server/window-http.js) | HTTP 요청 분배, 접속·출처 검사 순서와 재시작 중 작업 차단 |
| [`window-status.js`](src/server/window-status.js) | 창 상태 조회와 실시간 이벤트, 재접속 시 작업 복원 |
| [`page-assets.js`](src/server/page-assets.js) | 대화창 파일, 로그인 화면 색상, 번역 스크립트와 화면 버전 |
| [`chat-page.js`](src/server/chat-page.js) | 대화창 HTML 조립 |
| [`i18n.js`](src/server/i18n.js) | 창 언어 선택과 서버 문구 번역 |

</details>

<details>
<summary>접속과 도구 권한</summary>

| 파일 | 역할 |
|---|---|
| [`request-trust.js`](src/server/request-trust.js) | 요청 출처, 이 PC 판정과 프록시 주소 처리 |
| [`window-access.js`](src/server/window-access.js) | 로그인 화면, 기기별 접속 세션, 비밀번호 변경과 복구 |
| [`login-limit.js`](src/server/login-limit.js) | 주소별·전체 로그인 시도 제한 |
| [`token-files.js`](src/server/token-files.js) | 로그인 파일 위치와 이전 이름에서의 이동 |
| [`approvals.js`](src/server/approvals.js) | 승인 카드, 질문과 응답, Codex 허용 기록 |
| [`command-workers.js`](src/server/command-workers.js) | 지휘 모델의 작업 배정, 독립 세션, 추가 지시와 결과 회수 |
| [`agent-routes.js`](src/server/agent-routes.js) | 모델의 창 도구 요청, 턴별 도구 권한과 승인 응답 |
| [`agent-settings.js`](src/server/agent-settings.js) | 모델이 읽고 변경할 수 있는 창 설정 |
| [`window-settings.js`](src/server/window-settings.js) | 창과 도구의 설정 저장, 턴 기본값 적용 |

</details>

<details>
<summary>대화와 모델 간 협업</summary>

| 파일 | 역할 |
|---|---|
| [`session-state.js`](src/server/session-state.js) | 창의 세션 파일 읽기·저장, 모델별 폴더 키와 대화 연결 조회 |
| [`shared-log.js`](src/server/shared-log.js) | 공유 대화 기록 읽기, 갱신과 파일 분할 |
| [`conversations.js`](src/server/conversations.js) | 세션 탐색, 대화 묶기와 목록 조회 |
| [`conversation-routes.js`](src/server/conversation-routes.js) | 창 설정과 지시문 변경, 대화 이름·표시·연결·삭제, 새 대화와 외부 앱 열기 |
| [`conversation-messaging.js`](src/server/conversation-messaging.js) | 대화 간 메시지 전달, 인용과 알림 |
| [`conversation-batches.js`](src/server/conversation-batches.js) | 여러 모델에 동시 전송, 대화 연결과 합치기 |
| [`conversation-helpers.js`](src/server/conversation-helpers.js) | 대화 제목 지정과 요약 |
| [`conversation-purge.js`](src/server/conversation-purge.js) | 대화 삭제 절차와 중단된 정리 재개 |
| [`conversation-delete.js`](src/server/conversation-delete.js) | 삭제 표시 판정, 기록 파일 정리와 첨부 경로 확인 |
| [`open-session.js`](src/server/open-session.js) | 데스크톱 앱이나 터미널에서 세션 열기 |
| [`agent-messages.js`](src/server/agent-messages.js) | 모델 간 메시지와 응답 관리 |
| [`claude-inbox.js`](src/server/claude-inbox.js) | 실행 중인 Claude 턴으로 메시지 전달 |
| [`collaboration-routes.js`](src/server/collaboration-routes.js) | 팀·토론·예약과 다이제스트 요청, 대화별 역할과 검토 설정 |
| [`debates.js`](src/server/debates.js) | 토론 순서, 발언과 종료 처리 |
| [`teams.js`](src/server/teams.js) | 여러 모델이 맡은 단계별 팀 작업 |
| [`auto-review.js`](src/server/auto-review.js) | 자동 검토 모델과 권한 선택, 검토 예약 |
| [`schedules.js`](src/server/schedules.js) | 예약 작업, 놓친 실행 처리와 하루 다이제스트 |

</details>

<details>
<summary>모델 선택, 사용량과 한도</summary>

| 파일 | 역할 |
|---|---|
| [`model-choices.js`](src/server/model-choices.js) | 세 모델의 이름, 권한 모드와 강도 입력, 화면·설정 도구에 표시할 선택지 |
| [`user-prompts.js`](src/server/user-prompts.js) | 진행 중인 작업별 사용자 알림, 질문과 답변 처리 |
| [`model-catalog.js`](src/server/model-catalog.js) | 모델 목록 선택과 작업자별 캐시 |
| [`codex-models.js`](src/server/codex-models.js) | Codex CLI가 제공하는 모델과 추론 강도 조회 |
| [`claude-cli.js`](src/server/claude-cli.js) | Claude 모델 이름과 버전 조회, CLI 자동 업데이트 |
| [`agy-cli.js`](src/server/agy-cli.js) | Antigravity 모델 목록과 구독 한도 조회 |
| [`usage-log.js`](src/server/usage-log.js) | 턴별 사용량 파일 읽기·추가와 Codex 세션의 모델명 확인 |
| [`usage.js`](src/server/usage.js) | 토큰 집계, 비용 추정과 사용량 보고서 |
| [`usage-rates.js`](src/server/usage-rates.js) | 무중단 적용할 수 있는 API 환산 단가표와 검사 |
| [`subscription-limits.js`](src/server/subscription-limits.js) | 구독 한도 표시, 저장과 위임 가능 여부 판단 |
| [`claude-limits.js`](src/server/claude-limits.js) | Claude 한도와 갱신 상태 확인 |
| [`codex-limits.js`](src/server/codex-limits.js) | Codex 한도 이벤트와 세션 기록 읽기 |

</details>

<details>
<summary>턴 실행과 모델 프로세스</summary>

| 파일 | 역할 |
|---|---|
| [`job-routes.js`](src/server/job-routes.js) | 첨부 업로드, 요청 전송·전환·취소, 작업 조회, 대화 전달과 포크 |
| [`job-queue.js`](src/server/job-queue.js) | 모델별 작업 대기열과 바로 실행 |
| [`prompts.js`](src/server/prompts.js) | 모델로 보낼 지시문과 대화 기록 조립 |
| [`turn-runner.js`](src/server/turn-runner.js) | 턴 시작, 준비 알림 순서, 실행 방식 선택 |
| [`agent-command.js`](src/server/agent-command.js) | CLI 실행 인수와 대화 도구 설정 생성 |
| [`cli-runtime.js`](src/server/cli-runtime.js) | 모델 CLI 위치 찾기, 보조 작업 폴더 선택, 자식 프로세스 환경과 턴별 도구 키 |
| [`cli-command.js`](src/server/cli-command.js) | 실행 파일 또는 스크립트 실행기로 명령 구성 |
| [`cli-process.js`](src/server/cli-process.js) | 로컬 CLI 실행, UTF-8 출력과 오류 읽기, 시간 제한과 종료 처리 |
| [`cli-events.js`](src/server/cli-events.js) | CLI·워커 출력 해석, 도구 결과와 턴 종료 처리 |
| [`kill-tree.js`](src/server/kill-tree.js) | 턴이나 터미널이 시작한 자식 프로세스 종료 |
| [`agy-acp.js`](src/server/agy-acp.js) | Antigravity ACP 세션과 권한 요청, 실행 전 설정 확인 |
| [`codex-adapter.js`](src/server/codex-adapter.js) | Codex app-server와 창의 승인·실행 출력·턴 기록 연결 |
| [`codex-appserver.js`](src/server/codex-appserver.js) | Codex app-server 실행, 권한 정책과 실행 중 추가 지시 |
| [`remote-turn.js`](src/server/remote-turn.js) | NAS 조정 서버의 원격 턴 위임과 워커 결과 기록 |
| [`cluster-routes.js`](src/server/cluster-routes.js) | 워커 통신, 클러스터 관리, Git·WebDAV 요청 |
| [`turn-completion.js`](src/server/turn-completion.js) | 턴 종료, 세션·작업 기록 마감과 완료 알림 |
| [`turn-end.js`](src/server/turn-end.js) | 턴이 끝난 이유 분류 |

</details>

<details>
<summary>작업 기록과 컨텍스트</summary>

| 파일 | 역할 |
|---|---|
| [`history-routes.js`](src/server/history-routes.js) | 대화·작업 이력과 파일 차이 조회, 내보내기·요약 |
| [`turn-recording.js`](src/server/turn-recording.js) | 턴 시작 시 작업 지침·복구 맥락 추가, 작업 버전과 변경 전 기준점 기록 |
| [`turn-steps.js`](src/server/turn-steps.js) | 실시간 작업 단계와 완료된 턴의 단계 기록 |
| [`turn-step-store.js`](src/server/turn-step-store.js) | 파일 변경 여부를 확인하는 단계 기록 캐시 |
| [`turn-files.js`](src/server/turn-files.js) | 턴별로 수정한 파일 기록과 조회 |
| [`claude-subagents.js`](src/server/claude-subagents.js) | Claude 하위 에이전트 실행 기록과 사용량 |
| [`codex-child-sessions.js`](src/server/codex-child-sessions.js) | Codex 보조 세션 판정과 작업 로그 읽기 |
| [`context-usage.js`](src/server/context-usage.js) | 모델별 컨텍스트 크기와 사용률 계산 |
| [`context-monitor.js`](src/server/context-monitor.js) | 실행 중인 턴과 저장 기록의 컨텍스트 사용량 조회 |
| [`turn-search.js`](src/server/turn-search.js) | 검색 대기열, 읽기 전용 검색 프로세스 관리, 서버 응답 지연 감시 |
| [`context-continuation.js`](src/server/context-continuation.js) | 새 세션과 다른 모델로 이전 대화 맥락 전달 |

</details>

<details>
<summary>프로젝트, 버전과 복원</summary>

| 파일 | 역할 |
|---|---|
| [`project-routes.js`](src/server/project-routes.js) | 프로젝트·폴더와 대화 연결, Git 초기화, 수동 스냅샷과 복원 요청 |
| [`project-records.js`](src/server/project-records.js) | 대화와 세션의 프로젝트 연결, 기록용 프로젝트 지도 |
| [`work-stores.js`](src/server/work-stores.js) | 작업 기록·파일 저널·턴 컨텍스트·프로젝트 등록부 열기, `NAS_BACKUP_DIR` 제외 경로와 기동 점검 |
| [`work-branch.js`](src/server/work-branch.js) | 모델별 작업 분기 생성, 확인과 병합 |
| [`version-routes.js`](src/server/version-routes.js) | 작업 버전·파일 이력·백업·Studio 요청 |
| [`snapshot-git.js`](src/server/snapshot-git.js) | 스냅샷·폴더 확인·저장소 초기화에 쓰는 Git 실행과 자동 스냅샷 기본값 |
| [`snapshots.js`](src/server/snapshots.js) | Git 스냅샷 저장, 복원과 오래된 참조 정리 |

</details>

<details>
<summary>옆 패널</summary>

| 파일 | 역할 |
|---|---|
| [`file-scope.js`](src/server/file-scope.js) | 옆 패널에서 열 수 있는 대화별 폴더와 파일, 항상 차단할 경로 |
| [`file-view.js`](src/server/file-view.js) | 옆 패널에서 텍스트와 이미지 파일 읽기 |
| [`terminals.js`](src/server/terminals.js) | 대화별 터미널과 모델이 실행한 명령 |
| [`browser-pane.js`](src/server/browser-pane.js) | 대화별 브라우저 탭과 입력 처리 |

</details>

## 문서와 그림 고치는 법

- **두 언어판을 함께 고칩니다.** 기능을 고치거나 더해서 README나 상세 문서를 바꿔야 하면 한국어판과 영어판을 반드시 함께 고칩니다(2026-12-09 사용자 규칙). 어느 모델이 작업하든 같습니다. 동작·화면·설정·도구를 바꾸는 푸시에는 README, 상세 문서, 바뀐 화면의 그림 수정이 두 언어로 같은 푸시에 들어갑니다. 주인이 따로 시키지 않아도 그렇게 합니다. 한국어판은 `README.ko.md`와 `docs/ko/`, 영어판은 `README.md`와 `docs/en/`이고, 두 판은 파일 이름과 제목·표·그림·코드 블록의 구조가 같습니다. 영어판의 화면 글자는 영어 화면에 실제로 나오는 글자(영어 사전 `web/i18n/en.json`, `src/i18n/en.json`)를 씁니다. 에이전트가 따를 규칙은 [AGENTS.md](AGENTS.md)에 있습니다.
- **그림 다시 찍기.** 화면이 바뀌면 그림도 한국어·영어 화면에서 각각 다시 찍습니다. 화면 테마가 하나라 그림도 언어마다 한 벌입니다. `node scripts/docs-shots/capture.js`가 가짜 CLI로 시연용 서버를 띄워 `docs/images/<ko|en>/dark/<이름>.png`와 그림 목록([한국어](docs/images/ko/catalog.md), [영어](docs/images/en/catalog.md))을 함께 다시 만듭니다. 옵션이 없으면 두 언어의 그림을 모두 찍습니다(이 PC에서 언어마다 약 9분). `--lang ko|en|all`로 언어를, `--only a,b*`로 그림을 고르고, `--keep`·`--reuse`로 시연 서버를 남겨 다시 쓰며, `--catalog-only`는 그림 목록만 다시 씁니다. 실제 모델을 부르지 않고 실제 기록도 읽지 않습니다. 전제와 옵션은 [scripts/docs-shots/README.ko.md](scripts/docs-shots/README.ko.md)에 있습니다.
- **그림 줄 모양.** 문서의 그림은 한 장을 제 크기대로(쪽 폭을 넘지 않게) `<p align="center">` 블록으로 싣습니다. 그림에는 번호나 테두리를 덧그리지 않고, 각 부분은 글로 설명합니다. `npm run docs:embed`(= `node scripts/docs/embed.js`)가 옛 형식 그림 줄을 이 블록으로 바꾸고, `--relayout`이 폭을 맞춥니다.
- **두 언어판 검사.** `npm run docs:check`(= `node scripts/docs/check.js`)가 한쪽 언어에만 있는 파일, 제목·그림·코드 블록·표의 구조 차이, 깨진 링크와 앵커, 빠진 그림, 한 언어판만 고친 흔적을 찾습니다. 두 언어판을 함께 고친 뒤 `npm run docs:stamp`로 동기화 기록(`docs/i18n-sync.json`)을 갱신합니다. 한쪽만 바뀐 쌍은 거절합니다.
- **심화 설계 문서.** [docs/ko/design/work-versions.md](docs/ko/design/work-versions.md)(작업 버전 시험판), [docs/ko/design/context-versions.md](docs/ko/design/context-versions.md)(턴 컨텍스트), [docs/ko/design/records-by-conversation.md](docs/ko/design/records-by-conversation.md)(대화 단위 작업 기록). 영어판은 `docs/en/design/`에 같은 이름으로 있습니다.
- **시험과 점검.** `npm test`(핵심 시험 83개 파일, 약 30초, 모델 호출 없음), `npm run test:all`(모든 시험 묶음을 하나씩 차례로, 약 7분), `npm run check`(개인정보 점검 + 화면 구문 검사 + 문서 검사)는 [operations.md](docs/ko/operations.md#시험-돌리기)에 있습니다. CI(`.github/workflows/ci.yml`)가 push와 PR마다 Windows·Node 24에서 `npm ci` → `npm run check` → `npm test`를 돌립니다.
- **README에 아직 넣지 않은 것.** [docs/readme-backlog.md](docs/readme-backlog.md)에 모읍니다(한국어로만 둡니다).

## 변경 기록과 기여 안내

- **변경 기록.** 판마다 바뀐 것은 [CHANGELOG.ko.md](CHANGELOG.ko.md)에 있습니다(영어판 [CHANGELOG.md](CHANGELOG.md)).
- **기여와 이슈.** 이슈를 남기거나 고친 것을 보내는 법은 [CONTRIBUTING.ko.md](CONTRIBUTING.ko.md)에 있습니다(영어판 [CONTRIBUTING.md](CONTRIBUTING.md)).

## 기여자 (Contributors)

이 프로젝트는 기획·검증·운영을 맡은 저장소 소유자(`@timmy518`)와 세 가지 AI 코딩 에이전트가 실제 협업을 통해 함께 작성했습니다. 모든 커밋은 저장소 소유자가 작성자이고, 그 일을 한 모델이 뒤에 공동 작성자로 붙습니다. ACC Studio에서 소유자가 고른 설정이며, 어느 모델에나 똑같이 적용됩니다. 자동 푸시는 이 순서로 스스로 커밋하고, 모델이 직접 만든 커밋에는 commit-msg 훅([`scripts/install-git-hooks.js`](scripts/install-git-hooks.js))이 같은 순서를 지키게 합니다.

- **Claude Code (`@claude`, Anthropic)** — ACC Studio 코어, MCP 도구·권한 브리지, 세션/테스트 기반 (`Co-authored-by: Claude <noreply@anthropic.com>`)
- **[OpenAI Codex (@codex)](https://github.com/codex)** — 작업 버전 스튜디오 코어, 대화 라우팅·복원 안정화, 백업 무결성, 공개 문서·스크린샷. 공동 작업 커밋은 커밋 상세의 작성자 목록에서 확인할 수 있습니다.
- **Gemini (Google Antigravity)** — `jj`/Dolt/FTS5/클러스터/NAS 배포, Git 무의존 자체 VCS, 내장 순수 JS Diff 엔진, 기본 활성화 및 구조 정리 (`Co-authored-by: Gemini <gemini@google.com>`)

공개 전 이력(2026-12-07~09, 커밋 82개)은 이 저장소의 첫 커밋 하나로 합쳤고, 그 커밋에 세 에이전트를 공동 작성자로 적었습니다. 전체 이력은 비공개 개발 저장소에 남아 있습니다. 2026-11-04 첫 문제 정의부터 첫 공개판까지 어떻게 발전했는지는 [개발 연혁](docs/ko/history.md)에 정리했습니다.

## 라이선스

ACC Studio는 [Apache License 2.0](LICENSE)을 따릅니다. [저작권 고지](NOTICE)는 **Copyright 2026 timmy518**입니다.
