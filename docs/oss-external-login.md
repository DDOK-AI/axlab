# 외부 로그인 설정 (운영자용)

외부 로그인은 **켜 두지 않으면 아무것도 보이지 않습니다.** 인터넷이 없어도 계정 로그인·PIN 입장은 그대로 됩니다.
`AXLAB_OIDC_PROVIDERS` 를 설정하면 로그인 화면 `계정 로그인` 탭 아래에 공급자마다 `○○로 로그인` 버튼이 생깁니다.

## 먼저 알아 둘 것

- **공개 도메인이 필요합니다.** Google·Kakao·Naver 같은 공급자는 사용자를 `http://192.168.x.x:3000` 같은 사설 IP·`localhost` 주소로 돌려보내지 않습니다(리다이렉트 URI 로 등록할 수 없습니다). 교육장 내부 IP 로만 접속하는 설치에서는 쓸 수 없습니다.
  `AXLAB_PUBLIC_URL=https://lms.example.com` 처럼 https 공개 주소를 정하고, 그 주소로 접속되게 하세요.
- 사내 IdP(Keycloak 등)가 같은 내부망에 있다면 사설 주소도 됩니다 — 막는 쪽은 공급자이지 AXLAB 이 아닙니다.
- **외부 로그인으로 생긴 계정은 늘 수강생 계정입니다.** 첫 강사는 첫 설정(`/setup`)으로, 추가 강사는 `AXLAB_ALLOW_SIGNUP=true` 일 때 이메일 가입(`/signup`)으로 만듭니다.
- **과정에는 강사가 이메일로 붙입니다.** 외부 로그인 사용자가 한 번 로그인한 뒤, 강사가 명단에서 그 이메일로 교육생(또는 보조강사)을 추가하면 소속이 붙습니다. 비밀번호는 만들지도 바꾸지도 않습니다(외부 계정은 비밀번호 초기화 대상이 아닙니다).
  단 **공급자가 확인한 이메일**(`email_verified`)인 계정만 붙습니다. 이메일을 확인하지 않는 공급자로는 로그인은 되지만 명단에 붙일 수 없습니다(409 '이미 다른 과정에서 쓰는 아이디예요').
- **이메일이 같아도 기존 계정에 합치지 않습니다.** 명단·가입으로 만든 계정의 이메일은 강사가 적은(확인되지 않은) 값이라, 같은 이메일로 외부 로그인하면 남의 계정을 가로챌 수 있기 때문입니다.
  같은 이메일의 계정이 이미 있으면 로그인이 실패하고 "같은 이메일의 계정이 이미 있어요" 안내가 나옵니다. 그 사람은 기존 계정(아이디·비밀번호)으로 로그인하면 됩니다.
  (처음 외부 로그인으로 만든 계정은 다음부터 정상 로그인됩니다.)
- 공급자가 이메일을 주지 않으면(카카오는 이메일 동의 항목을 켜야 합니다) 로그인할 수 없습니다.
- **공급자는 운영자가 직접 등록합니다.** 교육장 사설 IP 로만 운영하는 설치에서 외부 계정 로그인을 대신 중개해 주는 기능은 AXLAB OSS 범위에 없습니다 — 외부 로그인이 필요하면 공개 도메인을 두거나 같은 내부망의 사내 IdP 를 쓰세요.

## 설정: `AXLAB_OIDC_PROVIDERS`

JSON 배열을 한 줄로 환경 변수에 넣습니다.

```
AXLAB_OIDC_PROVIDERS='[{"id":"keycloak","name":"사내 계정","type":"oidc","discoveryUrl":"https://sso.example.com/realms/edu/.well-known/openid-configuration","clientId":"axlab","clientSecret":"..."}]'
```

| 칸 | 필수 | 설명 |
|---|---|---|
| `id` | O | 영문 소문자·숫자·`-`·`_` 1~32자. 콜백 URL 에 들어갑니다. 겹치면 안 됩니다 |
| `name` | O | 버튼에 보일 이름(버튼 문구는 `<이름>로 로그인` 입니다) |
| `type` | O | `oidc` 또는 `oauth2` |
| `discoveryUrl` | 조건 | OIDC discovery 주소. 있으면 아래 세 URL 은 생략 |
| `authorizationUrl` `tokenUrl` | 조건 | discovery 가 없을 때 둘 다 필요 |
| `userInfoUrl` | 조건 | `oauth2` 이고 discovery 가 없을 때 필요 |
| `clientId` `clientSecret` | O | 공급자에서 발급받은 값 |
| `scopes` | | 생략하면 `oidc` 는 `openid profile email`, `oauth2` 는 공급자 기본값 |

- `id` 가 `google`·`kakao`·`naver` 이고 URL 칸(discovery·authorization·token·userInfo)을 **하나도 안 쓰면** Better Auth 에 내장된 해당 공급자를 씁니다.
  URL 을 직접 쓰면 일반 공급자로 취급합니다. 내장 공급자에서 `scopes` 를 쓰면 그 값을 요청 scope 로 씁니다.
- **설정이 틀리면 서버가 시작 직후(첫 요청)에 멈추고** 어느 항목이 왜 틀렸는지 알려 줍니다. 예: `AXLAB_OIDC_PROVIDERS[1] (id "legacy"): clientSecret 이 필요합니다`. 로그에 비밀 값은 남기지 않습니다.
- 바꾼 뒤에는 서버를 다시 시작하세요.
- 인터넷이 없어 `discoveryUrl` 에 닿지 않아도 서버는 1.5초만 기다리고 시작합니다 — 계정 로그인·PIN 은 영향이 없고, 그 공급자 버튼을 눌렀을 때만 다시 시도합니다(최대 10초).

## 공급자에 등록할 콜백(리다이렉트) URL

모든 공급자(내장·일반)가 같은 형식입니다.

```
<AXLAB_PUBLIC_URL>/api/auth/callback/<id>
```

예: `https://lms.example.com/api/auth/callback/kakao`, `https://lms.example.com/api/auth/callback/keycloak`.
(Better Auth 1.7.14 에서 확인 — 일반 OAuth 플러그인도 별도 경로 없이 이 `callback/:id` 를 씁니다.)

| 공급자 | `id` | 메모 |
|---|---|---|
| Google | `google` | Google Cloud Console → OAuth 클라이언트(웹) → 승인된 리다이렉트 URI |
| Kakao | `kakao` | Kakao Developers → 카카오 로그인 → Redirect URI. **이메일(account_email) 동의 항목**을 켜야 합니다 |
| Naver | `naver` | 네이버 개발자센터 → Callback URL. 이메일 제공 동의 필요 |
| Keycloak·Authentik·Okta 등 | 자유 | `type: "oidc"` + `discoveryUrl` |

## 문제 해결

- `같은 이메일의 계정이 이미 있어요` — 위의 "이메일이 같아도 합치지 않습니다". 기존 계정으로 로그인하거나, 다른 이메일의 외부 계정을 쓰세요.
- `로그인 공급자가 이메일을 알려 주지 않았어요` — 공급자 앱에서 이메일 제공 항목을 켜세요.
- 버튼이 안 보임 — `AXLAB_OIDC_PROVIDERS` 가 비어 있거나 `계정 로그인` 탭이 아닌지 확인하세요.
