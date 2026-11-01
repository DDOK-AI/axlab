'use client';

// 원본 메시지 목록 (아래부터 쌓이는 column-reverse 스크롤 영역)
import MessageItem from './MessageItem';
import type { MsgVM } from './selectors';

export default function MessageList({ msgs }: { msgs: MsgVM[] }) {
  const noMsgs = msgs.length === 0;
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column-reverse' }}>
      <div style={{ padding: '12px 0' }} aria-live="polite">
        {noMsgs && (
          <p style={{ margin: 0, padding: '40px 20px', textAlign: 'center', fontSize: 14 }} className="muted">아직 대화가 없어요. 첫 메시지를 남겨 보세요.</p>
        )}
        {msgs.map((m) => <MessageItem key={m.key} m={m} />)}
      </div>
    </div>
  );
}
