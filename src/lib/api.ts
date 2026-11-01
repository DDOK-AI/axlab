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

// 파일 여러 개를 multipart/form-data 로(필드 이름 file) — XHR 로 보내 업로드 진행률(0~100)을 알린다.
// onUploaded: 본문을 다 보낸 순간(서버가 처리 중) · 응답은 api() 와 같은 모양(네트워크 오류는 status 0).
export function sendFilesWithProgress<T = unknown>(
  url: string,
  files: File[],
  on: { progress?: (pct: number) => void; uploaded?: () => void } = {},
): Promise<ApiResult<T>> {
  return new Promise((resolve) => {
    const fd = new FormData();
    for (const f of files) fd.append('file', f, f.name);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && on.progress) on.progress(Math.min(100, Math.round((e.loaded / e.total) * 100))); };
    xhr.upload.onload = () => { if (on.uploaded) on.uploaded(); };
    xhr.onload = () => {
      let data: T | null = null;
      try { data = JSON.parse(xhr.responseText) as T; } catch { data = null; }
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
    };
    xhr.onerror = () => resolve({ ok: false, status: 0, data: null });
    xhr.onabort = () => resolve({ ok: false, status: 0, data: null });
    xhr.send(fd);
  });
}
