# Upstream RPC Contract

`neosql-mcp` Node 패키지와 neosql Electron main/app 사이의 JSON-RPC over HTTP
계약이다. Phase 2-3 Node handler와 Phase 2-4 이후 Electron HTTP dispatcher는 이
문서를 기준으로 맞춘다. 앱 준비·선택적 프로젝트 이동·상태 메시지의 교차 저장소 동작 기준은
[런타임 수명](../../neosql/docs/mcp/runtime-lifecycle.html), 실행 컨텍스트는
[아키텍처](../../neosql/docs/mcp/architecture.html#context)를 따른다.

## Transport

- HTTP path: `/mcp/rpc`
- HTTP method: `POST`
- macOS transport: Unix Domain Socket
- Windows transport: Named Pipe
- TCP port는 사용하지 않는다.
- Body encoding: UTF-8 JSON

현재 Electron 구현은 `process.platform !== 'win32'`에서 Unix Domain Socket을 사용한다.
지원 대상은 NeoSQL Desktop 지원 범위에 맞춰 macOS와 Windows로 문서화한다.

HTTP status 원칙:

| Status | 의미                                                        |
| -----: | ----------------------------------------------------------- |
|    200 | JSON-RPC success 또는 JSON-RPC error                        |
|    400 | HTTP body가 JSON이 아니거나 body를 읽을 수 없음             |
|    404 | `/mcp/rpc`가 아닌 path                                      |
|    405 | POST 외 method                                              |
|    500 | dispatcher crash 등 JSON-RPC error로 만들 수 없는 서버 오류 |

JSON-RPC envelope validation, 도구 실행 실패, validation 실패,
project/connection/schema 미존재는 HTTP 200 + JSON-RPC error로 반환한다.

이 표는 Electron dispatcher 계약이다. Node test helper는 일부 negative HTTP case를
단순화할 수 있으므로 dispatcher 구현 시 이 표를 기준으로 맞춘다.

## JSON-RPC Envelope

Request:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "list-tables",
  "params": {
    "sessionId": "mcp-session-id",
    "input": {
      "connectionId": "0",
      "database": null,
      "schema": "public"
    }
  }
}
```

Success response:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {}
}
```

Error response:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "error": {
    "code": -32000,
    "message": "Schema not found: 'public' in connection 'local'",
    "data": {
      "kind": "handler-error"
    }
  }
}
```

## Common Params

```ts
interface UpstreamToolParams<TInput> {
  context?: { expectedProjectId: string }; // 이번 호출의 대상 프로젝트가 있을 때만 (아래 참조)
  sessionId: string;
  input: TInput;
}
```

대상 프로젝트는 도구 입력 `projectId`, 없으면 `--project-id`다. 둘 다 있고 값이 다르면
Node가 `project_conflict`(requestSent:false)로 끝내고 앱을 호출하지 않는다. Node는
`projectId`를 `params.input`에서 제거해 `context.expectedProjectId`로만 보낸다.
`list-projects`·`create-project`는 대상 프로젝트가 없으며 context를 보내지 않는다.

Node responsibility:

- MCP tool input schema validation
- DB 도구의 전체 좌표 명시 또는 전체 생략 검증
- 도구 입력의 좌표 존재 여부를 `params.input`에 보존
- JSON-RPC method 호출
- JSON-RPC error를 MCP `tools/call` response로 변환
  - 기본 upstream tool은 `isError: true` tool result로 변환한다.
  - `execute-query`는 SQL editor UX 호환을 위해 RPC error와 DDL rejection을 정상
    tool result의 `{ success: false, message }` JSON으로 반환한다.
  - desktop lifecycle/access 계열 error(`app-not-ready`, `unavailable`,
    `unauthenticated`, `timeout`)는
    공통 사용자-facing JSON error result로 변환한다.
  - `project-not-selected`는 Renderer가 현재 locale로 생성한 message를 변형하지 않고
    그대로 MCP error text로 반환한다.

Electron responsibility:

- 현재 활성 프로젝트와 project session 일치 여부 검증
- 프로젝트 Default 또는 전체 명시 좌표 해석
- connection/database/schema lookup
- app store, renderer-facing state, SQL Editor, ERD, code generation 처리
- 실제 DDL 실행은 `execute-query` 경로에서만 처리
- domain validation과 domain error 반환

## Error Codes

현재 구현 기준:

|   Code | Kind                   | 의미                                             |
| -----: | ---------------------- | ------------------------------------------------ |
| -32600 | `invalid-request`      | JSON-RPC request 형식 오류                       |
| -32601 | `method-not-found`     | 알 수 없는 RPC method                            |
| -32602 | `invalid-params`       | params schema 오류                               |
| -32000 | `handler-error`        | handler가 구체 kind 없이 실패를 반환             |
| -32000 | `dispatch-error`       | main → renderer dispatch 중 예상 못한 예외       |
| -32000 | `duplicate-request-id` | renderer bridge pending request id 충돌          |
| -32001 | `unauthenticated`      | NeoSQL Desktop 로그인 필요                       |
| -32001 | `timeout`              | renderer response timeout                        |
| -32002 | `app-not-ready`        | renderer target 또는 renderer handler 준비 안 됨 |
| -32002 | `project-mismatch`     | expectedProjectId와 화면·활성·저장소 ID 불일치      |
| -32002 | `project-not-selected` | Desktop 활성 프로젝트 또는 준비된 session 없음  |
| -32002 | `unavailable`          | project session 초기화 timeout 등 일시 처리 불가 |
| -32003 | `forbidden`            | 현재 사용자에게 project 권한 없음, 또는 대상(명시 좌표 · 기본 커넥션)의 MCP 사용이 꺼짐 · 커넥션 비활성 |
| -32004 | `not-confirmed`        | NeoSQL 확인 창에서 승인을 받지 못함(만료 · 다른 확인 대기 · 확인 중 프로젝트 변경). 실행 안 됨 |

현재 Electron dispatcher는 `connection-not-found`, `schema-not-found`, `execution-failed`
같은 domain-specific kind를 별도 code로 세분화하지 않는다. handler가 `errorKind` 없이
`success: false`를 반환하면 `handler-error` / `-32000`으로 감싼다. Node는 code보다
`error.data.kind`를 기준으로 lifecycle/access error를 분기한다.

`callUpstreamTool`의 오류 변환 순서는 `mapOperationErrorResult` → lifecycle 분기 → `mapErrorResult`다.
`mapOperationErrorResult`를 쓰지 않는 도구(DB 도구 전부, `execute-query` 포함)에서는 `unavailable`·`app-not-ready`
등 lifecycle kind 의 `message`가 클라이언트에 닿지 않고 "앱이 아직 준비되지 않았다"는 공통 응답이 된다.
그래서 앱은 문구로 사용자에게 할 일을 알려야 하는 거절에 lifecycle kind 를 쓰지 않는다 — `execute-query`의 확인 창
거절은 `not-confirmed`, 기본 커넥션이 꺼져 있거나 MCP 사용이 꺼진 좌표 생략 요청은 `forbidden`이다. `create-project`는
`mapOperationErrorResult`로 `unavailable`을 먼저 받아 `not_created`로 돌려주므로 이 문제가 없다.

## Internal runtime status and preparation

`get-runtime-status`는 공개 MCP tool이 아닌
내부 `POST /mcp/rpc` method이며 params는 `{}`다. Node가 요청별 JSON-RPC ID를
보내고 Main이 같은 ID와 자신의 앱 식별·profile을 반환한다.

```json
{"jsonrpc":"2.0","id":1,"method":"get-runtime-status","params":{}}
{"jsonrpc":"2.0","id":1,"result":{"app":"neosql","profile":"local","renderer":"responsive","project":{"state":"loading","projectId":"A"}}}
```

- `app`: `neosql`; `profile`: 요청 MCP의 `prod/dev/local/stage`와 일치해야 한다.
- `renderer: not_ready`이면 `project: null`.
- `renderer: responsive`이면 project는 다음 중 하나다.
  - `not_selected`: projectId null
  - `loading/ready/authentication_required`: projectId 문자열
  - `failed`: projectId 문자열, reason은 `storage_unavailable/initial_sync_failed/initialization_failed/missing_project_config`
  - `user_action_required`: projectId 문자열, reason은 `unlock_project/cleanup_connections/cleanup_members/resolve_missing_driver/project_access_blocked/acknowledge_notice`

조회는 메모리 상태만 읽는다. 인증·프로젝트 선택·초기화·모달·DB 연결을 시작하지 않는다.
Renderer 미준비는 정상 결과이며 Main의 1초 IPC timeout은 `error.data.kind: timeout`이다.
HTTP 연결 종료는 Main의 상태 관찰 pending을 정리하며 늦은 응답을 폐기한다.
Node는 JSON-RPC envelope/ID 및 앱/profile/상태 조합을 검증한다.

준비는 최초 확인부터 전체 40초를 공유하고 상태 조회는 최대 1초, 조회 종료 후 간격은
0.5초다. 설치 조회·OS 실행 명령·HTTP·알림에 취소/기한을 적용한다. 연결 부재 시 설치를
확인하고 짧은 재확인 뒤 OS 실행을 1회 요청한다. 실행 명령 exit 0, Renderer 미준비, 프로젝트 loading 또는 이동 완료를
이번 호출에서 관찰한 경우만 연결 부재·조회 timeout을 재시도한다. 명확한 오류는
`status_check_failed`, 전체 기한은 `readiness_timeout`으로 종료한다. 프로젝트 전환도
기한을 초기화하지 않는다. ready 뒤 원 작업을 1회 보내며 작업 실행 timeout은 별도다.

준비 실패는 `isError: true`의 content text JSON에 `status/message/nextAction/requestSent`
네 필드만 포함한다. status는 `installation_not_found`, `installation_check_failed`,
`activation_failed`, `project_not_selected`, `project_load_failed`, `authentication_required`,
`readiness_timeout`, `user_action_required`, `status_check_failed`, `target_unavailable`,
`project_lookup_failed`, `project_navigation_failed`, `project_mismatch`; requestSent는 false다.
토큰이 있으면 상태 전이 시 `notifications/progress`를 보낸다. 0도 유효한 토큰이며
progress는 증가하는 단계 번호이고 total은 없다. 알림 거절 자체로 작업을 실패시키지 않는다.

원 작업 수신 시 본체가 현재 프로젝트를 다시 검사한다. ready 조회 직후 프로젝트가 바뀌어
`unavailable` 등으로 거부되더라도 이미 전송한 작업의 기존 오류 경로를 유지한다.
이를 requestSent=false 준비 결과로 바꾸거나 재전송하지 않는다.

## Internal project navigation

`open-project`는 공개 도구가 아니다. Renderer가 응답 가능하지만 대상 ID가 다를 때
프로젝트 도구의 공통 준비 흐름에서 한 번만 보낸다. 같은 대상이면 이동 RPC 없이 상태를 판정한다.

```ts
// POST /mcp/rpc, method: 'open-project'
type OpenProjectParams = {
  input: { projectId: string };
  preparationDeadlineAt: number; // Date.now() + remaining preparation milliseconds
};
type OpenProjectResult = {
  projectId: string;
  status: 'navigated' | 'authentication_required' | 'target_unavailable'
    | 'user_action_required' | 'lookup_failed' | 'navigation_failed';
  reason?: 'unsaved_changes'; // user_action_required일 때
};
```

- Main과 Renderer는 절대 시각에서 남은 시간을 계산하며 상한은 40초다. Node HTTP에는
  전체 준비의 남은 시간을 적용한다. 일반 도구 실행 기한과 코드 생성 권한은 별도다.
- 앱의 일반 프로젝트 준비 게이트보다 먼저 처리한다. 로컬 우선 대상 조회·접근 확인 후
  기존 router.push를 기다리고 실제 route ID 및 nextTick을 확인해 navigated를 반환한다.
  데이터 로딩 완료는 이후 get-runtime-status로 확인한다.
- 미저장 변경은 user_action_required/unsaved_changes. 자동 저장·폐기·확인창 대기 없음.
- lookup_failed는 project_lookup_failed, navigation_failed·응답 유실/형식 오류는
  project_navigation_failed로 종료한다. 전체 기한 소진은 readiness_timeout이다.
  이동을 재전송하거나 다른 프로젝트에서 대신 실행하지 않는다.
- HTTP 연결 종료·기한 만료·Renderer 종료는 요청 취소 IPC로 이어진다. 이동 초기 가드와
  beforeResolve에서 취소·기한·dirty를 재검사하며 라우터 완료까지 취소 표식을 유지한다.
- 실제 작업의 context.expectedProjectId는 화면·활성·store ID와 비교한다. 불일치는
  JSON-RPC project-mismatch(-32002)이며 Node 결과는 requestSent:true, operationStarted:false다.
  준비 과정에서 대상 이탈을 발견했으면 project_mismatch, requestSent:false다.
- 이동 RPC 전송은 원래 작업의 requestSent로 계산하지 않는다. 원래 작업 직전에도
  취소·기한을 확인하고 한 번만 전송한다.

`list-projects`·`create-project`는 앱 전용 준비를 쓴다. 설치 확인·OS 실행·Renderer 대기는
같고, Renderer가 응답하면 프로젝트 상태와 관계없이 `app_ready`로 끝낸다. 프로젝트 이동·
대상 비교를 하지 않으며 `--project-id`가 있어도 이동하지 않는다.

상태 메시지·사유 매핑·익명 local 및 배포 지원 범위는
[런타임 수명 계약](../../neosql/docs/mcp/runtime-lifecycle.html#navigation)을 따른다.

## Internal app capabilities

`get-capabilities`는 공개 MCP tool이 아닌 내부 method다. params는 `{}`이고 Electron main이
Renderer를 거치지 않고 답한다(프로젝트가 열려 있지 않아도 된다).

```json
{"jsonrpc":"2.0","id":1,"method":"get-capabilities","params":{}}
{"jsonrpc":"2.0","id":1,"result":{"appVersion":"4.7.0","features":["virtualRelations","dataStandards"]}}
```

- 기능 id는 구버전 앱이 새 입력을 모른 채 **말없이 다른 동작으로** 처리하는 경우에만 둔다. 새 RPC
  method는 구버전 앱이 `method-not-found`로 거절하므로 id가 필요 없다. 응답 필드와 id는 더하기만
  한다. Node는 모르는 필드·id를 무시한다.
- `virtualRelations`: `erd-modify-tables`의 `foreignKeyOperations`에서 `virtual`·`identifying`·
  `conditions`·`pkSchemaName`으로 가상 관계를 더하고 지운다. 이 id가 없는 앱(4.3.0 이하)은 이 필드를
  버리고 실제 FK ADD/DROP으로 처리한다.
- `dataStandards`: `erd-create-tables`·`erd-modify-tables`의 테이블·컬럼에서 `logicalName`과 `domain`을
  받는다. 이 id가 없는 앱(4.6.0 이하)은 두 필드를 버리고 요청의 타입으로 컬럼을 만든 뒤 성공으로 답한다 —
  호출자는 도메인이 지정됐다고 믿게 된다. 표준을 읽는 세 method(`get-data-standards` 등)는 새 method라
  이 id와 무관하다.

Node는 가상 관계 입력(`virtual: true`, 비어 있지 않은 `conditions`, 공백이 아닌 `pkSchemaName` 중 하나)이
있는 `erd-modify-tables` 호출에서만, Desktop 준비 뒤·작업 전송 전에 1초 제한으로 묻는다. `identifying`은
`virtual: true`와 함께일 때만 의미가 있어 따로 보지 않는다. 데이터 표준 입력(공백이 아닌 `logicalName`이나
`domain`)이 있는 `erd-create-tables`·`erd-modify-tables` 호출도 같은 자리에서 묻는다. 공백뿐인 값은 앱이
"주지 않음"으로 읽으므로 묻지 않는다. 한 호출이 두 기능을 모두 쓰면 한 번만 묻고, 없는 기능이 하나라도 있으면
보내지 않는다(먼저 걸린 기능을 알린다). 그 밖의 호출과 도구는 묻지 않고 예전과 같이 보낸다.

| 응답                                           | Node 결과 (`isError: true`, 작업 미전송)                     |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `features`에 필요한 id가 모두 있음             | 작업을 한 번 보낸다                                          |
| `method-not-found`(-32601) — 4.3.0 이하 앱     | `status: app_update_required`, `requestSent: false`          |
| `features`에 없음                              | `app_update_required` + 앱이 알린 `appVersion`               |
| timeout·HTTP 오류·다른 RPC 오류·형식 오류      | `status: capability_check_failed`, `requestSent: false`      |

거절은 요청 전체다. 한 호출에 가상 관계 작업과 일반 FK 작업이 섞여 있어도 아무것도 보내지 않는다.
메시지는 앱 업데이트를 요청하고 일반 FK로 바꿔 보내지 말라고 적는다(데이터 표준은 사용자가 받아들이지 않는 한
`logicalName`·`domain`을 빼고 다시 보내지 말라고 적는다).

결과를 캐시하지 않고 해당 호출마다 묻는다. Node와 앱 사이에는 지속 연결이 없어 "재연결"을 관찰할 수
없고, 두 호출 사이에 사용자가 Desktop을 업데이트하거나 이전 버전으로 되돌릴 수 있다. 묵은 "지원" 캐시는
구버전 앱에 가상 관계를 보내 실제 FK를 만든다. 조회는 main이 바로 답하는 로컬 RPC 한 번이다.

## Methods

| MCP tool             | RPC method           | Electron 호출 | Timeout |
| -------------------- | -------------------- | ------------- | ------: |
| (internal only)     | `get-runtime-status` | yes           |      1s |
| (internal only)     | `get-capabilities`   | yes (main only) |    1s |
| `list-projects`      | `list-projects`      | yes           |     30s |
| `create-project`     | `create-project`     | yes           |     90s |
| `list-connections`   | `list-connections`   | yes           |     30s |
| `list-tables`        | `list-tables`        | yes           |     30s |
| `get-table-details`  | `get-table-details`  | yes           |     30s |
| `get-data-standards` | `get-data-standards` | yes           |     30s |
| `standardize-names`  | `standardize-names`  | yes           |     30s |
| `search-dictionary`  | `search-dictionary`  | yes           |     30s |
| `erd-create-tables`  | `erd-create-tables`  | yes           |     60s |
| `erd-modify-tables`  | `erd-modify-tables`  | yes           |     60s |
| `execute-query`      | `execute-query`      | yes           |     60s |
| (internal only) | `get-code-generation-policy` | yes (main only) | 1s |
| `generate-code` | `generate-code` | yes | policy + 5s (65s) |
| `get-context-help`   | N/A                  | no            |     N/A |

`erd-create-tables`와 `erd-modify-tables`는 NeoSQL ERD 모델만 저장한다. SQL을 생성하거나
실행하지 않으며 연결된 데이터베이스를 변경하지 않는다. `create-tables`와
`modify-tables` 구 이름은 MCP catalog와 Electron RPC whitelist에 등록하지 않는다.
실제 DDL 실행은 `execute-query`를 사용한다.

이 표는 upstream RPC를 호출하거나 upstream context contract와 직접 관련된 MCP tool만
다룬다. `ping`, `get-mcp-session-id`, `get-context-help`는 Node-local tool이다.
`generate-code`는 준비 확인 후 내부 정책 조회와 생성 RPC를 순서대로 호출한다.
가상 관계 입력이 있는 `erd-modify-tables`와 데이터 표준 입력이 있는 `erd-create-tables`·`erd-modify-tables`는
준비 확인 후 `get-capabilities`를 먼저 호출한다.

## `list-projects`

Input: `{}`. 앱 전용 준비 후 `{ sessionId, input: {} }`를 보낸다.

```ts
type ListProjectsResult = {
  projects: Array<{
    projectId: string;
    name: string;
    projectType: 'local' | 'account';
    lastAccessedDt: string | null;
    active: boolean; // 지금 Desktop에 열린 프로젝트
  }>;
  activeProjectId: string | null; // 대시보드면 null
  accountProjects: 'included' | 'signed_out' | 'unavailable';
};
```

Node는 앱 결과 최상위에 `configuredProjectId: string | null`(`--project-id`)을 더해 반환한다.

## `create-project`

Input: `{ name: string; dataSource: string }`. Node는 빈 값을 거부하고 앞뒤 공백을 제거해
보낸다. DBMS 이름 검증은 앱이 한다(대소문자 무시). `--project-id`가 있으면 Node가
`project_conflict`(requestSent:false)로 끝내고 앱을 호출하지 않는다.

`create-project`는 MCP 요청의 취소 신호를 HTTP 요청까지 전달한다. 취소 시 연결을 닫으면
본체가 `mcp-rpc:cancel` IPC로 확인창과 생성 전 후속 작업을 중단한다. 이미 시작된 생성은
롤백을 보장하지 않는다. 다른 작업 RPC는 이 취소 전달을 기본으로 활성화하지 않는다.

앱은 미저장 변경 검사 → NeoSQL 확인창(45초) → 현재 프로젝트 이탈 → 로컬 프로젝트와
설계 전용 커넥션 1개(MCP Default) 생성 → 새 프로젝트로 이동 순서로 처리한다.

확인창은 NeoSQL Desktop 에 뜨고 사용자는 AI 클라이언트를 보고 있다. Node 는 두 길로 알린다:
도구 설명이 모델에게 "호출 전에 앱에서 확인하라고 말하라"고 지시하고, 작업 RPC 직전에 진행
알림(`notifications/progress`, 클라이언트가 progressToken 을 줬을 때만)으로 같은 말을 보낸다.
진행 알림을 보내지 못해도 작업은 그대로 보낸다. timeout 결과도 확인창이 아직 답을 기다리고
있을 수 있다고 적는다.

```ts
type CreateProjectResult = {
  status: 'created';
  projectId: string;
  name: string;
  projectType: 'local';
  dataSource: string;
  connection: {
    connectionId: string;
    name: string;
    databaseName: string | null;
    schemaName: string;
    designOnly: true;
  };
  navigated: boolean; // false면 생성만 됨. 다음 도구 호출의 projectId로 이동한다.
};
```

| 앱 error kind    | 의미                                      | Node 결과                                   |
| ---------------- | ----------------------------------------- | ------------------------------------------- |
| `invalid-params` | 이름 또는 DBMS 오류                       | `{ status: 'not_created', reason, message }` |
| `unavailable`    | 미저장 변경, 다른 확인창 대기, 확인 만료  | `{ status: 'not_created', reason, message }` |
| `forbidden`      | 사용자가 거절                             | `{ status: 'not_created', reason, message }` |
| `handler-error`  | 생성 중 실패(일부 생성 가능)              | `{ status: 'failed', message, nextAction }`  |
| `timeout`·HTTP timeout | 결과 불명                           | `{ status: 'outcome_unknown', message, nextAction }` |

모두 `isError: true`이며 Node는 재시도하지 않는다. 결과가 불명하면 `list-projects`로
생성 여부를 확인하라고 안내한다.

## Database Coordinate Contract

현재 MCP tool인 `list-tables`, `get-table-details`, `get-data-standards`, `standardize-names`,
`search-dictionary`, `erd-create-tables`, `erd-modify-tables`, `execute-query`는
`connectionId`, `database`, `schema`를 모두 명시하거나 모두 생략한다.

- 전체 명시: Node가 세 필드의 존재 여부를 유지해 `params.input`으로 전달한다.
- 전체 생략: Node는 좌표 필드를 만들지 않는다. Renderer가 활성 프로젝트의 enabled
  Default를 해석한다. Default 커넥션이 비활성이거나 MCP 사용이 꺼져 있으면 다른 커넥션으로 넘어가지 않고
  `forbidden`으로 거절한다. message는 둘 중 어느 쪽인지와, 다른 커넥션으로 스스로 바꾸지 말고 사용자에게 물으라는
  지시를 담는다.
- 일부 명시: Node에서 MCP `invalid-params`로 거부하고 upstream을 호출하지 않는다.
- `database: null`: database 계층이 없는 DBMS의 유효한 명시 값이다.
- 명시 좌표가 무효여도 프로젝트 Default로 fallback하지 않는다.

Electron main은 이전 Node 패키지 호환을 위해 기존 `params.context` fallback을 당분간
허용한다. 새 Node는 DB 좌표를 context에 넣지 않지만, 대상 프로젝트(입력 projectId 또는
--project-id)가 있으면 context.expectedProjectId를 별도로 보낸다. Renderer는 어떤 경로로 들어온
요청이든 같은 전체 좌표/Default 및 MCP 정책 검증을 수행한다.

## `list-connections`

Input:

```ts
type ListConnectionsInput = Record<string, never>;
```

Rules:

- 파라미터 없이 현재 NeoSQL Desktop 활성 프로젝트를 사용한다.
- Only connections that are not disabled and have at least one MCP-enabled schema are returned.
- Only schemas with matching `(databaseName, schemaName)` MCP config `enabled === true` are
  returned under each connection.
- Returned `connectionId` values are stringified `Connection.id` values and can be passed as
  per-tool `connectionId` arguments.
- Returned `databaseName` / `schemaName` values can be passed as per-tool `database` / `schema`
  arguments. SQLServer connections additionally expose database-grouped coordinates under
  `databases`.

Result:

```ts
interface ListConnectionsResult {
  connections: ConnectionInfo[];
}

interface ConnectionInfo {
  connectionId: string;
  name: string;
  description: string;
  dataSource: string;
  dbVersion: string;
  profile: ConnectionProfileInfo | null;
  schemas: SchemaInfo[];
  databases?: DatabaseInfo[];
}

interface ConnectionProfileInfo {
  envPreset: string;
  label: string | null;
  protection: string;
}

interface SchemaInfo {
  databaseName: string | null;
  schemaName: string;
  autoCommit: boolean;
}

interface DatabaseInfo {
  databaseName: string | null;
  schemas: SchemaInfo[];
}
```

## `list-tables`

Input:

```ts
interface ListTablesInput {
  connectionId?: string;
  database?: string | null;
  schema?: string;
  search?: string;
}
```

Rules:

- 세 좌표를 모두 명시하거나 모두 생략한다.
- Node는 좌표와 `search`를 모두 `params.input`에 유지한다.
- Electron main이 좌표를 renderer request field로 추출하고 실제 tool payload에서는 제거한다.

Result:

```ts
interface TableInfo {
  tableName: string;
  tableType: string;
  comment: string;
}

type ListTablesResult = TableInfo[];
```

Node handler는 upstream result shape를 변환하지 않고 JSON text로 반환한다. 현재
Electron handler는 배열을 직접 반환한다.

## `get-table-details`

Input:

```ts
interface GetTableDetailsInput {
  tableNames: string[];
  connectionId?: string;
  database?: string | null;
  schema?: string;
}
```

Rules:

- 세 좌표를 모두 명시하거나 모두 생략한다.
- Node는 좌표와 `tableNames`를 모두 `params.input`에 유지한다.
- Electron main이 좌표를 renderer request field로 추출하고 실제 tool payload에서는 제거한다.

Result:

```ts
interface TableDetail {
  tableName: string;
  // 논리명 — NeoSQL 에만 있다. 적은 것이 있을 때만 낸다. 4.6.0 이하 앱은 내지 않는다(없음 ≠ 논리명 없음).
  logicalName?: string;
  tableType: string;
  comment: string;
  columns: Array<{
    columnName: string;
    dataType: string;
    size: number | null;
    decimalDigits: number | null;
    nullable: boolean;
    defaultValue: string;
    primaryKey: boolean;
    comment: string;
    logicalName?: string; // 테이블의 logicalName 과 같은 규칙
    // 컬럼에 지정한 표준 도메인의 이름. 지정했고 커넥션의 도메인 팩에 그 도메인이 있을 때만 낸다.
    domain?: string;
  }>;
  indexes: Array<{
    indexName: string;
    unique: boolean;
    columns: string[];
  }>;
  foreignKeys: Array<{
    fkName: string;
    fkColumnName: string;
    pkTableName: string;
    pkColumnName: string;
  }>;
  // NeoSQL 에만 있는 가상 관계. FK 가 아니므로 foreignKeys 와 다른 칸이다 — FK DDL 로 바꾸지 않는다.
  // 4.3.0 이하 앱은 이 칸을 내지 않는다(없음 ≠ 가상 관계 없음). Node 는 그대로 전달한다.
  virtualRelations?: Array<{
    name: string;
    pkTableName: string;
    pkSchemaName?: string; // 참조 테이블이 이 테이블과 다른 schema 일 때만
    identifying: boolean;
    pairs: Array<{ fkColumnName: string; pkColumnName: string }>;
    conditions: Array<{ side: 'child' | 'parent'; column: string; value: string }>;
  }>;
  constraints: Array<{
    name: string;
    type: string;
    columns?: string[];
    expression?: string;
    exclusionClause?: string;
    deferrable?: boolean;
    initiallyDeferred?: boolean;
  }>;
}

interface GetTableDetailsResult {
  tables: TableDetail[];
  notFound?: string[];
}
```

## Data standards tools

`get-data-standards`, `standardize-names`, `search-dictionary` 는 커넥션에 지정한 데이터 표준(표준단어 사전 ·
도메인 팩)을 읽는다. 셋 다 읽기 전용이고 DB 에 가지 않으므로 designOnly 커넥션에서도 된다. 앱은 **저장된 것만**
읽는다(저장하지 않은 사전 · 도메인 편집은 넣지 않는다). NeoSQL 의 AI Chat 도구와 같은 함수가 답하므로 두 통로의
결과가 같다.

- 4.6.0 이하 앱에는 이 method 들이 없다. Electron main 이 `method-not-found`(-32601)로 거절하고, Node 는 그것을
  `status: app_update_required`(`method`, `message`, `nextAction`)로 바꿔 돌려준다. 모르는 method 는 아무것도
  하지 않으므로 미리 묻지 않고 한 번 보낸다.
- 표준이 지정되지 않은 커넥션은 오류가 아니다. 요약은 `dictionary: null` · `domainPack: null`, 변환은
  `physicalName: null`, 검색은 0건이다.
- 세 좌표를 모두 명시하거나 모두 생략한다. 커넥션의 MCP 접근이 꺼져 있으면 다른 도구와 같이 `forbidden` 이다.
- 사전 · 도메인 팩을 지정하거나 바꾸는 method 는 없다(사전 관리 권한을 가진 사람이 NeoSQL 에서 한다).
- 크기 제한은 Node 와 앱이 같은 값으로 검사한다: 이름 1~100개, 검색어 1~20개, `limit` 1~20(기본 10),
  이름 · 검색어 하나는 공백이 아니고 최대 200자(code point).

```ts
type CoordinateInput = { connectionId?: string; database?: string | null; schema?: string };

type GetDataStandardsInput = CoordinateInput;

interface StandardDomain {
  name: string;
  type: string; // 이 DBMS 에서 컬럼에 들어갈 타입 표기 — VARCHAR(100), DECIMAL(10,2)
  nullable: boolean;
  defaultValue?: string;
  autoIncrement?: true;
  enumValues?: string[];
  category?: string;
  description?: string;
}

interface GetDataStandardsResult {
  dictionary: { name: string; wordCount: number; matchType: string } | null;
  domainPack: { name: string; domainCount: number } | null;
  domains: StandardDomain[]; // 최대 500개
  domainsTruncated: boolean; // true 면 나머지는 search-dictionary 로 찾는다
}

interface StandardizeNamesInput extends CoordinateInput {
  kind: 'TABLE' | 'COLUMN';
  names: string[];
}

interface StandardizeNamesResult {
  // 요청한 이름마다 하나씩, 같은 순서
  results: Array<{
    logicalName: string; // 요청한 이름 그대로
    physicalName: string | null; // 이 DBMS 의 저장 케이스. 읽어낸 단어가 없으면 null
    complete: boolean; // false 면 physicalName 이 논리명을 다 담지 못했다
    standardLogicalName?: string; // 동의어 · 금칙어를 표준단어로 바꾼 논리명(바꾼 것이 있을 때만)
    words: Array<{ text: string; word: string; abbreviation: string; via?: 'synonym' | 'forbidden' }>;
    unmatched: string[];
    forbidden: Array<{ text: string; use: string }>;
    suggestedDomains: string[]; // COLUMN 에만. 앞의 것이 더 맞다
  }>;
}

interface SearchDictionaryInput extends CoordinateInput {
  queries: string[];
  scope?: 'WORDS' | 'DOMAINS' | 'ALL'; // 기본 ALL
  limit?: number; // 검색어마다 단어 · 도메인 각각의 상한
}

interface SearchDictionaryResult {
  // 검색어마다 하나씩, 같은 순서. 일치 → 앞부분 일치 → 포함 순
  results: Array<{
    query: string;
    words: Array<{
      name: string;
      abbreviation: string;
      matched: 'name' | 'abbreviation' | 'synonym' | 'forbidden' | 'related' | 'description';
      domain?: string;
      synonyms?: string[];
      forbiddenWords?: string[];
      relatedWords?: string[];
      antonyms?: string[];
      description?: string;
    }>;
    wordsTruncated: boolean;
    domains: StandardDomain[];
    domainsTruncated: boolean;
  }>;
}
```

## `execute-query`

Input:

```ts
interface ExecuteQueryInput {
  sql: string;
  connectionId?: string;
  database?: string | null;
  schema?: string;
}
```

Rules:

- DDL (`CREATE`, `ALTER`, `DROP`, `TRUNCATE`, ...)은 허용되지만 NeoSQL 쪽 승인 게이트를
  거친다. 정책에 따라 즉시 실행 / 사용자 확인 다이얼로그 / 즉시 거절 중 하나이며, 거절
  사유는 **에러 메시지 문자열로만** 전달된다 — Node가 RPC 에러를 `{success:false, message}`로
  변환하면서 error code와 `data.kind`를 버리기 때문이다. 문구가 재시도 가능 여부를 명시한다.
  게이트의 거절 kind 는 `forbidden`(설정 차단 · 사용자 취소)과 `not-confirmed`(만료 · 다른 확인 대기 ·
  확인 중 프로젝트 변경) 둘뿐이다. lifecycle kind 로 거절하면 위 변환 전에 `app_not_ready`로 바뀌어 문구가
  사라진다.
- 확인 다이얼로그는 동시에 하나만 뜬다. 대기 중인 확인이 있으면 다음 DDL 요청은 모달 없이
  즉시 거절된다.
- 확인 다이얼로그는 NeoSQL 에 뜨고 사용자는 AI 클라이언트를 보고 있다. 도구 설명이 모델에게 "DDL 과
  WHERE 없는 UPDATE/DELETE 를 보내기 전에 확인 창이 뜰 수 있다고 말하라"고 지시한다. 모델은 정책을 모르므로
  "뜰 수 있다"로만 말한다. 앱은 다이얼로그가 떠 있는 동안 창이 뒤에 있으면 작업 표시줄 아이콘을 깜빡이고,
  만료 문구에 창이 뜬 이유(커넥션 보호 모드 / 스키마 변경 항목 꺼짐)와 누를 버튼 이름을 화면 언어로 담는다.
  진행 알림(`waitingMessage`)은 쓰지 않는다 — Node 는 다이얼로그가 실제로 떴는지 모르고, 호스트가 진행 알림을
  보여 주는지도 확인되지 않았다.
- SELECT/EXPLAIN returns up to 200 rows.
- 세 좌표를 모두 명시하거나 모두 생략하며 Node는 이를 `params.input`에 유지한다.
- Electron main이 좌표를 renderer request field로 추출하고 SQL payload에서는 제거한다.

Result:

```ts
type ExecuteQueryResult =
  | {
      type: 'SELECT';
      sql: string;
      executionTimeMs: number;
      columns: string[];
      columnTypes: string[];
      rows: unknown[][];
      rowCount: number;
      truncated: boolean;
    }
  | {
      type: 'UPDATE';
      sql: string;
      executionTimeMs: number;
      affectedRows: number;
      autoCommit: boolean;
      message?: string;
    }
  | {
      type: string;
      sql: string;
      executionTimeMs: number;
    };
```

## `erd-create-tables`

Input:

```ts
interface ErdCreateTablesInput {
  tableDefinitions: McpTableDef[];
  connectionId?: string;
  database?: string | null;
  schema?: string;
}

interface McpTableDef {
  name: string;
  logicalName?: string; // 최대 200자. 공백뿐이면 주지 않은 것
  remarks: string;
  columns: McpColumnDef[];
  primaryKeys: string[];
  importedKeys: McpImportedKeyDef[];
  indexes: McpIndexDef[];
  constraints: McpConstraintDef[];
}

interface McpColumnDef {
  name: string;
  type: string;
  size: number;
  decimalDigits: number;
  nullable: boolean;
  autoIncrement: boolean;
  defaultValue: string;
  remarks: string;
  logicalName?: string; // 최대 200자
  domain?: string; // 표준 도메인 이름. 최대 200자
}

interface McpImportedKeyDef {
  fkName: string;
  fkColumnName: string;
  pkTableName: string;
  pkColumnName: string;
  deferrable: boolean;
  initiallyDeferred: boolean;
}

interface McpIndexDef {
  indexName: string;
  columnNames: string[];
  unique: boolean;
}

interface McpConstraintDef {
  name: string;
  type: 'UNIQUE' | 'CHECK' | 'EXCLUSION' | string;
  columns: string[];
  expression: string;
  exclusionClause: string;
  deferrable: boolean;
  initiallyDeferred: boolean;
  comment: string;
}
```

Rules:

- 세 좌표를 모두 명시하거나 모두 생략하며 Node는 이를 `params.input`에 유지한다.
- Electron main이 좌표를 renderer request field로 추출하고 ERD payload에서는 제거한다.
- 새 테이블은 `isAdded: true`인 가상 모델로 저장하며 실제 SQL/DDL은 생성하거나 실행하지 않는다.
- 성공한 테이블은 `MCP: {sessionId}` ERD에 배치한다.

Data standards semantics (`logicalName`, `domain` — `erd-modify-tables` 의 컬럼 ADD/MODIFY · 테이블에도 같다):

- 4.6.0 이하 앱은 두 필드를 버린다. Node 는 앱이 `dataStandards` 기능을 알릴 때만 요청을 보낸다
  ([Internal app capabilities](#internal-app-capabilities)).
- `logicalName` 은 NeoSQL 에만 저장하는 업무 이름이다. 코멘트가 아니고 DDL 을 만들지 않는다. 물리명(`name`)은
  여전히 필수다 — 앱이 논리명에서 물리명을 만들어 주지 않는다. 사전이 논리명을 끝까지 읽었는데 준 물리명이 그
  변환 결과와 다르면 `warnings` 로 알린다(테이블은 만든다).
- `domain` 은 커넥션에 지정한 도메인 팩의 도메인 이름이다. 컬럼의 타입 · 크기 · 소수 자릿수 · ENUM 값은 도메인에서
  오고 요청의 값은 버린다(다르면 `warnings`). 컬럼은 그 도메인에 물린 채 저장된다. NOT NULL 은 요청과 도메인 중
  하나라도 NOT NULL 이면 NOT NULL, 기본값은 요청이 준 값이 있으면 그것 · 없으면 도메인의 것, 자동증가는 요청의 값이다.
- 모르는 도메인 이름, 도메인 팩이 없는 커넥션의 `domain`, 값 없는 ENUM 도메인은 그 테이블 전체의 실패다
  (`failed[]`, 그 테이블에는 아무것도 적용하지 않는다).
- `erd-modify-tables` 의 MODIFY 가 `domain` 없이 도메인에 물린 컬럼의 타입을 바꾸면 물림을 풀고 `warnings` 로 알린다.

Result:

```ts
interface ErdCreateTablesResult {
  summary: {
    requested: number;
    createdInErd: number;
    failed: number;
  };
  // warnings: 도메인으로 바뀐 타입, 사전의 변환 결과와 다른 이름. 테이블은 만들어졌다.
  created: Array<{ name: string; warnings?: string[] }>;
  failed?: Array<{ name: string; error: string }>;
  // 사용자가 DDL 승인을 거쳐야 하는 멤버면(계정 프로젝트의 DDL 제한 역할) 만든 테이블은 팀 설계가 아니라 그 사용자의
  // 승인 대기 변경으로 저장된다. 만든 테이블이 있을 때만 싣는다. message 는 AI 가 읽을 안내다.
  pendingApproval?: { tables: string[]; message: string };
}
```

## `erd-modify-tables`

Input:

```ts
interface ErdModifyTablesInput {
  alterations: McpAlterTableDef[];
  connectionId?: string;
  database?: string | null;
  schema?: string;
}

interface McpAlterTableDef {
  tableName: string;
  newTableName: string;
  logicalName?: string; // 생략하면 그대로 둔다
  remarksOperation?: McpRemarksOperation | null;
  primaryKeyOperations?: McpPrimaryKeyOperation[] | null;
  columnOperations: McpColumnOperation[];
  indexOperations: McpIndexOperation[];
  foreignKeyOperations: McpForeignKeyOperation[];
  constraintOperations: McpConstraintOperation[];
}

interface McpRemarksOperation {
  modify?: boolean;
  remarks?: string;
}

interface McpPrimaryKeyOperation {
  action: 'ADD' | 'DROP';
  columnName: string;
}

interface McpColumnOperation {
  action: 'ADD' | 'DROP' | 'MODIFY' | 'RENAME';
  columnName: string;
  newColumnName: string;
  afterColumn: string;
  type: string;
  size: number;
  decimalDigits: number;
  nullable: boolean;
  autoIncrement: boolean;
  defaultValue: string;
  remarks: string;
  logicalName?: string; // ADD / MODIFY. 생략하면 그대로 둔다
  domain?: string; // ADD / MODIFY. 표준 도메인 이름 (erd-create-tables 의 Data standards semantics)
}

interface McpIndexOperation {
  action: 'ADD' | 'DROP';
  indexName: string;
  columnNames: string[];
  unique: boolean;
}

interface McpForeignKeyOperation {
  action: 'ADD' | 'DROP';
  fkName: string;
  fkColumnName: string;
  pkTableName: string;
  pkColumnName: string;
  deferrable: boolean;
  initiallyDeferred: boolean;
  // 아래는 가상 관계(virtual=true)에만 쓴다. 생략 가능.
  virtual?: boolean;
  identifying?: boolean;
  pkSchemaName?: string;
  conditions?: Array<{ side: 'child' | 'parent'; column: string; value: string | number }>;
}

interface McpConstraintOperation {
  action: 'ADD' | 'DROP';
  name: string;
  type: 'UNIQUE' | 'CHECK' | 'EXCLUSION' | string;
  columns: string[];
  expression: string;
  exclusionClause: string;
  deferrable: boolean;
  initiallyDeferred: boolean;
}
```

Remarks operation semantics:

- `null`, omitted, or `modify: false`: no table comment change.
- `{ modify: true, remarks: "..." }`: apply the comment. Empty string is an intentional
  comment update.

Primary key operation semantics:

- `null`, omitted, or `[]`: no primary key change.
- `ADD`: append the column to the current primary key.
- `DROP`: remove that column from the current primary key.
- Dropping all primary key columns requires one explicit `DROP` operation per current PK column.
- Legacy `newRemarks` and `newPrimaryKeys` inputs are rejected by the Node MCP tool schema.

Virtual relation semantics (`foreignKeyOperations` with `virtual: true`):

- 가상 관계는 NeoSQL 에만 저장되고 DDL 을 만들지 않는다. 쓰임은 DB 가 성능 때문에 만들지 않은 실제 FK 와,
  컬럼과 고정값으로 맺는 코드 · 카테고리 매핑이다.
- 4.3.0 이하 앱은 이 필드를 버리고 실제 FK 로 처리한다. Node 는 앱이 `virtualRelations` 기능을 알릴 때만
  요청을 보낸다([Internal app capabilities](#internal-app-capabilities)).
- 앱이 FK 추가 창과 같은 검증을 한다: 참조 테이블 · 컬럼이 있어야 하고(새 컬럼을 만들지 않는다), 같은 connection ·
  database(SQLite 는 같은 schema), 컬럼 짝 1개 이상, 식별 관계는 부모 PK 컬럼만 · 고정값 없음, 숫자 컬럼에는 숫자 값,
  이름은 테이블 안에서 FK 와 가상 관계를 통틀어 하나.
- 여러 컬럼 관계는 같은 `fkName` 의 ADD 를 컬럼 짝마다 보낸다. 짝 하나인 ADD 는 `fkName` 을 비워 이름을 받을 수 있다.
- 가상 관계 작업은 FK 작업 뒤에, DROP 을 ADD 보다 먼저 적용한다. virtual 없는 DROP 은 가상 관계를 지우지 않고,
  virtual DROP 은 FK 를 지우지 않는다(둘 다 warnings 로 안내).
- 적용하지 못한 작업은 테이블의 `warnings` 로 알리고, 더하고 지운 이름은 `modified[].virtualRelations` 로 돌려준다.
- `erd-create-tables` 의 `importedKeys` 는 실제 FK 만 받는다. 가상 관계는 테이블을 만든 뒤 이 도구로 더한다.
- 세 좌표를 모두 명시하거나 모두 생략하며 Node는 이를 `params.input`에 유지한다.
- Electron main이 좌표를 renderer request field로 추출하고 ERD payload에서는 제거한다.
- 기존 테이블은 dirty 모델로만 저장하며 실제 SQL/DDL은 생성하거나 실행하지 않는다.
- 인덱스, FK, UNIQUE/CHECK/EXCLUSION 변경은 기존 ERD 모델 동작과 동일하게 저장한다.
- 성공한 테이블은 `MCP: {sessionId}` ERD에 배치한다.

Result:

```ts
interface ErdModifyTablesResult {
  summary: {
    requested: number;
    modifiedInErd: number;
    failed: number;
  };
  modified: Array<{
    name: string;
    warnings?: string[];
    // 이 테이블에서 더하고 지운 가상 관계 이름(이름을 비운 ADD 는 만든 이름)
    virtualRelations?: { added: string[]; dropped: string[] };
  }>;
  failed?: Array<{ name: string; error: string }>;
  // erd-create-tables 와 같다 — DDL 승인을 거쳐야 하는 사용자가 고친 테이블은 승인 대기 변경으로 저장된다.
  // 그 사용자는 다른 멤버가 저장하고 아직 DB 에 반영하지 않은 변경이 있는 테이블을 고치지 못한다(failed 로 돌려준다).
  pendingApproval?: { tables: string[]; message: string };
}
```

## `generate-code`

Input: `{ tableNames: string[], connectionId?, database?, schema? }`. The table array
must be nonempty with nonblank names; there is no table-count cap. Coordinates follow
the existing all-or-none rule. Packs come from project settings; no pack selector or
preview-only option is exposed.

After Desktop readiness, Node calls `get-code-generation-policy` with `{}` and a 1s
request timeout. Main responds without consulting Renderer:

```json
{"version":1,"executionTimeoutMs":60000,"responseGraceMs":5000}
```

Node validates version and timer bounds, then calls `generate-code` once:

```json
{"sessionId":"<stdio-session>","expectedTimeoutMs":60000,"input":{"tableNames":["users","orders"]}}
```

The request timeout is executionTimeoutMs + responseGraceMs. Main rejects a missing or
mismatched expectedTimeoutMs before dispatch. There is no cached/fallback 60s constant in
Node and no automatic operation retry. Older Desktop versions without the policy RPC
return `policy-unavailable` with no generation started.

Renderer prepares metadata and entities, applies project packs and uses the shared GUI
installer. Anonymous local projects use the same pack-consumption policy as GUI. The
`paid` template value is `sessionStore.account?.paid ?? false`.

Completed execution returns JSON in MCP text content:

```ts
interface GenerateCodeResult {
  status: 'completed' | 'partial' | 'failed' | 'skipped' | 'needs-configuration';
  message: string;
  files: Array<{ tableName: string; packKey: string; templateId?: number; path: string }>;
  skipped: Array<Target & { reason: string; message: string }>;
  failures: Array<Target & { stage: 'metadata' | 'entity' | 'pack' | 'render' | 'install'; reason: string; message: string }>;
  configurationRequired?: Array<{ key: string; message: string; settingsPath: string }>;
}
interface Target { tableName?: string; packKey?: string; templateId?: number; path?: string; }
```

`files` reports actual absolute paths, including alternate paths. Render failures are
not installed. Disabled installs, disabled overwrites, empty packs/results and missing
needle markers are skips. A write followed by chmod/gitAdd failure appears in both
files and failures. Possible remaining work continues after ordinary failures.

Success + failure is `partial`; failures without writes are `failed`; only skips are
`skipped`. Only `failed` sets MCP isError among these execution statuses. Missing root,
packs or declared required global variables returns `needs-configuration` before
rendering/writing, with empty outcome arrays and instructions. Internal handler success
means the result was delivered, while the nested status describes generation outcome.
Input/access/lifecycle errors continue to use existing RPC errors.

Main assigns an internal UUID and a monotonic deadline to every generation request.
Timeout, HTTP disconnect or Renderer closure deactivates it. Renderer checks cancellation
between awaits; the dedicated MCP installation IPC verifies the sender and active UUID
before each filesystem mutation. GUI entry points keep their existing template rules.
An OS operation already started may finish after expiry; existing changes are not rolled
back. Late results do not reactivate the request.

Electron timeout maps to `timed-out`; Node timeout, unreliable HTTP response, invalid
result, or app-not-ready/unavailable/handler-error after the operation request maps to
`outcome-unknown`. Both set isError and resultsComplete:false, omit an
unverified files list, and instruct the caller to inspect IDE/Git changes before retrying.
They never claim zero files changed. Full progress persistence/resume is outside this MVP.

## Open Items

- 현재 Electron은 project session 초기화 실패를 `unavailable`로 반환하고 renderer 준비
  실패를 `app-not-ready`로 반환한다. Node lifecycle mapper는 두 kind를 같은 사용자
  경험으로 처리한다. 장기적으로 두 kind를 그대로 둘지, 하나의 lifecycle kind로 통일할지
  결정이 필요하다.
- 현재 renderer timeout은 `kind: "timeout"`이지만 code가 `-32001`로
  `unauthenticated`와 겹친다. Node는 kind를 기준으로 처리하므로 동작상 문제는 작지만,
  장기적으로는 timeout 전용 code를 분리하는 편이 명확하다.
- Node generates an upstream `sessionId` once per server instance/stdio connection. This
  is not the MCP Streamable HTTP `Mcp-Session-Id` header; it is a NeoSQL upstream grouping
  key.
