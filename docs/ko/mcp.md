# MCP 서버 구성

[English](../en/mcp.md) | **한국어**

> 2026-12-15 기준 · 1.9.0

이 프로그램에는 MCP 서버가 세 개 있습니다. `agentchat-mcp.js`는 모델에게 대화 도구를 주고, `approval-mcp.js`는 Claude의 승인 요청을 화면 카드로 옮깁니다. `claude-mcp.js`는 창 밖에서 Codex 같은 다른 프로그램이 Claude Code를 부를 때 씁니다. 이 문서는 세 서버가 무엇이고, 창이 턴마다 각 CLI에 어떻게 붙이는지 설명합니다. 사용자가 각 CLI에 등록해 둔 자기 MCP 서버가 창의 턴에서 어떻게 되는지도 다룹니다.

## 목차

- [세 MCP 서버](#세-mcp-서버)
- [창이 턴마다 붙이는 방식](#창이-턴마다-붙이는-방식)
  - [Claude](#claude)
  - [Codex](#codex)
  - [Antigravity](#antigravity)
- [사용자가 등록해 둔 MCP 서버·플러그인·스킬·훅](#사용자가-등록해-둔-mcp-서버플러그인스킬훅)
- [자기 MCP 서버를 더하는 법과 승인](#자기-mcp-서버를-더하는-법과-승인)
- [창 밖에서 쓰기](#창-밖에서-쓰기)
- [훅은 MCP가 아닙니다](#훅은-mcp가-아닙니다)
- [도구를 작게 묶어 둔 이유](#도구를-작게-묶어-둔-이유)
- [관련 문서](#관련-문서)
- [근거 코드](#근거-코드)

## 세 MCP 서버

세 서버 모두 Node.js 스크립트입니다. 표준 입출력(stdio)으로 한 줄에 JSON 하나씩 주고받고, 도구(`tools/list`, `tools/call`)만 제공합니다. 따로 설치할 패키지는 없습니다.

| 파일 | 서버 이름 | 하는 일 | 누가 띄우나 |
|---|---|---|---|
| `hooks/agentchat-mcp.js` | `agentchat` | 다른 대화 보기·메시지·위임·설정·옆 패널의 터미널과 브라우저·기록 열람·분기 도구. 각 도구는 이 PC의 대화창 서버 `/api/agent/*`를 부르는 통로입니다. 도구 설명은 [모델이 쓰는 내부 도구](agent-tools.md)에 있습니다. | 창이 턴마다 |
| `hooks/approval-mcp.js` | `approvals` | `ask` 도구 하나. Claude Code가 승인이 필요한 도구를 쓰려 할 때 이 도구를 부르면, 서버 `/api/approval/ask`로 넘겨 화면에 승인 카드를 띄우고 사용자의 답을 돌려줍니다. 서버에 연결하지 못하거나 11분 안에 답이 없으면 거부합니다. 승인 카드는 10분 뒤 거부로 끝나므로, 1분은 그 거부를 받아 갈 여유입니다. 부를 때마다 턴의 열쇠(`AGENT_CHAT_KEY`)를 붙입니다. | 창이 Claude 턴마다 |
| `hooks/claude-mcp.js` | `claude-bridge` | `claude_sessions`·`claude_ask`·`claude_resume`. 사용자 PC의 Claude Code(`claude -p`)를 사용자의 Claude 구독으로 실행합니다. | 사용자가 다른 프로그램에 직접 등록 |

받는 환경변수:

| 환경변수 | 쓰는 서버 | 뜻 |
|---|---|---|
| `AGENT_CHAT_PORT` | agentchat, approvals | 대화창 서버 포트. 없으면 47862(서버 기본 포트와 같음) |
| `AGENT_CHAT_JOB` | agentchat, approvals | 이 서버를 띄운 턴의 번호. 서버는 이 번호로 어느 대화·모델·권한의 호출인지 압니다 |
| `AGENT_CHAT_MAX_WAIT` | agentchat | 기다리는 도구의 최대 대기(초). Antigravity 턴에 150이 붙습니다 |
| `AGENT_CHAT_SETTINGS` | agentchat | `1`이면 `settings` 도구를 켭니다 |
| `AGENT_CHAT_TERMINAL` | agentchat | `1`이면 `terminal` 도구를 켭니다. 서버는 `settings`를 주는 턴 가운데 이 PC에 터미널을 띄울 방법(node-pty나 Codex CLI)이 있을 때만 넘깁니다 |
| `AGENT_CHAT_BROWSER` | agentchat | `1`이면 `browser` 도구를 켭니다. 서버는 `settings`를 주는 턴 가운데 이 PC에 Chrome 또는 Chromium이 있을 때만 넘깁니다 |
| `AGENT_CHAT_TURN_CONTEXT` | agentchat | `1`이면 `turn_context` 도구를 켭니다 |
| `WORK_BRANCH_KEY` | agentchat | 있으면 `work_branch` 도구를 켭니다. 그 턴만의 열쇠입니다 |
| `WORK_CONTEXT_INDEX` | agentchat | `1`이면 `context_index` 도구를 켭니다 |
| `WORK_CAP` | agentchat | 있으면 `work_version` 도구를 켭니다(분기 사본 턴) |
| `AGENT_CHAT_CONV`, `AGENT_CHAT_PROJECT`, `AGENTS_PROJECT_MAP` | (훅용) | Claude에서는 agentchat 서버 환경에, Codex에서는 프로세스 환경에 함께 넘어갑니다. 기록 훅이 대화와 프로젝트를 적을 때 씁니다 |
| `CLAUDE_BIN` | claude-bridge | `claude` 실행 파일 경로. 없으면 `%USERPROFILE%\.local\bin\claude.exe`, `%APPDATA%\npm\claude.cmd`, 그다음 `where claude` 순으로 찾습니다 |

주의: 창이 띄울 때는 항상 `AGENT_CHAT_PORT`를 넘깁니다. 창 밖에서 `agentchat-mcp.js`를 등록할 때 서버를 47862가 아닌 포트로 띄웠다면(`PORT` 환경변수나 실행 인수 숫자) `AGENT_CHAT_PORT`를 맞춰 주세요([창 밖에서 쓰기](#창-밖에서-쓰기)).

## 창이 턴마다 붙이는 방식

창은 사용자의 CLI 설정 파일을 고치지 않습니다. 턴마다 실행 인수로 이 턴에만 서버를 더합니다. 서버 파일이 없으면 그 서버는 붙이지 않습니다.

### Claude

창은 `claude -p --output-format stream-json --verbose …`로 Claude Code를 띄우고, 요청은 표준 입력으로 넣습니다. MCP와 관련된 인수는 이렇습니다.

```
--mcp-config '{"mcpServers":{
    "approvals":{"command":"<node 경로>","args":["<프로그램 폴더>/hooks/approval-mcp.js"]},
    "agentchat":{"command":"<node 경로>","args":["<프로그램 폴더>/hooks/agentchat-mcp.js"],
                 "env":{"AGENT_CHAT_PORT":"…","AGENT_CHAT_JOB":"…", …}}}}'
--permission-prompt-tool mcp__approvals__ask
--settings '{"crossSessionInbound":"accept"}'
```

- `--permission-prompt-tool mcp__approvals__ask`: 인쇄 방식(`-p`)에서는 사람에게 물을 수 없으므로, Claude Code는 승인이 필요할 때 이 도구를 부릅니다. 그러면 창에 승인 카드가 뜹니다.
- `--settings '{"crossSessionInbound":"accept"}'`: 다른 모델이 보낸 메시지를 실행 중인 세션의 받은편지함으로 받으려면 이 설정이 필요합니다. agentchat 서버가 붙은 턴에만 넣습니다.
- 권한별 인수: 자동은 `--permission-mode auto --allowedTools mcp__agentchat`(Claude Code의 자동 모드), 권한 무시는 `--permission-mode bypassPermissions`입니다. 안전은 `--permission-mode manual`, 읽기만은 `manual`에 편집·셸 도구 금지(`--disallowedTools Edit Write NotebookEdit Bash PowerShell`), 계획만은 `--permission-mode plan`입니다.
- approvals 서버는 권한과 상관없이 모든 Claude 턴에 붙고, 그 턴의 열쇠(`AGENT_CHAT_KEY`)를 붙여 묻습니다. 권한 무시 턴에서 CLI가 묻는 것이 있으면 서버가 카드 없이 허용하고, 자동 턴에서 Claude Code의 자동 모드가 사용자에게 넘긴 것은 카드로 묻습니다.

### Codex

agentchat 서버를 Codex 설정 덮어쓰기(`-c`)로 붙입니다. 두 실행 방식 모두 같은 인수를 씁니다.

```
-c mcp_servers.agentchat.command="<node 경로>"
-c mcp_servers.agentchat.args=["<프로그램 폴더>/hooks/agentchat-mcp.js"]
-c mcp_servers.agentchat.env={AGENT_CHAT_PORT="…",AGENT_CHAT_JOB="…", …}
-c mcp_servers.agentchat.tool_timeout_sec=1560
-c mcp_servers.agentchat.default_tools_approval_mode="approve"
```

- `default_tools_approval_mode="approve"`: Codex가 이 도구들에 대해 승인을 묻지 않게 합니다. 무엇을 보내거나 멈출 수 있는지는 대화창 서버가 턴의 권한으로 정합니다.
- `tool_timeout_sec=1560`: 위임이 최대 1,500초까지 기다릴 수 있어서 넉넉히 잡았습니다.
- **app-server 방식(기본):** 턴마다 `codex app-server <위 -c 인수>` 프로세스를 하나 띄웁니다. 이 방식은 Codex가 창에 물을 수 있어서, 명령·패치·추가 권한·MCP 서버의 확인 요청(컴퓨터 조작의 "앱 사용 허용" 등)이 승인 카드가 됩니다. 프로세스 환경에는 `MCP_TOOL_TIMEOUT=1800000`도 넣습니다. 자세한 것은 [권한과 승인 카드](permissions.md)를 보세요.
- **exec 방식(예전 방식):** ⚙ 설정이 아니라 「도구 ▾ → Codex 승인 → Codex가 승인을 물을 때」를 「묻지 않고 거부 (예전 방식)」로 두면 씁니다. `codex exec --json --skip-git-repo-check --sandbox <workspace-write|read-only> <위 -c 인수> -C <작업 폴더> -` 꼴이고, 이어가는 턴은 `resume <세션> -`입니다. 이 방식은 물을 수 없어서 Codex가 그런 요청을 스스로 거절하고, 실행 중인 턴에 다른 모델의 메시지를 넣을 수도 없습니다.

### Antigravity

기본 실행 방식은 ACP입니다. 창은 `agy acp`를 띄우고 새 대화는 `session/new`로 열며 기존 대화는 `session/resume`으로 이어갑니다. CLI가 재개 요청을 거절하고 프로세스가 살아 있으면 `session/load`로 다시 시도합니다. 불러오는 중에 재생되는 과거 답변은 현재 턴에 넣지 않습니다. 창 도구를 사용할 수 있는 턴은 `mcpServers`에 agentchat 하나를, 그 외에는 빈 목록을 보냅니다.

```
{"name":"agentchat","command":"<node 경로>","args":["<프로그램 폴더>/hooks/agentchat-mcp.js"],
 "env":[{"name":"AGENT_CHAT_PORT","value":"…"},{"name":"AGENT_CHAT_JOB","value":"…"},
        {"name":"AGENT_CHAT_MAX_WAIT","value":"150"}, …]}
```

- Antigravity는 도구 호출을 3분에 끊습니다. 그래서 `AGENT_CHAT_MAX_WAIT=150`을 넣어 위임·답 대기·승인 대기가 그 전에 "아직 진행 중"으로 돌아오게 합니다.
- approvals 서버는 붙이지 않습니다. Antigravity의 승인 요청은 ACP의 `session/request_permission`으로 오고, 서버가 권한에 따라 정하거나 카드를 띄웁니다.
- 서버 환경변수 `AGY_PRINT=1`로 인쇄 방식을 쓰면 agentchat 서버가 붙지 않습니다. 이 방식은 대화 도구 없이 돕니다.

## 사용자가 등록해 둔 MCP 서버·플러그인·스킬·훅

창의 실행 인수에서 확인한 것과 확인하지 못한 것을 나눠 적습니다.

| CLI | 실행 인수로 확인한 것 | 결론 |
|---|---|---|
| Claude | 모델 턴에는 `--strict-mcp-config`를 쓰지 않습니다(이 인수는 사용량 확인용 보조 호출에만 씀). `--settings`는 설정 하나를 더할 뿐이고 설정 출처를 제한하는 인수는 없습니다. | 사용자가 Claude Code에 등록한 MCP 서버, 플러그인, 스킬, 훅을 Claude Code가 평소대로 읽습니다. 창의 서버 두 개는 그 위에 더해집니다. 실제로 무엇을 불러오는지는 Claude Code가 정합니다. |
| Codex | `-c` 덮어쓰기는 `mcp_servers.agentchat.*`만 더하고 다른 항목은 건드리지 않습니다. 시험(`tests/token-opt`)은 사용자 설정의 `[mcp_servers.claude]`가 꺼지지 않는지 확인합니다. | 사용자의 `config.toml`에 있는 MCP 서버와 훅이 창의 Codex 턴에도 그대로 쓰입니다. |
| Antigravity | ACP 세션에는 agentchat만 넘깁니다. | Antigravity가 ACP 세션에서 사용자가 따로 등록한 MCP 서버를 함께 불러오는지는 확인하지 못했습니다. 훅(`handoff-agy.js`)은 돈다고 보고 만들었습니다. 다른 모델의 메시지를 받는 통로가 이 훅이기 때문입니다. 실제 Antigravity 턴으로는 확인하지 못했습니다. |

주의: Codex에 `claude-mcp.js`를 등록해 두었다면 창의 Codex 턴에서도 `claude_ask` 등을 부를 수 있습니다. 이렇게 부른 Claude 실행은 창의 턴이 아닙니다. 창의 승인 카드와 기록을 거치지 않고, 그 도구의 `permission_mode`(기본 파일 편집 허용)로 돌며 Claude 구독 한도를 씁니다. 창에서 Codex가 Claude에게 일을 맡기는 정식 경로는 `delegate`입니다.

## 자기 MCP 서버를 더하는 법과 승인

창에는 MCP 서버를 등록하는 화면이 없습니다. 각 CLI의 평소 설정에 등록하면 위 표대로 창의 턴에서도 쓰입니다. Claude는 Claude Code의 MCP 설정, Codex는 `%USERPROFILE%\.codex\config.toml`의 `[mcp_servers.<이름>]`에 등록합니다. Antigravity는 위에 적은 대로 확인하지 못했습니다.

그 도구의 승인은 권한에 따라 이렇게 됩니다.

| 권한 | Claude | Codex (app-server) | Antigravity |
|---|---|---|---|
| 안전 | CLI가 물으면 승인 카드. Claude Code 설정에서 미리 허용해 둔 도구는 묻지 않습니다 | MCP 서버나 Codex가 확인을 요청하면 카드 | 카드 |
| 자동 | 허용 목록에는 `mcp__agentchat`만 있고, Claude Code의 자동 모드가 사용자에게 넘긴 것은 카드로 물음 | Codex의 자동 검토가 판단하고 판단을 턴 카드에 남김 | 허용 |
| 권한 무시 | 모든 확인을 건너뜀. 그래도 CLI가 묻는 것은 서버가 카드 없이 허용하고 턴 카드에 "(자동 허용)"을 남김 | 요청마다 바로 허용하고 턴 카드에 남김 | 허용 |
| 읽기만 | CLI가 물으면 카드 | 아무것도 묻지 않고 거부 | 도구 종류가 편집·삭제·이동·실행이면 거부, 아니면 카드 |
| 계획만 | Claude Code의 계획 모드 규칙을 따름(확인하지 못함) | 읽기만과 같음 | 읽기만과 같음 |

Codex가 사용자 MCP 도구를 부를 때 애초에 확인을 요청하는지는 그 서버의 Codex 설정에 달려 있습니다. exec 방식에서는 물을 수 없어 Codex가 스스로 거절합니다. 카드의 단추와 「항상 허용」은 [권한과 승인 카드](permissions.md)를 보세요.

## 창 밖에서 쓰기

### claude-mcp.js — 다른 프로그램에서 Claude Code 부르기

용도: Codex 앱이나 Codex CLI 같은 MCP 클라이언트에서, 사용자의 Claude Code 세션 목록을 보거나 새 작업을 맡기거나 기존 세션을 이어가게 합니다. 창과는 상관없이 혼자 돕니다.

| 도구 | 하는 일 | 주요 인수 |
|---|---|---|
| `claude_sessions` | `%USERPROFILE%\.claude\projects`의 최근 세션 목록(세션 id, 작업 폴더, 첫 요청, 수정 시각, 크기) | `limit`(1~50, 기본 10), `cwd`(그 폴더 세션만) |
| `claude_ask` | 새 세션으로 `claude -p` 실행 | `prompt`(필수), `cwd`(없으면 홈 폴더), `permission_mode`, `allowed_tools`, `max_turns`, `model`, `timeout_sec` |
| `claude_resume` | 기존 세션을 이어서 실행 | `session_id`·`prompt`(필수), `cwd`(없으면 그 세션의 폴더를 찾음), 나머지는 위와 같음 |

- `permission_mode`는 `acceptEdits`(파일 편집 허용, 기본), `manual`(승인이 필요한 일은 거부), `plan`(계획만), `dontAsk`(묻는 일은 모두 거부) 중 하나입니다. `bypassPermissions`는 받지 않습니다.
- 실행 시간은 기본 1,500초, 최대 3,000초이고 지나면 프로세스를 끝냅니다. 결과 끝에 `claude session_id: …`가 붙습니다. 이 id를 `claude_resume`에 넘기면 이어서 실행합니다.
- 사용자의 Claude 구독 한도를 씁니다.

Codex에 등록하는 예(`config.toml`):

```toml
[mcp_servers.claude]
command = "node"
args = ["<프로그램 폴더>/hooks/claude-mcp.js"]
```

`claude_ask`는 오래 걸릴 수 있으므로 Codex의 도구 시간 한도를 넉넉히 잡는 것이 좋습니다. 창은 자기 서버에 `tool_timeout_sec`로 이 값을 줍니다. Codex에서 이 키를 다른 서버에도 같은 뜻으로 받는지는 Codex 문서로 확인하세요.

### agentchat-mcp.js — 창 밖 세션에서 대화 도구 쓰기

창의 턴을 위해 만든 서버입니다. 코드로 보면 창 밖 세션에 등록해도 일부는 동작합니다. 다만 실제로 시험하지는 않았습니다.
- 턴 번호(`AGENT_CHAT_JOB`)가 없으므로 서버는 "어느 턴인지 모르는 호출"로 받습니다.
- `list_conversations`·`conversation_status`·`read_conversation`은 됩니다.
- `leave_note`는 보낸 쪽이 "알 수 없는 대화"로 적힙니다.
- `send_to_conversation`은 상대가 작업 중이어도 실행 중인 턴에 넣지 않고, 안전 권한의 새 턴을 띄웁니다.
- `stop_conversation`도 됩니다.
- `delegate`, `reply`, `settings`, `turn_context`는 실행 중인 턴이 필요해 거절됩니다. `terminal`과 `browser`는 창이 `AGENT_CHAT_TERMINAL`·`AGENT_CHAT_BROWSER`를 넘길 때만 목록에 들어가므로, 직접 넣지 않으면 보이지 않고 넣어도 실행 중인 턴이 없어 거절됩니다.
- 대화창 서버가 이 PC에서 돌고 있어야 하고, `AGENT_CHAT_PORT`를 서버 포트에 맞춰야 합니다.

등록 예(Codex `config.toml`):

```toml
[mcp_servers.agentchat]
command = "node"
args = ["<프로그램 폴더>/hooks/agentchat-mcp.js"]
env = { AGENT_CHAT_PORT = "<서버 포트>" }
```

### approval-mcp.js

창이 띄운 Claude 턴의 승인 통로입니다. 창 밖에 등록해서 쓸 용도는 없습니다.

## 훅은 MCP가 아닙니다

`hooks/` 폴더의 나머지 세 파일은 MCP 서버가 아니라 각 CLI의 훅으로 등록하는 스크립트입니다. 모델이 부르는 도구가 아니라, CLI가 정해진 때(세션 시작, 요청 직전, 턴 끝)에 실행합니다.

- `handoff.js`: Claude Code와 Codex의 훅입니다. 턴이 끝나면 요청과 답을 공유 기록(`handoff.jsonl`)에 적고, 새 요청과 세션 시작 때 다른 모델이 한 일을 맥락으로 넣어 줍니다.
- `handoff-agy.js`: Antigravity의 훅입니다. 같은 기록 일을 합니다. 창의 턴에서는 모델을 부르기 직전마다 창에 쌓인 다른 모델의 메시지를 받아 넣습니다.
- `handoff-project.js`: 위 두 훅이 쓰는 부품입니다. 서버가 쓰는 `project-map.json`을 읽어, 넣어 줄 기록을 같은 프로젝트로 좁힙니다.

원리는 [동작 원리](how-it-works.md)에, 등록 방법은 [설치와 초기 설정](getting-started.md)에 있습니다.

## 도구를 작게 묶어 둔 이유

모든 도구의 설명과 인수 정의는 매 턴 프롬프트에 함께 들어갑니다. 코드 주석이 이 점을 여러 곳에서 이유로 듭니다. 그래서 다음처럼 해 두었습니다.

- 조건부 도구는 필요한 턴에만 붙입니다. `turn_context`는 맥락 묶음으로 새로 시작한 세션에만, `settings`는 사용자가 직접 보낸 턴에만, `terminal`·`browser`는 그런 턴 가운데 이 PC에 그 기능이 있을 때만 붙습니다.
- 도구 설명은 짧게 줄여 두었습니다. 시험(`tests/token-opt/token-opt-test.js`)은 기본 도구 정의 전체가 3,600자를 넘지 않는지 확인하고, `settings` 정의가 700자를 넘지 않는지는 `tests/agent-settings`가 확인합니다. 이 문서 기준으로 직접 재어 보니 기본 9개는 3,589자, `settings`를 더하면 4,085자, 조건부 도구가 모두 붙은 13개는 7,229자였습니다.
- `[창 도구]` 안내문은 매 턴이 아니라 세션마다 한 번 보내고, 같은 세션에서 20턴마다 다시 보냅니다(긴 세션이 압축될 때를 대비).

## 관련 문서

- [모델이 쓰는 내부 도구](agent-tools.md)
- [에이전트에게 맡길 수 있는 일](agent-settings.md)
- [권한과 승인 카드](permissions.md)
- [동작 원리](how-it-works.md)
- [설치와 초기 설정](getting-started.md)
- [환경변수·실행 인수·설정 파일](settings-env.md)

## 근거 코드

- `hooks/agentchat-mcp.js`, `hooks/approval-mcp.js`, `hooks/claude-mcp.js`
- `hooks/handoff.js`, `hooks/handoff-agy.js`, `hooks/handoff-project.js`(머리 주석)
- `src/server/live-view.js` — `createCodexAppServer` 호출부, `PORT`
- `src/server/agent-routes.js` — `/api/approval/ask`, `/api/agent/*`
- `src/server/agy-acp.js` — `startAgyAcp`, `agyPermission` (`session/new`·`session/resume`·`session/load`)
- `src/server/agent-command.js` — `buildCommand`, `toolEnv`, `codexToolArgs`, `agyMcpServers`
- `src/server/codex-appserver.js` — app-server 실행, 권한별 정책, MCP 확인 요청 처리
- `tests/token-opt/token-opt-test.js`, `tests/agent-settings/agent-settings-test.js`
