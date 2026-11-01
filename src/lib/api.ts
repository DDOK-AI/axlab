// 브라우저용 fetch 래퍼: JSON 을 보내고 { ok, status, data } 로 받는다(네트워크 오류는 status 0).
export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
}

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
    const data = (await res.json().catch(() => null)) as T | null;
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

// 파일 하나를 multipart/form-data 로 보낸다(필드 이름 file) — 응답은 api() 와 같은 모양.
export async function sendFile<T = unknown>(url: string, file: File): Promise<ApiResult<T>> {
  try {
    const fd = new FormData();
    fd.append('file', file, file.name);
    const res = await fetch(url, { method: 'POST', body: fd, credentials: 'same-origin' });
    const data = (await res.json().catch(() => null)) as T | null;
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}
