// 업로드 요청(multipart/form-data) 만들기. FormData 를 Request 본문으로 바로 쓰면 undici 가 본문을 흘려 보내다
// 받는 쪽이 일찍 그만둘 때(413·형식 거부) 'ReadableStream is already closed' 를 남긴다 — 먼저 Blob 으로 굳혀 쓴다.
// stream: true 면 content-length 없이 흘려 보낸다(상한을 넘으면 쓰다가 끊는 경로).
export async function multipartRequest(
  url: string,
  name: string,
  content: string | Uint8Array,
  opts: { headers?: Record<string, string>; stream?: boolean } = {},
): Promise<Request> {
  const fd = new FormData();
  fd.append('file', new File([content as BlobPart], name));
  const encoded = new Request(url, { method: 'POST', body: fd });
  const type = encoded.headers.get('content-type')!;
  const blob = await encoded.blob();
  const headers = { 'content-type': type, ...opts.headers };
  if (opts.stream) return new Request(url, { method: 'POST', body: blob.stream(), headers, duplex: 'half' } as RequestInit);
  return new Request(url, { method: 'POST', body: blob, headers });
}
