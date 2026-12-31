'use client';

// 과정 설정 · 수강생
import { useCourse } from '@/lib/course/CourseStoreContext';
import { PlusIcon, RegenIcon, TrashIcon } from './icons';

export default function StudentsSection() {
  const csStudents = useCourse((s) => s.csStudents);
  const stQuery = useCourse((s) => s.stQuery);
  const patch = useCourse((s) => s.patch);
  const openExcel = useCourse((s) => s.openExcel);
  const openStudent = useCourse((s) => s.openStudent);
  const resetStudentPw = useCourse((s) => s.resetStudentPw);
  const removeStudent = useCourse((s) => s.removeStudent);

  // renderVals stRows
  const stq = stQuery.trim().toLowerCase();
  const stRows = csStudents
    .map((st, idx) => ({ st: st, idx: idx }))
    .filter((o) => !stq || (o.st.name + ' ' + o.st.email).toLowerCase().indexOf(stq) >= 0);
  const stEmpty = stq ? '검색 결과가 없어요.' : '아직 등록한 수강생이 없어요.';

  return (
    <div className="sblk">
      <h3 className="ssec">수강생</h3>
      <section className="sc">
        <div className="shead">
          <input className="field" type="search" aria-label="수강생 검색" placeholder="검색" value={stQuery} onChange={(e) => patch({ stQuery: e.target.value })} style={{ maxWidth: 260, minHeight: 32, fontSize: 13 }} />
          <span style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-sm" onClick={openExcel}>CSV 등록</button>
            <button type="button" className="btn btn-sm btn-primary" onClick={openStudent}><PlusIcon /> 등록</button>
          </span>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="ftable">
            <thead><tr><th scope="col">이름</th><th scope="col">이메일</th><th scope="col">입장</th><th scope="col">초기 비밀번호</th><th scope="col">상태</th><th scope="col">최근 접속</th><th scope="col"><span className="sr">작업</span></th></tr></thead>
            <tbody>
              {stRows.map(({ st, idx }) => {
                const who = st.name || st.email;
                const isAcc = st.method === 'account';
                return (
                  <tr key={st.id || idx}>
                    <td style={{ fontWeight: 500 }}>{st.name || '—'}</td>
                    <td className="muted">{st.email || '—'}</td>
                    <td><span className={isAcc ? 'pill pill-blue' : 'pill'}>{isAcc ? '계정' : 'PIN · 닉네임'}</span></td>
                    <td className="mono" style={{ letterSpacing: '.04em' }}>{isAcc && st.status === '로그인 전' && st.pw ? st.pw : '—'}</td>
                    <td><span className={st.status === '활성' ? 'pill pill-ok' : 'pill'}>{st.status}</span></td>
                    <td className="muted">{st.last}</td>
                    <td style={{ textAlign: 'right', padding: '4px 8px', whiteSpace: 'nowrap' }}>
                      <button type="button" className="icon-btn tip" data-tip="비밀번호 초기화" style={{ width: 32, height: 32 }} onClick={() => resetStudentPw(st)} disabled={!isAcc || !st.id} aria-label={who + ' 비밀번호 초기화'}><RegenIcon /></button>
                      <button type="button" className="icon-btn tip" data-tip="삭제" style={{ width: 32, height: 32 }} onClick={() => removeStudent(st)} aria-label={who + ' 내보내기'}><TrashIcon /></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {stRows.length === 0 && <p className="shint" style={{ margin: 0, padding: 20, textAlign: 'center' }}>{stEmpty}</p>}
      </section>
    </div>
  );
}
