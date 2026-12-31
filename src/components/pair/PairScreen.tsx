'use client';

// 자리 페어링(/pair?code=…): 수강생 PC 의 client 가 브라우저로 연다. 로그인한 사람을 이 자리에 소속 과정으로 앉힌다.
// 링크만 열어서 앉혀지지 않게(남이 보낸 링크로 남의 PC 에 앉는 것) 버튼을 눌러야 페어링한다. 로그인 카드와 같은 틀(.s-login).
// 다른 자리 정보는 보여 주지 않는다 — 이 코드의 자리 이름·호스트 이름만.
import { useState } from 'react';
import { api } from '@/lib/api';
import { authClient } from '@/lib/auth-client';
import { PLATFORM_NAME } from '@/lib/brand';
import { SEAT_REMOTE_ACCESS_NOTICE } from '@/lib/seats';

export type PairCourse = { id: string; title: string };
export type PairDevice = { name: string; hostname: string; os: string; seatedElsewhere: boolean };

// 자리 이름·PC 이름은 그 프로그램이 스스로 알린 값이라 남이 같은 이름으로 꾸밀 수 있다 — 내가 연 PC 인지 확인하게 한다(2026-11-08 보안 점검).
export const PAIR_TRUST_NOTE = '이 이름은 그 PC가 스스로 알린 값이에요. 내가 직접 연 자리 프로그램이 맞을 때만 연결하세요. 연결하면 이 과정의 환경 변수와 내 API 키가 이 PC로 전달돼요.';
const NO_COURSE_HINT = '아직 들어간 과정이 없어요. 강사가 알려 준 PIN으로 먼저 입장하거나, 강사에게 명단 추가를 부탁해 주세요.';

export default function PairScreen(p: {
  code: string;
  device: PairDevice | null;
  problem: 'invalid' | 'limited' | null;
  courses: PairCourse[];
  viewerName: string;
  loginHref: string;
}) {
  const [courseId, setCourseId] = useState(p.courses.length === 1 ? p.courses[0].id : '');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState('');

  const onPair = async () => {
    if (!courseId || busy) return;
    setBusy(true);
    setError('');
    const r = await api<{ labId: string; courseId: string }>('POST', '/api/devices/pair', { code: p.code, courseId });
    setBusy(false);
    if (r.ok && r.data) return setDone(r.data.courseId);
    setError(
      r.status === 404 ? '코드가 틀렸거나 시간이 지났어요. 자리 프로그램에서 새 코드를 받아 주세요'
        : r.status === 403 ? '이 과정에 들어가 있지 않아요'
        : r.status === 429 ? '시도가 너무 많아요. 잠시 후 다시 시도해 주세요'
        : '연결하지 못했어요. 잠시 후 다시 시도해 주세요',
    );
  };
  // 다른 사람으로: 지금 세션을 끝내고(이 사람의 착석도 끝난다) 로그인 화면으로 — 로그인 뒤 이 화면으로 돌아온다
  const onSwitch = async () => {
    if (busy) return;
    setBusy(true);
    await authClient.signOut().catch(() => {});
    window.location.assign(p.loginHref);
  };

  let body;
  if (done) {
    body = (
      <>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6 }}>이 PC에 앉았어요. 실습 화면이 곧 준비돼요.</p>
        <a className="btn" href={'/courses/' + encodeURIComponent(done) + '/learn'}>학습 화면으로</a>
      </>
    );
  } else if (p.problem || !p.device) {
    body = (
      <p role="alert" style={{ margin: 0, fontSize: 15, lineHeight: 1.6 }}>
        {p.problem === 'limited' ? '시도가 너무 많아요. 잠시 후 다시 시도해 주세요.' : '코드가 틀렸거나 시간이 지났어요. 자리 프로그램에서 새 코드를 받아 주세요.'}
      </p>
    );
  } else {
    body = (
      <>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="field-label">자리</span>
          <strong style={{ fontSize: 17 }}>{p.device.name}</strong>
          {(p.device.hostname || p.device.os) && (
            <span className="muted mono" style={{ fontSize: 13 }}>{[p.device.hostname, p.device.os].filter(Boolean).join(' · ')}</span>
          )}
          <span className="muted" style={{ fontSize: 13, lineHeight: 1.5 }}>{PAIR_TRUST_NOTE}</span>
        </div>
        {p.courses.length === 0 ? (
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>{NO_COURSE_HINT}</p>
        ) : p.courses.length === 1 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="field-label">과정</span>
            <span style={{ fontSize: 15 }}>{p.courses[0].title}</span>
          </div>
        ) : (
          <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <legend className="field-label" style={{ marginBottom: 6 }}>과정 고르기</legend>
            {p.courses.map((c) => (
              <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15 }}>
                <input type="radio" name="pair-course" value={c.id} checked={courseId === c.id} onChange={() => setCourseId(c.id)} />
                {c.title}
              </label>
            ))}
          </fieldset>
        )}
        {p.device.seatedElsewhere && p.courses.length > 0 && (
          <p role="note" style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: '#8A5A00' }}>지금 다른 자리에 앉아 있어요. 여기로 자리를 옮겨요.</p>
        )}
        {p.courses.length > 0 && (
          <>
            {/* 강사·보조강사가 이 자리의 실습 환경을 열 수 있다는 고지(seat-access.ts canOpenLab 'staff') — 앉기 버튼 바로 위 */}
            <p role="note" className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>{SEAT_REMOTE_ACCESS_NOTICE}</p>
            <button type="button" className="btn" disabled={!courseId || busy} onClick={onPair}>이 자리에 앉기</button>
          </>
        )}
        {!!error && <span role="alert" style={{ fontSize: 13, color: '#A12D17' }}>{error}</span>}
      </>
    );
  }

  return (
    <div className="s-login">
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 24, padding: '40px 16px', background: '#F6F7F9' }}>
        <main style={{ width: '100%', maxWidth: 408, background: '#FFFFFF', border: '1px solid #E6E8EC', borderRadius: 16, padding: '36px 32px 32px', display: 'flex', flexDirection: 'column', gap: 24 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, letterSpacing: '-.02em' }}>{PLATFORM_NAME} 자리 연결</h1>
            <p className="muted" style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>{p.viewerName} 님으로 로그인돼 있어요.</p>
          </div>
          {body}
          {!done && (
            <button type="button" style={{ alignSelf: 'flex-start', background: 'none', border: 0, padding: 0, color: '#4B5563', textDecoration: 'underline', cursor: 'pointer' }} onClick={onSwitch} disabled={busy}>
              다른 사람으로 로그인
            </button>
          )}
        </main>
      </div>
    </div>
  );
}
