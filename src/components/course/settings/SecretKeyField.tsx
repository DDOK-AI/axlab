'use client';

// 저장된 키(마지막 4자리만) ↔ 새 키 입력·테스트 폼 — 관리 키(keyV)와 AI 튜터 API 키(aiV)가 같은 마크업을 쓴다
import type { KeyState } from '@/lib/course/types';

interface Props {
  k: KeyState;
  /** 입력칸 id — 수정 시작 시 스토어가 이 id 로 포커스한다(ai-key / key-<id>) */
  inputId: string;
  /** 입력칸 aria-label */
  label: string;
  onDraft(v: string): void;
  runTest(): void;
  saveKey(): void;
  startEdit(): void;
  cancelEdit(): void;
  remove(): void;
}

export default function SecretKeyField({ k, inputId, label, onDraft, runTest, saveKey, startEdit, cancelEdit, remove }: Props) {
  const ok = k.test === 'ok';
  const showSaved = k.hasKey && !k.editing;
  const showForm = !k.hasKey || k.editing;
  const canCancel = k.hasKey && k.editing;
  const masked = '••••••••' + k.last4;
  const cannotTest = k.draft.length < 8 || k.testing;
  const testLabel = k.testing ? '확인 중…' : '테스트';
  const hasTest = !!k.test;
  const testText = ok ? '연결 확인' : '연결 실패';
  const cannotSave = !ok;

  return (
    <div className="v" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
      {showSaved && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="mono" style={{ fontSize: 14 }}>{masked}</span>
          <span className="sok">연결됨</span>
          <span style={{ flex: 1 }}></span>
          <button type="button" className="btn btn-sm" onClick={startEdit}>교체</button>
          <button type="button" className="btn btn-sm" onClick={remove}>삭제</button>
        </div>
      )}
      {showForm && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <input id={inputId} className="field mono" type="password" autoComplete="off" spellCheck={false} placeholder="키 붙여 넣기" aria-label={label} value={k.draft} onChange={(e) => onDraft(e.target.value.trim())} style={{ flex: 1, minWidth: 200 }} />
            <button type="button" className="btn" onClick={runTest} disabled={cannotTest}>{testLabel}</button>
            <button type="button" className="btn btn-primary" onClick={saveKey} disabled={cannotSave}>저장</button>
            {canCancel && <button type="button" className="btn" onClick={cancelEdit}>취소</button>}
          </div>
          {hasTest && <span role="status" style={{ fontSize: 13, color: ok ? '#1A6B3C' : '#A12D17' }}>{testText}</span>}
        </>
      )}
    </div>
  );
}
