'use client';

// 과정 설정 모달 공용 훅·함수
import type { KeyboardEvent } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';

// 비밀번호 입력: 공백 제거, 20자까지 (renderVals stOn.pw / onXlPw)
export const cleanPw = (v: string) => String(v || '').replace(/\s/g, '').slice(0, 20);

// renderVals modalKey — 모달 안에서 Esc
export function useModalKey() {
  const modalEscape = useCourse((s) => s.modalEscape);
  return (e: KeyboardEvent) => { if (e.key === 'Escape') modalEscape(); };
}

// renderVals closeCsModal
export function useCloseCsModal() {
  const patch = useCourse((s) => s.patch);
  return () => patch({ csModal: null });
}
