'use client';

// 원본: Main.dc.html 자료실 (1012–1104행) + renderVals 자료실 계산(3839–3874) / 반환값(4465–4481)
import { useMemo, type ChangeEvent } from 'react';
import { FILES } from '@/lib/course/data';
import type { FileItem, SortState } from '@/lib/course/types';
import { useCourse } from '@/lib/course/CourseStoreContext';

const SORT_OPTIONS = [
  { v: 'date-desc', t: '수정일 · 최신순' }, { v: 'date-asc', t: '수정일 · 오래된순' },
  { v: 'name-asc', t: '이름 · 오름차순' }, { v: 'name-desc', t: '이름 · 내림차순' },
  { v: 'size-desc', t: '크기 · 큰 순' }, { v: 'size-asc', t: '크기 · 작은 순' }
];
const dateNum = (d: string) => Number(String(d).replace(/\D/g, '')) || 0;
const SIZE_UNIT: Record<string, number> = { B: 1, KB: 1024, MB: 1048576, GB: 1073741824 };
const sizeNum = (z: string) => { const m = String(z).match(/([\d.]+)\s*(B|KB|MB|GB)/); return m ? Number(m[1]) * SIZE_UNIT[m[2]] : 0; };

const TrashIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"></path></svg>;
const DownloadIcon = () => <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M4 20h16"></path></svg>;

export default function FilesView() {
  // 올리기·지우기는 서버가 정한 권한(강사·자료 권한 보조강사) — 원본은 isStaff
  const canManage = useCourse((s) => s.filesManage);
  const q = useCourse((s) => s.q);
  const uploads = useCourse((s) => s.uploads);
  const sort = useCourse((s) => s.sort);
  const fileView = useCourse((s) => s.fileView);
  const patch = useCourse((s) => s.patch);
  const sortBy = useCourse((s) => s.sortBy);
  const removeFile = useCourse((s) => s.removeFile);
  const openFile = useCourse((s) => s.openFile);
  const downloadFile = useCourse((s) => s.downloadFile);

  const query = q.trim().toLowerCase();
  const allFiles: FileItem[] = useMemo(() => (uploads as FileItem[]).concat(FILES), [uploads]);
  const files = useMemo(() => {
    const sk = sort.key;
    const sdir = sort.dir === 'asc' ? 1 : -1;
    const cmp = (a: FileItem, b: FileItem) => {
      let r = 0;
      if (sk === 'name') r = a.name.localeCompare(b.name, 'ko');
      else if (sk === 'date') r = dateNum(a.date) - dateNum(b.date);
      else r = sizeNum(a.size) - sizeNum(b.size);
      if (r === 0) r = a.name.localeCompare(b.name, 'ko');
      return r * sdir;
    };
    return allFiles
      .filter((f) => !query || f.name.toLowerCase().indexOf(query) >= 0)
      .slice().sort(cmp);
  }, [allFiles, query, sort]);

  const rows = files.map((f) => Object.assign({}, f, {
    ficonCls: 'ficon ficon-' + f.kind, ficonSmCls: 'ficon sm ficon-' + f.kind,
    canDelete: canManage, delLabel: f.name + ' 삭제',
    remove: () => removeFile(f),
    openLabel: f.name + ' 열기', dlLabel: f.name + ' 내려받기',
    open: () => openFile(f),
    download: () => downloadFile(f)
  }));

  const thOf = (key: SortState['key'], firstDir: SortState['dir']) => {
    const on = sort.key === key;
    return {
      cls: on ? 'th-btn is-on' : 'th-btn',
      arrow: on ? (sort.dir === 'asc' ? '↑' : '↓') : '',
      aria: (on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none') as 'ascending' | 'descending' | 'none',
      go: () => sortBy(key, firstDir)
    };
  };
  const th = { name: thOf('name', 'asc'), date: thOf('date', 'desc'), size: thOf('size', 'desc') };

  const noFiles = rows.length === 0;
  const fileCount = query ? '검색 결과 ' + rows.length + '개' : '파일 ' + allFiles.length + '개';
  const emptyText = query ? '‘' + q + '’와 일치하는 파일이 없어요.' : '아직 올라온 파일이 없어요.';
  const isCardView = fileView === 'card';
  const isListView = fileView === 'list';
  const sortVal = sort.key + '-' + sort.dir;
  const viewList = { on: fileView === 'list', cls: fileView === 'list' ? 'seg-btn is-active' : 'seg-btn', set: () => patch({ fileView: 'list' }) };
  const viewCard = { on: fileView === 'card', cls: fileView === 'card' ? 'seg-btn is-active' : 'seg-btn', set: () => patch({ fileView: 'card' }) };
  const canUpload = canManage;

  const onSearch = (e: ChangeEvent<HTMLInputElement>) => patch({ q: e.target.value });
  const onSort = (e: ChangeEvent<HTMLSelectElement>) => {
    const p = e.target.value.split('-');
    patch({ sort: { key: p[0] as SortState['key'], dir: p[1] as SortState['dir'] } });
  };
  // 스토어로 올릴 후보: openUpload
  const openUpload = () => patch({ uploadOpen: true, pending: [] });

  return (
    <div style={{ padding: '24px 20px 56px', display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 1160, width: '100%', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>자료</h2>
          <span className="muted" style={{ fontSize: 13 }}>{fileCount}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 360px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <label htmlFor="file-search" className="sr">파일 검색</label>
          <input id="file-search" className="field" type="search" placeholder="파일 검색" value={q} onChange={onSearch} style={{ flex: '1 1 180px', maxWidth: 260, minHeight: 40 }} />
          <label htmlFor="file-sort" className="sr">정렬</label>
          <select id="file-sort" className="sort-sel" value={sortVal} onChange={onSort}>
            {SORT_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
          </select>
          <div className="seg" role="group" aria-label="보기 방식">
            <button type="button" className={viewList.cls} onClick={viewList.set} aria-pressed={viewList.on} aria-label="목록 보기" title="목록 보기">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"></path></svg>
            </button>
            <button type="button" className={viewCard.cls} onClick={viewCard.set} aria-pressed={viewCard.on} aria-label="카드 보기" title="카드 보기">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="1.5"></rect><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"></rect><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"></rect><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"></rect></svg>
            </button>
          </div>
          {canUpload && (
            <button type="button" className="btn btn-primary" onClick={openUpload}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"></path></svg>
              업로드
            </button>
          )}
        </div>
      </div>

      {/* 카드 보기 */}
      {isCardView && (
        <>
          <div className="fgrid">
            {rows.map((f, i) => (
              <article className="fcard-big" key={(f.id || i) + ":" + f.name}>
                <button type="button" className="fthumb" onClick={f.open} aria-label={f.openLabel}>
                  <span className={f.ficonCls} aria-hidden="true">{f.kind}</span>
                </button>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}>
                  <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <button type="button" className="link-btn fname" onClick={f.open} title={f.name}>{f.name}</button>
                    <span className="muted" style={{ fontSize: 12 }}>{f.kind} · {f.size}</span>
                    <span className="muted mono" style={{ fontSize: 12 }}>{f.date}</span>
                  </div>
                  {f.canDelete && (
                    <button type="button" className="icon-btn" style={{ width: 36, height: 36, margin: '-4px 0 0 0' }} aria-label={f.delLabel} title="삭제" onClick={f.remove}>
                      <TrashIcon />
                    </button>
                  )}
                  <button type="button" className="icon-btn" style={{ width: 36, height: 36, margin: '-4px -4px 0 0' }} aria-label={f.dlLabel} title="내려받기" onClick={f.download}>
                    <DownloadIcon />
                  </button>
                </div>
              </article>
            ))}
          </div>
          {noFiles && (
            <div className="empty"><span className="muted" style={{ fontSize: 14 }}>{emptyText}</span></div>
          )}
        </>
      )}

      {/* 목록 보기 */}
      {isListView && (
        <div className="card" style={{ overflowX: 'auto' }}>
          <table className="ftable">
            <thead><tr><th scope="col" aria-sort={th.name.aria}><button type="button" className={th.name.cls} onClick={th.name.go}>이름 <span aria-hidden="true">{th.name.arrow}</span></button></th><th scope="col" aria-sort={th.date.aria}><button type="button" className={th.date.cls} onClick={th.date.go}>수정일 <span aria-hidden="true">{th.date.arrow}</span></button></th><th scope="col" aria-sort={th.size.aria}><button type="button" className={th.size.cls} onClick={th.size.go}>크기 <span aria-hidden="true">{th.size.arrow}</span></button></th><th scope="col"><span className="sr">작업</span></th></tr></thead>
            <tbody>
              {rows.map((f, i) => (
                <tr key={(f.id || i) + ":" + f.name}>
                  <td><span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}><span className={f.ficonSmCls} aria-hidden="true">{f.kind}</span><button type="button" className="link-btn" onClick={f.open} style={{ minHeight: 40 }}>{f.name}</button></span></td>
                  <td className="muted mono" style={{ fontSize: 13 }}>{f.date}</td>
                  <td className="mono muted" style={{ fontSize: 13 }}>{f.size}</td>
                  <td style={{ textAlign: 'right', padding: '4px 8px', whiteSpace: 'nowrap' }}>
                    {/* 원본은 두 버튼 사이 공백 문자가 간격을 만든다(inline-grid) — 열 너비가 같아지도록 유지 */}
                    {f.canDelete && (
                      <>
                        <button type="button" className="icon-btn" aria-label={f.delLabel} title="삭제" onClick={f.remove}>
                          <TrashIcon />
                        </button>{' '}
                      </>
                    )}
                    <button type="button" className="icon-btn" aria-label={f.dlLabel} title="내려받기" onClick={f.download}>
                      <DownloadIcon />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {noFiles && (
            <p style={{ margin: 0, padding: 32, textAlign: 'center', fontSize: 14 }} className="muted">{emptyText}</p>
          )}
        </div>
      )}
    </div>
  );
}
