# HTML 교안

과정 교안(과정 설정 > 교안·실습 > 교안)은 PDF 말고 HTML 로도 올릴 수 있다.

## 올리는 형식

- `.html`/`.htm` 파일 하나 — 그대로 진입점(`index.html`)이 된다.
- `.zip` — 이미지·CSS·JS 를 함께 담은 교안. 진입점은 **zip 맨 위의 `index.html`**, 또는 **맨 위 폴더 하나 안의 `index.html`**(그 폴더를 벗겨 낸다). 둘 다 아니면 거부한다.
  macOS 부산물(`__MACOSX/`, `.DS_Store`)은 건너뛴다.
- 거부: `..`·절대 경로·역슬래시가 든 이름, 심볼릭 링크, 같은 경로 두 번·파일 `a` 와 폴더 `a/…` 가 함께 있는 zip, 항목 2000개 초과, 풀린 크기 합이 `AXLAB_MAX_UPLOAD_MB`(기본 200) 초과.
- 서버는 올린 파일을 `AXLAB_DATA_DIR/files/<과정>/<파일 id>` 에, 푼 교안을 `AXLAB_DATA_DIR/files/<과정>/deck-<파일 id>/` 에 둔다. 교안을 바꾸거나 지우면 둘 다 지운다.
- 교안 안의 외부 주소(CDN 글꼴·라이브러리 등)는 만든 사람이 정한다(막지 않는다). 인터넷이 없는 교육장이면 zip 에 함께 담는다.

## 보안

강사가 올린 HTML 은 임의의 스크립트다. 앱과 같은 출처에서 돌면 앱 쿠키·API 에 닿는다. 그래서

- 교안 파일은 `/api/courses/<과정>/deck/<열쇠>/<경로>` 로만 보내고, 응답마다 `Content-Security-Policy: sandbox allow-scripts allow-popups allow-forms`(`allow-same-origin` 없음),
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, 확장자에 맞는 형식을 붙인다. 주소를 새 탭으로 열어도 샌드박스다.
- 학습 화면은 같은 `sandbox` 속성의 iframe 으로만 보여 준다 — 교안은 불투명 출처에서 돈다.
- 불투명 출처의 하위 요청(css·js·이미지)에는 세션 쿠키가 붙지 않는다. 그래서 주소에 **열쇠**를 넣는다: 사람·교안 파일·만료(12시간)를 서버 비밀로 서명한 값.
  요청마다 그 사람이 아직 과정 소속인지, 교안 기능이 (학습자에게) 꺼지지 않았는지, 그 파일이 지금 교안인지 다시 본다. 아니면 403. 경로는 교안 폴더 밖으로 못 나간다(404). 오류 응답(예상 못 한 500 포함)에도 같은 머리글을 붙인다.
  열쇠가 든 주소를 남에게 주면 만료 전까지는 그 사람도 교안을 볼 수 있다 — 화면을 새로 열면 새 열쇠를 받는다.

## 쪽 맞추기 규약 (선택)

교안이 이 규약을 따르면 앱의 쪽 이동 막대·강사 따라가기·공유가 교안 쪽을 쓴다. 따르지 않으면 앱은 쪽 이동 막대를 숨기고 교안이 스스로 넘긴다.

| 방향 | 메시지 | 뜻 |
|---|---|---|
| 교안 → 앱 | `parent.postMessage({ type: 'axlab:state', page, total }, '*')` | 지금 쪽(1부터)과 전체 쪽 수. 처음 뜰 때와 쪽이 바뀔 때마다 보낸다 |
| 앱 → 교안 | `{ type: 'axlab:goto', page }` | 그 쪽으로 이동 |
| 앱 → 교안 | `{ type: 'axlab:key', key: 'ArrowLeft' \| 'ArrowRight' }` | 교안이 state 를 보내지 않을 때, iframe 밖에 초점이 있는 상태에서 누른 ←/→ |

- 앱은 그 iframe 이 보낸 메시지(`event.source`)만 받고, `page`·`total` 이 정수(1 ≤ page ≤ total ≤ 10000)가 아니면 무시한다.
- 교안 쪽에서도 `event.source === parent` 인 메시지만 받는 것이 좋다.
- iframe 에 초점이 있으면 키 입력은 교안이 직접 받는다. 밖에 있으면(입력 칸·라디오·선택 상자·탭·메뉴·목록·슬라이더·화면 나누기 막대·모달처럼 ←/→ 를 스스로 쓰는 곳은 빼고) 앱이 ←/→ 를 받아 state 를 보낸 교안에는 `goto` 로, 아니면 `axlab:key` 로 넘긴다.

예시: [`docs/examples/html-deck.html`](examples/html-deck.html) — 세 쪽짜리 교안. `<script>` 부분만 다른 교안에 옮겨 쓰면 된다.
