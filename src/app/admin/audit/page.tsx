import { notFound } from 'next/navigation';
import AdminAuditScreen from '@/components/admin/AdminAuditScreen';
import { PLATFORM_NAME } from '@/lib/brand';
import { isServerOwner } from '@/server/audit';
import { getViewerOrNull } from '@/server/viewer';

// 서버 감사 기록 — 서버 관리자(users.isOwner, 첫 설정 강사)만. 로그인하지 않았거나 그 밖의 사람에게는 있는지도 알리지 않게 404.
export const dynamic = 'force-dynamic';
export const metadata = { title: `서버 감사 기록 · ${PLATFORM_NAME}` };

export default async function AdminAuditPage() {
  const v = await getViewerOrNull();
  if (!v || v.kind !== 'account' || !isServerOwner(v.userId)) notFound();
  return <AdminAuditScreen />;
}
