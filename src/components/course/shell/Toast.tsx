'use client';

// 원본: Main.dc.html 토스트 (2464–2466행)
import { useCourse } from '@/lib/course/CourseStoreContext';

export default function Toast() {
  const toast = useCourse((s) => s.toast);
  if (!toast) return null;
  return <div className="toast" role="status">{toast}</div>;
}
