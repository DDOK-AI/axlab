'use client';

// 도구별 색·굵기 상태(사람마다 이 브라우저에 기억 — src/lib/ink/tool-style.ts). 서버 렌더·하이드레이션은 기본값,
// 붙은 뒤 저장값(useSyncExternalStore). 다른 탭에서 바꾸면(storage 사건) 따라간다.
// 화면 상태는 바로 바꾸고, 저장(JSON·localStorage)은 150ms 모아서 한 번 — 색 선택기·슬라이더를 끄는 동안 입력마다 쓰지 않게.
// 두 탭이 동시에 고치면 마지막에 쓴 탭이 이긴다(받아들임).
import { useCallback, useSyncExternalStore } from 'react';
import { INK_STYLE_DEFAULT, inkStyleStorageKey, loadInkStyles, saveInkStyles, type InkStyles } from '@/lib/ink/tool-style';

const cache = new Map<string, InkStyles>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const onStorage = (e: StorageEvent) => {
  if (e.key !== null && !e.key.startsWith('axlab.inkstyle.')) return;
  cache.clear();
  notify();
};
function subscribe(l: () => void) {
  if (!listeners.size) window.addEventListener('storage', onStorage);
  listeners.add(l);
  return () => {
    listeners.delete(l);
    if (!listeners.size) window.removeEventListener('storage', onStorage);
  };
}
function read(userId: string): InkStyles {
  const k = inkStyleStorageKey(userId);
  let v = cache.get(k);
  if (!v) { v = loadInkStyles(userId); cache.set(k, v); }
  return v;
}

const SAVE_MS = 150;
const pending = new Map<string, InkStyles>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  for (const [userId, v] of pending) saveInkStyles(userId, v);
  pending.clear();
}
function saveSoon(userId: string, v: InkStyles) {
  pending.set(userId, v);
  if (!saveTimer) {
    saveTimer = setTimeout(flush, SAVE_MS);
    // 탭을 닫거나 숨기기 직전에는 바로
    window.addEventListener('pagehide', flush, { once: true });
  }
}

export function useInkStyles(userId: string): [InkStyles, (f: (s: InkStyles) => InkStyles) => void] {
  const styles = useSyncExternalStore(subscribe, () => read(userId), () => INK_STYLE_DEFAULT);
  const edit = useCallback((f: (s: InkStyles) => InkStyles) => {
    const n = f(read(userId));
    cache.set(inkStyleStorageKey(userId), n);
    saveSoon(userId, n);
    notify();
  }, [userId]);
  return [styles, edit];
}
