'use client';

// 메시지 표시값 계산에 필요한 상태 묶음
import { useMemo } from 'react';
import { useCourse } from '@/lib/course/CourseStoreContext';
import { selectPeople } from '@/lib/course/store';
import type { ViewCtx } from './selectors';

export function useViewCtx(): ViewCtx {
  const isStaff = useCourse((s) => s.props.viewerRole === 'staff');
  const myId = useCourse((s) => s.myId)();
  const me = useCourse((s) => s.me);
  const people = useCourse(selectPeople);
  const pickerFor = useCourse((s) => s.pickerFor);
  const uploads = useCourse((s) => s.uploads);
  return useMemo(() => {
    const names = Object.keys(people).map((k) => people[k].name);
    return { myId, isStaff, me, people, names, pickerFor, uploads };
  }, [myId, isStaff, me, people, pickerFor, uploads]);
}
