// 과정 화면 스토어의 도메인 모듈(shell·quiz·files·chat·settings·roster)이 함께 쓰는 것:
// set/get·생성 옵션·타이머·소켓 자리, API 주소, fetch → 상태 → 토스트 공통 도우미(apiAction), 연타 방지(busyGuard).
import type { StoreApi } from 'zustand/vanilla';
import { api, sendFile as sendFileRaw, type ApiResult } from '@/lib/api';
import type { ChatClient } from '@/lib/socket-client';
import type { CsSlide, FileItem, KeyId } from '../types';
import type { CourseProps, CourseStore, CreateCourseStoreOpts, FileListLike } from '../store';

// 원본 this._tick 등 타이머(dispose 가 모두 정리한다)
export interface Timers {
  tick: ReturnType<typeof setInterval> | null;
  // 응시 답 임시 저장 대기(답을 바꾼 뒤 1초)
  draftT: ReturnType<typeof setTimeout> | undefined;
  toastT: ReturnType<typeof setTimeout> | undefined;
  tutorT: ReturnType<typeof setTimeout> | undefined;
  jobT: ReturnType<typeof setInterval> | undefined;
  aiT: ReturnType<typeof setTimeout> | undefined;
  kT: Partial<Record<KeyId, ReturnType<typeof setTimeout>>>;
  dragCleanup: (() => void) | null;
}

export interface StoreCtx {
  set: StoreApi<CourseStore>['setState'];
  get: () => CourseStore;
  opts: CreateCourseStoreOpts;
  props: Readonly<CourseProps>;
  tm: Timers;
  // 소통 소켓(connectChat 이 연다, dispose 가 닫는다)
  sock: { client: ChatClient | null };
  // 자료·교안 API (/api/courses/<id>/files…, /slides)
  courseUrl: string;
  filesUrl: (rest?: string) => string;
  slidesUrl: () => string;
  focusLater: (id: string, ms_: number) => void;
}

export function createCtx(
  set: StoreCtx['set'],
  get: StoreCtx['get'],
  opts: CreateCourseStoreOpts,
  props: Readonly<CourseProps>,
): StoreCtx {
  const courseUrl = '/api/courses/' + encodeURIComponent(opts.courseId || '');
  return {
    set,
    get,
    opts,
    props,
    tm: { tick: null, draftT: undefined, toastT: undefined, tutorT: undefined, jobT: undefined, aiT: undefined, kT: {}, dragCleanup: null },
    sock: { client: null },
    courseUrl,
    filesUrl: (rest = '') => courseUrl + '/files' + rest,
    slidesUrl: () => courseUrl + '/slides',
    focusLater: (id, ms_) => {
      // 화면이 사라진 뒤(시험 환경·SSR)에 타이머가 돌면 document 가 없다
      setTimeout(() => { if (typeof document === 'undefined') return; const el = document.getElementById(id); if (el) el.focus(); }, ms_);
    },
  };
}

// fetch → (성공이면) 응답 — 상태 반영은 부르는 쪽, (실패면) 도메인 문구로 토스트 후 null.
// errorText: 실패 응답 → 토스트 문구(도메인마다 다르다). pick: 응답에서 쓸 값(없으면 실패로 본다, 기본은 응답 전체).
export type ApiFail = ApiResult<{ error?: string }>;
export function apiAction(ctx: Pick<StoreCtx, 'get'>, errorText: (r: ApiFail) => string) {
  return async <T, R = T>(method: string, url: string, body?: unknown, pick?: (d: T) => R | null | undefined): Promise<R | null> => {
    const r = await api<T & { error?: string }>(method, url, body);
    const v = r.ok && r.data ? (pick ? pick(r.data) : (r.data as unknown as R)) : null;
    if (v) return v;
    ctx.get().showToast(errorText(r));
    return null;
  };
}

// 같은 요청을 두 번 보내지 않는다(버튼 연타) — 앞 요청이 끝나기 전의 호출은 버린다
export function busyGuard() {
  let busy = false;
  return async (fn: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    try { await fn(); } finally { busy = false; }
  };
}

export const toArr = (list: FileListLike): File[] => Array.prototype.slice.call(list || []);
// 자료·교안 올리기 응답 (src/app/api/courses/[id]/files|slides POST)
type UploadResp = { file?: FileItem; slide?: CsSlide; replaced?: string | null; error?: string };
export const sendFile = (url: string, f: File) => sendFileRaw<UploadResp>(url, f);
// 업로드 413 문구: 저장 공간 한도(서버 src/server/files-quota.ts QUOTA_EXCEEDED — 학습자 사람당·과정 전체 합계)와 파일 하나 상한을 가른다
export const QUOTA_EXCEEDED = 'Storage quota exceeded';
export const QUOTA_TOAST = '저장 공간 한도를 넘었어요';
export const tooLargeToast = (r: ApiResult<UploadResp>, maxMb: number): string =>
  r.data?.error === QUOTA_EXCEEDED ? QUOTA_TOAST : '파일당 최대 ' + maxMb + ' MB까지 올릴 수 있어요';
