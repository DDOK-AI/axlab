'use client';

import { createAuthClient } from 'better-auth/react';
import { anonymousClient, usernameClient } from 'better-auth/client/plugins';

// 브라우저용 Better Auth 클라이언트. 같은 출처의 /api/auth 로 보낸다(baseURL 생략 = 현재 주소).
// admin 은 서버 전용이라 클라이언트 플러그인을 넣지 않는다.
export const authClient = createAuthClient({
  plugins: [usernameClient(), anonymousClient()],
});
