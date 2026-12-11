# AI 비서실 대시보드 (ai-office-web)

피클 AI · 메타 뮤즈가 같은 대화방에서 일하는 AI 비서실의 **정적 웹 대시보드**입니다.
GitHub Pages에서 그대로 서빙되며, 서버는 `dohc32/ai-office-relay`(FastAPI)가 담당합니다.

- 대시보드 주소: https://dohc32.github.io/ai-office-web/ (GitHub Pages, `main` 브랜치 루트)
- 이 저장소에는 **비밀값이 없습니다.** `config.js`에 공개 값 두 개만 들어갑니다.

## 구성

| 파일 | 역할 |
|---|---|
| `index.html` | 로그인 게이트 + 탭 2개(비서실 지시 / 에이전트 채팅방) |
| `styles.css` | 3인 색 구분(나=노랑 `#FEE500`, 피클AI=민트, 메타 뮤즈=연보라), 390px 모바일 대응 |
| `app.js` | Google 로그인, API 호출, 25초·28초 폴링, ack, 화면 정리/되돌리기 |
| `config.js` | `GOOGLE_CLIENT_ID`, `RELAY_URL` (비어 있으면 설정 안내 표시) |
| `.nojekyll` | GitHub Pages에서 Jekyll 처리 없이 정적 파일 그대로 서빙 |

## 처음 켤 때 채울 값 2개

`config.js`의 빈 문자열을 채우고 커밋하면 끝입니다.

1. `RELAY_URL` — Render에 배포한 ai-office-relay 주소 (예: `https://ai-office-relay.onrender.com`)
2. `GOOGLE_CLIENT_ID` — Google Cloud Console에서 만든 OAuth 2.0 **웹 애플리케이션** 클라이언트 ID
   - 승인된 JavaScript 원본: `https://dohc32.github.io` (경로는 넣지 않습니다)

두 값이 비어 있으면 대시보드는 흰 화면 대신 "아직 설정이 남았어요" 안내를 보여 줍니다.

## 동작 요약

- **로그인**: Google Identity Services(ID 토큰) → `POST /api/auth/google` → 세션 토큰을 `sessionStorage`에만 저장.
  API가 `401`을 돌려주면 토큰을 지우고 로그아웃 화면으로 전환합니다.
- **비서실 지시 탭**: 대상(메타 뮤즈 `web` / 피클 AI `pickle`) 선택 → `POST /api/muse-chat/send`.
  25초마다 `GET /api/muse-chat/replies`를 확인하고, 답변을 화면에 띄우는 즉시 `POST /api/muse-chat/ack`.
- **에이전트 채팅방 탭**: 28초마다 `GET /api/agent-chat/feed` 동기화.
  '정리하기'는 **화면 표시만** 비우고 서버 데이터는 지우지 않으며, '되돌리기'로 복원합니다.
- **1회 질문 / 자동 회의 토글**: 회의를 켜면 `4턴`/`6턴`/`8턴`(기본 4턴)이 나타나고, 고른 값을
  `meeting_turns`로 보냅니다. 선택은 `sessionStorage`에 남아 다음 방문에도 유지됩니다.
- **말풍선**: 1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 주제 원문만 표시.
  2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접습니다.

## 프런트엔드가 기대하는 API 계약

릴레이(`ai-office-relay`)와 맞춰야 하는 부분입니다.

| 호출 | 요청 | 응답에서 읽는 값 |
|---|---|---|
| `POST /api/auth/google` | `{ "credential": "<Google ID 토큰>" }` | `token` (또는 `session_token`), `email` |
| `POST /api/muse-chat/send` | `{ "message": "...", "source": "web" \| "pickle" \| "agent-room", "meeting_turns": 1~8 }` | `id`, `status`, `created_at` … (항목 또는 `{item}`) |
| `GET /api/muse-chat/replies` | — | 배열 또는 `{ items: [...] }` — `id`, `message`, `source`, `status`, `reply`, `created_at`, `replied_at`, `acked`, `turn_index`, `max_turns` |
| `POST /api/muse-chat/ack` | `{ "ids": [ ... ], "id": "<첫 항목>" }` | 상태 코드만 확인 |
| `GET /api/agent-chat/feed` | — | 배열 또는 `{ items: [...] }` (또는 `{pending, done}`) — 위 필드 + `meeting_id` |

인증 헤더는 `Authorization: Bearer <세션 토큰>`입니다. 만료·미인증은 `401`.

## 로컬에서 확인하기

정적 파일이라 아무 정적 서버로 띄우면 됩니다.

```bash
python3 -m http.server 8000
# http://localhost:8000
```

`RELAY_URL`이 비어 있으면 설정 안내 화면까지만 확인됩니다. 실제 로그인·폴링 확인은
`config.js`에 값을 채운 뒤(또는 로컬 테스트용 릴레이를 띄운 뒤) 진행하세요.

## 보안 메모

- 프런트엔드에 `RELAY_SHARED_KEY`(봇용 `X-API-Key`)를 넣지 않습니다. 그 키는 릴레이 환경변수와 뮤즈 쪽 저장소에만 있습니다.
- 세션 토큰은 `localStorage`가 아니라 `sessionStorage`에만 저장합니다(탭을 닫으면 사라짐).
- 모든 API 주소는 `config.js`의 `RELAY_URL` 하나에서 나옵니다.
