'use client';

// 과정 화면 스토어를 Context로 내려준다 (CourseApp이 마운트할 때 한 번 만든다)
import { createContext, useContext, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { CourseStore, CourseStoreApi } from './store';

const CourseStoreContext = createContext<CourseStoreApi | null>(null);

export function CourseStoreProvider({ store, children }: { store: CourseStoreApi; children: ReactNode }) {
  return <CourseStoreContext.Provider value={store}>{children}</CourseStoreContext.Provider>;
}

export function useCourseStore(): CourseStoreApi {
  const store = useContext(CourseStoreContext);
  if (!store) throw new Error('useCourseStore는 CourseStoreProvider 안에서만 쓸 수 있어요');
  return store;
}

export function useCourse<T>(selector: (s: CourseStore) => T): T {
  return useStore(useCourseStore(), selector);
}
