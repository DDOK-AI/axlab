import { expect, test, type Page } from '@playwright/test';

// v1 스모크: 첫 설정(배너 링크 /setup#code=… 로 코드 칸이 채워짐) → 과정 만들기 → PDF 교안 올리기 → 강사 펜 판서 →
// 수강생(다른 브라우저 컨텍스트)이 PIN 으로 입장해 판서를 본다(저장된 획 + 실시간 획) → 강사 퀴즈 만들기·공개 →
// 수강생 응시·제출 → 강사가 응시 현황에서 제출을 본다.
// 빈 데이터 폴더의 서버 하나를 처음부터 끝까지 이어 쓰므로 테스트 하나로 둔다(e2e/serve.mjs).

const ADMIN = { name: '스모크강사', email: 'smoke@example.com', password: 'smoke-pass-1234' };
const COURSE = '스모크 과정';
const PIN = String(100000 + Math.floor(Math.random() * 900000));
const ENTRY_PW = '2468';
const QUIZ = '스모크 퀴즈';

// 한 쪽짜리 PDF(본문 글자 하나) — 외부 파일 없이 만든다. xref 오프셋은 실제 바이트 위치.
function tinyPdf(): Buffer {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 640 360] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, // 4: 내용 스트림
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const content = 'BT /F1 36 Tf 60 180 Td (AXLAB smoke deck) Tj ET';
  objs[3] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// 브라우저 안에서 같은 출처 fetch(실제 Origin·로그인 쿠키) — 화면 흐름이 긴 설정(PIN·퀴즈 내용)만 이걸로
async function apiIn<T = unknown>(page: Page, method: string, url: string, body?: unknown): Promise<{ status: number; data: T }> {
  return page.evaluate(
    async ({ method, url, body }) => {
      const r = await fetch(url, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, data: await r.json().catch(() => null) };
    },
    { method, url, body },
  );
}

// 판서 층 캔버스들의 칠해진 픽셀 수(알파 > 0)
async function inkPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    let n = 0;
    for (const c of Array.from(document.querySelectorAll<HTMLCanvasElement>('.ink-layer canvas'))) {
      if (!c.width || !c.height) continue;
      const d = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
      if (!d) continue;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    }
    return n;
  });
}

// 판서 층 위에 펜으로 한 획(fx·fy: 쪽 안 비율)
async function drawStroke(page: Page, from: [number, number], to: [number, number]) {
  const box = await page.locator('.ink-layer').first().boundingBox();
  if (!box) throw new Error('판서 층이 보이지 않아요');
  const at = (f: [number, number]) => [box.x + box.width * f[0], box.y + box.height * f[1]] as const;
  const [x0, y0] = at(from);
  const [x1, y1] = at(to);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 12, y0 + ((y1 - y0) * i) / 12);
  await page.mouse.up();
}

// 퀴즈 응시 기간: 어제 ~ 모레(KST 문자열 형식 YYYY-MM-DDTHH:mm — 넉넉해서 시간대와 무관)
const dt = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 16);
const day = (offsetDays: number) => dt(offsetDays).slice(0, 10);

test('v1 스모크: 첫 설정 → 교안·판서 → PIN 입장 → 퀴즈 제출', async ({ browser }) => {
  const staffCtx = await browser.newContext();
  const learnerCtx = await browser.newContext();
  const staff = await staffCtx.newPage();
  const learner = await learnerCtx.newPage();

  // ── 첫 설정: 코드는 어디서 열든 필요하다. 시작 배너의 링크(/setup#code=…)로 열면 칸이 채워지고 주소 조각은 지워진다 ──
  await staff.goto('/setup#code=E2E-SMOKE-CODE');
  await expect(staff.locator('#st-name')).toBeVisible();
  await expect(staff.locator('#st-code')).toHaveValue('E2E-SMOKE-CODE');
  await expect(staff).toHaveURL(/\/setup$/);
  await staff.fill('#st-name', ADMIN.name);
  await staff.fill('#st-email', ADMIN.email);
  await staff.fill('#st-pw', ADMIN.password);
  await staff.fill('#st-pw2', ADMIN.password);
  await staff.getByRole('button', { name: '강사 계정 만들기' }).click();
  await staff.waitForURL('**/courses');

  // ── 과정 만들기(화면) ──
  await staff.getByRole('button', { name: '과정 만들기' }).click();
  await staff.fill('#nc-name', COURSE);
  await staff.fill('#nc-start', day(-1));
  await staff.fill('#nc-end', day(30));
  await staff.getByRole('button', { name: '만들기', exact: true }).click();
  await expect(staff.getByText(COURSE).first()).toBeVisible();
  const list = await apiIn<{ courses: { id: string; title: string }[] }>(staff, 'GET', '/api/courses');
  const courseId = list.data.courses.find((c) => c.title === COURSE)?.id;
  expect(courseId, '만든 과정이 목록에 있어야 해요').toBeTruthy();
  const coursePath = `/courses/${encodeURIComponent(courseId!)}`;

  // PIN 입장 설정(6자리 PIN + 4자리 입장 비밀번호)
  const entry = await apiIn(staff, 'PATCH', `/api/courses/${courseId}`, { entry: { pin: PIN, password: ENTRY_PW, pinEnabled: true } });
  expect(entry.status).toBe(200);

  // ── PDF 교안 올리기(과정 설정 → 학습 도구 → 교안·실습) ──
  await staff.goto(`${coursePath}/settings`);
  await staff.getByRole('tab', { name: '학습 도구' }).click();
  await staff.locator('#cs-pdf').setInputFiles({ name: 'smoke-deck.pdf', mimeType: 'application/pdf', buffer: tinyPdf() });
  await expect(staff.getByText('smoke-deck.pdf').first()).toBeVisible();
  // 서버에 저장됨(교안 PDF 를 소속 전원이 읽을 수 있다)
  await expect.poll(async () => (await staff.request.get(`/api/courses/${courseId}/slides`)).status()).toBe(200);

  // ── 강사: 강의교안에서 펜으로 한 획 ──
  await staff.goto(`${coursePath}/learn`);
  await expect(staff.locator('.ink-layer').first()).toBeVisible();
  await staff.getByRole('toolbar', { name: '판서 도구' }).locator('[data-tool="pen"]').click();
  await expect(staff.locator('[data-tool="pen"]')).toHaveAttribute('aria-pressed', 'true');
  await drawStroke(staff, [0.2, 0.3], [0.6, 0.5]);
  // 저장됨: 서버의 공유 판서에 한 획
  await expect.poll(async () => {
    const r = await apiIn<{ shared?: unknown[] }>(staff, 'GET', `/api/courses/${courseId}/ink`);
    return Array.isArray(r.data?.shared) ? r.data.shared.length : -1;
  }).toBe(1);

  // ── 수강생: PIN 입장(익명 로그인 + 닉네임) → 강의교안에서 강사 판서가 보인다 ──
  await learner.goto('/login');
  await learner.locator('#lg-pin').fill(PIN);
  await learner.locator('#lg-pass4').fill(ENTRY_PW);
  const nick = (await learner.locator('.nick strong').textContent())?.trim() ?? '';
  expect(nick, '입장 창에 닉네임이 있어야 해요').not.toBe('');
  await learner.locator('#pin-go').click();
  await learner.waitForURL(`**${coursePath}/learn`);
  await expect(learner.locator('.ink-layer').first()).toBeVisible();
  await expect.poll(() => inkPixels(learner), { message: '수강생 화면에 저장된 강사 판서가 그려져야 해요' }).toBeGreaterThan(50);
  const before = await inkPixels(learner);

  // 실시간: 수강생이 보는 동안 강사가 한 획 더 → 다시 불러오지 않아도 늘어난다
  await drawStroke(staff, [0.2, 0.75], [0.8, 0.75]);
  await expect.poll(() => inkPixels(learner), { message: '실시간 판서가 수강생 화면에 와야 해요' }).toBeGreaterThan(before + 50);

  // ── 강사: 퀴즈 만들기·공개(객관식 한 문제) ──
  const made = await apiIn<{ quiz: { id: string; visible: boolean } }>(staff, 'POST', `/api/courses/${courseId}/quizzes`, {
    title: QUIZ,
    desc: '',
    start: dt(-1),
    end: dt(2),
    limit: 0,
    attempts: 1,
    reveal: 'instant',
    showAnswers: true,
    pass: 0,
    shuffleQ: false,
    shuffleO: false,
    visible: true,
    questions: [{ type: 'mc', prompt: '1 + 1 = ?', options: ['1', '2', '3'], answer: 1 }],
  });
  expect(made.status).toBe(201);
  expect(made.data.quiz.visible).toBe(true);

  // ── 수강생: 퀴즈 탭에서 응시 → 답 고르기 → 제출 ──
  await learner.goto(`${coursePath}/quiz`);
  await expect(learner.getByText(QUIZ).first()).toBeVisible();
  await learner.getByRole('button', { name: '응시하기' }).click();
  // 보기 단추 이름 = 보기 기호 + 내용(예: "B 2")
  await learner.locator('button.opt').filter({ hasText: /^B\s*2$/ }).click();
  await expect(learner.locator('button.opt.is-picked')).toHaveCount(1);
  // 모든 문제에 답했으니 확인 창 없이 바로 제출된다
  await learner.getByRole('button', { name: '제출하기' }).click();
  await expect.poll(async () => {
    const r = await apiIn<{ mine?: Record<string, { used: number; score: number | null }> }>(learner, 'GET', `/api/courses/${courseId}/quizzes`);
    return r.data?.mine?.[made.data.quiz.id] ?? null;
  }, { message: '수강생 제출이 서버에 남고 맞힌 문제 수(즉시 공개)가 1 이어야 해요' }).toMatchObject({ used: 1, score: 1 });

  // ── 강사: 퀴즈 관리 → 응시 현황에 그 수강생의 제출 ──
  await staff.goto(`${coursePath}/quiz`);
  const card = staff.locator('article').filter({ has: staff.getByRole('heading', { name: QUIZ }) });
  await expect(card).toContainText('응시 1 / 1명');
  await card.getByRole('button', { name: '관리', exact: true }).click();
  await staff.getByRole('button', { name: /응시 현황/ }).click();
  const row = staff.locator('table tbody tr').first();
  await expect(row).toContainText(nick);
  await expect(row).toContainText('제출');
  await expect(row).toContainText('1 / 1');

  await staffCtx.close();
  await learnerCtx.close();
});
