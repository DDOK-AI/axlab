// 자료실(올리기·열기·지우기·내려받기·정렬)과 과정 교안(올리기·지우기).
import { kstMonthDay } from '@/lib/time';
import { api } from '@/lib/api';
import { previewKindOf } from '@/lib/preview';
import { fmtSize } from '../data';
import type { CourseActions } from '../store';
import { QUOTA_EXCEEDED, QUOTA_TOAST, sendFile, tooLargeToast, toArr, type StoreCtx } from './ctx';

// 서버가 알려 준 지금 교안의 판서 양(src/server/ink.ts InkLoss)
interface InkLossInfo { sharedStrokes: number; personalStrokes: number; personalPeople: number }
const hasInk = (l: InkLossInfo | null | undefined): l is InkLossInfo => !!l && l.sharedStrokes + l.personalStrokes > 0;
const inkLossText = (l: InkLossInfo, what: '바꾸기' | '지우기') =>
  (what === '바꾸기' ? '새 교안을 올리면 지금 교안의 판서가 모두 지워져요' : '교안을 삭제하면 지금 교안의 판서가 모두 지워져요')
  + ' — 공유 판서 ' + l.sharedStrokes + '획, 교육생 개인 필기 ' + l.personalPeople + '명. 되돌릴 수 없어요.';

export type FilesActions = Pick<CourseActions, 'addPending' | 'doUpload' | 'openFile' | 'removeFile' | 'downloadFile' | 'previewFile' | 'sortBy' | 'addPdf' | 'removeSlide'>;

export function filesActions(ctx: StoreCtx): FilesActions {
  const { set, get, filesUrl, slidesUrl } = ctx;
  // 자료·교안 지우기 공통: 404 는 이미 없는 것으로 보고 성공, 그 밖의 실패는 문구 후 false
  const deleteReq = async (url: string, confirmInkLoss = false): Promise<boolean> => {
    const r = await api<{ ok?: boolean }>('DELETE', confirmInkLoss ? url + '?confirmInkLoss=true' : url);
    if (!r.ok && r.status !== 404) { get().showToast(r.status === 403 ? '자료를 관리할 권한이 없어요' : r.status === 409 ? '그 사이 판서가 생겼어요. 다시 눌러 확인해 주세요' : '삭제하지 못했어요. 잠시 후 다시 시도해 주세요'); return false; }
    return true;
  };
  // 지금 교안에 판서가 있으면 확인 창(askThen)을 거쳐 go(true), 없으면 곧바로 go(false).
  // 개수를 못 가져오면(네트워크 등) go(false) — 서버가 409 로 막아 주므로 조용히 지워지지는 않는다.
  const withInkConfirm = async (what: '바꾸기' | '지우기', go: (confirmInkLoss: boolean) => void): Promise<void> => {
    const r = await api<{ inkLoss?: InkLossInfo | null }>('GET', slidesUrl() + '/ink-loss');
    const l = r.ok ? r.data?.inkLoss : null;
    if (!hasInk(l)) { go(false); return; }
    get().askThen({ title: what === '바꾸기' ? '교안을 바꾸면 판서가 지워져요' : '교안을 삭제하면 판서가 지워져요', text: inkLossText(l, what), okLabel: what === '바꾸기' ? '바꾸고 판서 지우기' : '삭제하고 판서 지우기', danger: true, run: () => go(true) });
  };
  return {
    // ---- 자료실 ----
    addPending: (list) => {
      const arr = toArr(list);
      if (!arr.length) return;
      const items = arr.map((f) => ({ name: f.name, size: f.size || 0, file: f }));
      set({ pending: get().pending.concat(items), dragOver: false });
    },
    // 파일마다 하나씩 서버에 올린다(POST /api/courses/<id>/files). 모달은 원본처럼 바로 닫는다.
    doUpload: () => {
      const st = get();
      if (!st.pending.length) return;
      const list = st.pending.filter((p) => p.file);
      set({ pending: [], uploadOpen: false, q: '' });
      void (async () => {
        let done = 0;
        let fail = 0;
        let big = 0;
        let full = 0;
        for (const p of list) {
          const r = await sendFile(filesUrl(), p.file as File);
          if (r.ok && r.data && r.data.file) { done++; set({ uploads: [r.data.file].concat(get().uploads) }); }
          else if (r.status === 413 && r.data?.error === QUOTA_EXCEEDED) full++;
          else if (r.status === 413) big++;
          else fail++;
        }
        if (done) get().showToast(done + '개 파일을 올렸어요');
        if (full) get().showToast(QUOTA_TOAST);
        else if (big) get().showToast('파일당 최대 ' + get().maxUploadMb + ' MB까지 올릴 수 있어요');
        else if (fail) get().showToast(fail + '개 파일을 올리지 못했어요');
      })();
    },
    openFile: (f) => {
      // 원본은 예시 파일 이름으로 갈랐다 → 올린 교안 PDF는 강의교안, 노트북·CSV는 실습 환경에서 연다
      const sl = get().csSlide;
      if (sl && (f.id ? f.id === sl.id : f.name === sl.name)) { set({ tab: 'learn', mode: 'slides', page: 1 }); get().showToast('강의교안에서 열었어요'); return; }
      if (/\.(ipynb|csv)$/i.test(f.name)) { set({ tab: 'learn', mode: 'practice' }); get().showToast('실습 환경에서 ' + f.name + '을(를) 열었어요'); return; }
      if (f.id) { void get().previewFile({ id: f.id, name: f.name }); return; }
      get().showToast('이 파일은 내려받아서 열어 주세요');
    },
    previewFile: async (f) => {
      const kind = previewKindOf(f.name);
      if (!f.id || !kind) { get().downloadFile(f); return; }
      const base = filesUrl('/' + encodeURIComponent(f.id));
      // PDF: 내려받는 주소 그대로 받아 모달 안 pdf.js 가 그린다(서버는 PDF 를 inline 으로 주지 않는다)
      if (kind === 'pdf') { set({ filePreview: { id: f.id, name: f.name, kind, url: base } }); return; }
      const url = base + '?preview=1';
      if (kind === 'image') { set({ filePreview: { id: f.id, name: f.name, kind, url } }); return; }
      // 텍스트: 서버가 1MB 이하 UTF-8 만 inline 으로 준다 — 아니면 내려받기
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (res.ok && (res.headers.get('content-type') || '').startsWith('text/plain') && (res.headers.get('content-disposition') || '').startsWith('inline')) {
          set({ filePreview: { id: f.id, name: f.name, kind, url, text: await res.text() } });
          return;
        }
      } catch { /* 아래에서 내려받기 */ }
      get().downloadFile(f);
    },
    // renderVals files[].remove
    removeFile: (f) => {
      const del = async (confirmInkLoss: boolean) => {
        if (!f.id) return;
        if (!(await deleteReq(filesUrl('/' + encodeURIComponent(f.id)), confirmInkLoss))) return;
        const sl = get().csSlide;
        set({ uploads: get().uploads.filter((x) => x.id !== f.id), csSlide: sl && sl.id === f.id ? null : sl });
        get().showToast('‘' + f.name + '’ 파일을 삭제했어요');
      };
      get().askThen({
        title: '파일을 삭제할까요?', text: '‘' + f.name + '’ 파일이 자료에서 사라지고, 학습자도 더 이상 내려받을 수 없어요.',
        // 지금 교안 파일이면 판서가 사라지는 것도 한 번 더 확인
        run: async () => {
          const sl = get().csSlide;
          if (f.id && sl && sl.id === f.id) await withInkConfirm('지우기', (c) => void del(c));
          else await del(false);
        }
      });
    },
    // 내려받기 — 서버가 attachment 로 보낸다
    downloadFile: (f) => {
      if (!f.id) return;
      const a = document.createElement('a');
      a.href = filesUrl('/' + encodeURIComponent(f.id));
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      get().showToast(f.name + ' 내려받기를 시작했어요');
    },
    // renderVals thOf(key, firstDir).go — 같은 열이면 방향만 바꾼다
    sortBy: (key, firstDir) => {
      const cur = get().sort;
      const on = cur.key === key;
      set({ sort: { key: key, dir: on ? (cur.dir === 'asc' ? 'desc' : 'asc') : firstDir } });
    },

    // ---- 과정 설정 ----
    // 교안 올리기: PDF, 또는 HTML 교안(.html·.htm 하나 / index.html 이 든 .zip) — src/server/deck.ts
    addPdf: (list) => {
      const arr = toArr(list);
      if (!arr.length) return;
      const f = arr[0];
      if (!/\.(pdf|html?|zip)$/i.test(f.name)) { get().showToast('PDF, HTML, ZIP 파일만 올릴 수 있어요'); return; }
      const prev = get().csSlide;
      const kind = /\.pdf$/i.test(f.name) ? 'pdf' : 'html';
      const upload = (confirmInkLoss: boolean) => {
        set({ csSlide: { name: f.name, pages: 0, size: fmtSize(f.size || 0), date: kstMonthDay(Date.now()), processing: true, kind } });
        void (async () => {
          const r = await sendFile(confirmInkLoss ? slidesUrl() + '?confirmInkLoss=true' : slidesUrl(), f);
          if (!r.ok || !r.data || !r.data.slide || !r.data.file) {
            set({ csSlide: prev });
            const err = r.data && r.data.error;
            // 서버가 판서가 있다고 막음(다른 화면에서 판서가 생긴 경우) — 개수를 보여 주고 다시 묻는다
            const loss = r.status === 409 ? (r.data as { inkLoss?: InkLossInfo } | null)?.inkLoss : null;
            if (hasInk(loss)) {
              get().askThen({ title: '교안을 바꾸면 판서가 지워져요', text: inkLossText(loss, '바꾸기'), okLabel: '바꾸고 판서 지우기', danger: true, run: () => upload(true) });
              return;
            }
            get().showToast(r.status === 413 ? tooLargeToast(r, get().maxUploadMb)
              : err === 'Deck zip needs index.html at the top or in one top-level folder' ? 'ZIP 맨 위(또는 맨 위 폴더 하나 안)에 index.html 이 있어야 해요'
              : err === 'Deck zip has an unsafe path' ? 'ZIP 안에 쓸 수 없는 경로가 있어요'
              : err === 'Deck zip has too many files' ? 'ZIP 안 파일이 너무 많아요'
              : r.status === 400 ? (kind === 'pdf' ? 'PDF 파일만 올릴 수 있어요' : '교안 파일을 읽지 못했어요')
              : r.status === 403 ? '자료를 관리할 권한이 없어요'
              : '교안을 올리지 못했어요. 잠시 후 다시 시도해 주세요');
            return;
          }
          const file = r.data.file;
          const replaced = r.data.replaced;
          // 새 교안은 1쪽부터
          set({ csSlide: r.data.slide, page: 1, instructorPage: 1, uploads: [file].concat(get().uploads.filter((x) => x.id !== replaced)) });
          get().showToast(prev ? '교안을 새 파일로 바꿨어요' : '교안을 올렸어요');
        })();
      };
      // 이미 교안이 있으면 판서 양을 물어 있으면 확인 창 뒤에 올린다
      if (prev) void withInkConfirm('바꾸기', upload);
      else upload(false);
    },
    removeSlide: () => get().askThen({
      title: '교안을 삭제할까요?', text: '학습 화면의 강의교안이 비게 돼요.',
      run: () => withInkConfirm('지우기', async (confirmInkLoss) => {
        if (!(await deleteReq(slidesUrl(), confirmInkLoss))) return;
        const sl = get().csSlide;
        set({ csSlide: null, uploads: sl ? get().uploads.filter((x) => x.id !== sl.id) : get().uploads });
        get().showToast('교안을 삭제했어요');
      }),
    }),
  };
}
