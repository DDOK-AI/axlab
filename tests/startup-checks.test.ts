import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { deployErrors, deployWarnings, plaintextNotice, secureDataDir } from '@/server/startup-checks';

afterEach(() => {
  delete process.env.AXLAB_PUBLIC_URL;
  delete process.env.AXLAB_TRUST_PROXY;
  delete process.env.AXLAB_TRUST_PROXY_HEADER;
  delete process.env.AXLAB_LAB_DOMAIN;
  delete process.env.AXLAB_LAB_PORT_RANGE;
  delete process.env.PORT;
});

test('교육장 LAN(설정 없음)·프록시 뒤 제대로 된 설정이면 경고 없음', () => {
  expect(deployWarnings()).toEqual([]);
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  process.env.AXLAB_TRUST_PROXY = 'true';
  process.env.AXLAB_TRUST_PROXY_HEADER = 'x-forwarded-for';
  process.env.AXLAB_LAB_DOMAIN = 'lab.example.com';
  expect(deployWarnings()).toEqual([]);
  process.env.AXLAB_PUBLIC_URL = 'http://10.0.0.5:3000';
  delete process.env.AXLAB_TRUST_PROXY;
  delete process.env.AXLAB_LAB_DOMAIN;
  expect(deployWarnings()).toEqual([]);
});

test('공개 주소가 https 인데 AXLAB_TRUST_PROXY 가 없으면 경고', () => {
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  process.env.AXLAB_LAB_DOMAIN = 'lab.example.com';
  const w = deployWarnings();
  expect(w).toHaveLength(1);
  expect(w[0]).toContain('AXLAB_TRUST_PROXY');
});

test('AXLAB_TRUST_PROXY=true 인데 공개 주소가 없거나 틀리면 경고', () => {
  process.env.AXLAB_TRUST_PROXY = 'true';
  expect(deployWarnings().join('\n')).toContain('AXLAB_PUBLIC_URL 이 비어');
  process.env.AXLAB_PUBLIC_URL = 'not a url';
  expect(deployWarnings().join('\n')).toContain('올바른 주소가 아니에요');
});

test('AXLAB_SETUP_CODE 가 영문·숫자 없이 비면(예: ----) 경고', () => {
  process.env.AXLAB_SETUP_CODE = ' --- ';
  try {
    expect(deployWarnings().some((w) => w.includes('AXLAB_SETUP_CODE'))).toBe(true);
    process.env.AXLAB_SETUP_CODE = 'ab-12';
    expect(deployWarnings()).toEqual([]);
  } finally {
    delete process.env.AXLAB_SETUP_CODE;
  }
});

test('실습 출처: 공개 https 인데 AXLAB_LAB_DOMAIN 이 없으면 경고, 도메인만 있고 공개 주소가 없으면 경고', () => {
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  process.env.AXLAB_TRUST_PROXY = 'true';
  expect(deployWarnings().join('\n')).toContain('AXLAB_LAB_DOMAIN 이 비어');
  delete process.env.AXLAB_PUBLIC_URL;
  delete process.env.AXLAB_TRUST_PROXY;
  process.env.AXLAB_LAB_DOMAIN = 'lab.example.com';
  expect(deployWarnings().join('\n')).toContain('frame-ancestors');
});

test('실습 포트 범위·실습 도메인이 틀리면 시작 오류', () => {
  expect(deployErrors()).toEqual([]);
  for (const bad of ['abc', '3999-3100', '0-10', '60000-70000']) {
    process.env.AXLAB_LAB_PORT_RANGE = bad;
    expect(deployErrors(), bad).toHaveLength(1);
  }
  process.env.PORT = '3500';
  process.env.AXLAB_LAB_PORT_RANGE = '3100-3999';
  expect(deployErrors()[0]).toContain('서버 포트(3500)');
  process.env.AXLAB_LAB_PORT_RANGE = '4100-4199';
  expect(deployErrors()).toEqual([]);
  // 기본 범위(PORT+100~PORT+999)가 65535 를 넘으면 오류
  delete process.env.AXLAB_LAB_PORT_RANGE;
  process.env.PORT = '65000';
  expect(deployErrors()).toHaveLength(1);
  delete process.env.PORT;
  process.env.AXLAB_LAB_DOMAIN = 'not a domain';
  expect(deployErrors()).toHaveLength(1);
  // LMS 가 실습 도메인 아래에 있으면(LMS Host 가 실습 Host 로 가려진다) 오류
  process.env.AXLAB_LAB_DOMAIN = 'example.com';
  process.env.AXLAB_PUBLIC_URL = 'https://lmsserver.example.com';
  expect(deployErrors()[0]).toContain('아래에 있어요');
  process.env.AXLAB_LAB_DOMAIN = 'lab.example.com';
  expect(deployErrors()).toEqual([]);
});

test('https 공개 주소가 없으면(평문 LAN) 배너에 한 줄 — 같은 Wi-Fi 의 누구나 엿볼 수 있다', () => {
  expect(plaintextNotice()).toMatch(/같은 Wi-Fi.*세션.*실습 쿠키.*토큰.*\/join/);
  expect(plaintextNotice()).toContain('AXLAB_PUBLIC_URL');
  process.env.AXLAB_PUBLIC_URL = 'http://10.0.0.5:3000';
  expect(plaintextNotice()).not.toBeNull();
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  expect(plaintextNotice()).toBeNull();
});

test('AXLAB_SECRET 이 32자보다 짧으면 경고(비었거나 32자 이상이면 없음)', () => {
  try {
    process.env.AXLAB_SECRET = 'short-secret';
    const w = deployWarnings();
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('AXLAB_SECRET');
    expect(w[0]).toContain('32');
    expect(w[0]).not.toContain('short-secret'); // 값은 출력하지 않는다
    process.env.AXLAB_SECRET = 'x'.repeat(32);
    expect(deployWarnings()).toEqual([]);
    process.env.AXLAB_SECRET = '   ';
    expect(deployWarnings()).toEqual([]);
  } finally {
    delete process.env.AXLAB_SECRET;
  }
});

describe.skipIf(process.platform === 'win32')('데이터 폴더 권한(secureDataDir)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'axlab-perm-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const mode = (p: string) => statSync(p).mode & 0o777;

  test('그룹·다른 사용자가 접근할 수 있으면 본인 폴더는 0700 으로 고친다', () => {
    chmodSync(dir, 0o755);
    const r = secureDataDir(dir);
    expect(r.warning).toBeUndefined();
    expect(r.fixed).toContain(dir);
    expect(mode(dir)).toBe(0o700);
  });

  test('이미 0700 이면 아무것도 하지 않는다', () => {
    chmodSync(dir, 0o700);
    expect(secureDataDir(dir)).toEqual({});
    expect(mode(dir)).toBe(0o700);
  });

  test('없으면 0700 으로 만든다', () => {
    const sub = join(dir, 'data');
    expect(secureDataDir(sub)).toEqual({});
    expect(mode(sub)).toBe(0o700);
  });

  test('남의 폴더라 고칠 수 없으면 경고만', () => {
    chmodSync(dir, 0o750);
    const r = secureDataDir(dir, { uid: (process.getuid?.() ?? 0) + 1 });
    expect(r.fixed).toBeUndefined();
    expect(r.warning).toContain('chmod 700');
    expect(mode(dir)).toBe(0o750);
  });

  test('Windows 는 건너뛴다', () => {
    chmodSync(dir, 0o777);
    expect(secureDataDir(dir, { platform: 'win32' })).toEqual({});
    expect(mode(dir)).toBe(0o777);
  });
});

test('포트를 열지 못한 오류는 한 줄 안내(사용 중·권한·없는 주소), 그 밖은 null(QA 2026-11-02)', async () => {
  const { listenErrorMessage } = await import('@/server/startup-checks');
  expect(listenErrorMessage(Object.assign(new Error('x'), { code: 'EADDRINUSE' }), 3000)).toMatch(/포트 3000 를 다른 프로그램이 쓰고 있어요.*--port 4000/);
  expect(listenErrorMessage(Object.assign(new Error('x'), { code: 'EACCES' }), 80)).toMatch(/포트 80 를 열 권한이 없어요/);
  expect(listenErrorMessage(Object.assign(new Error('x'), { code: 'EADDRNOTAVAIL' }), 3000)).toMatch(/HOST/);
  expect(listenErrorMessage(new Error('other'), 3000)).toBeNull();
  expect(listenErrorMessage(null, 3000)).toBeNull();
});

test('프록시 신뢰인데 신뢰할 헤더를 안 정했거나 잘못 정하면 경고, 제대로 정하면 경고 없음', () => {
  process.env.AXLAB_PUBLIC_URL = 'https://lms.example.com';
  process.env.AXLAB_LAB_DOMAIN = 'lab.example.com';
  process.env.AXLAB_TRUST_PROXY = 'true';
  expect(deployWarnings().join('\n')).toContain('AXLAB_TRUST_PROXY_HEADER 가 비어');
  process.env.AXLAB_TRUST_PROXY_HEADER = 'x-real-ip';
  expect(deployWarnings().join('\n')).toContain('cf-connecting-ip 또는 x-forwarded-for 만');
  for (const ok of ['cf-connecting-ip', 'X-Forwarded-For']) {
    process.env.AXLAB_TRUST_PROXY_HEADER = ok;
    expect(deployWarnings()).toEqual([]);
  }
});
