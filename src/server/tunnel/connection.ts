// 터널 연결 하나(자리 하나)의 스트림 상태 기계 — 허브(./hub.ts)가 연결마다 만든다. 프레임 규약은 ./protocol.ts.
// 스트림 id 는 이 연결에서만 발급·조회한다(다른 자리 스트림에 응답을 주입할 수 없다). 모르는·닫힌 id 는 무시하고 센다.
// 보내기: 스트림마다 대기열 + 창(credit) — 창이 0 이하이거나 대기열이 남았거나 연결이 혼잡하면 원 소켓을 멈춘다.
// 받기: 목적지(브라우저)에 써진 만큼 credit 을 묶어서 돌려준다. 창·연결 한도를 넘거나 형식을 어기면 1002.
import { isUtf8 } from 'node:buffer';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { RawData, WebSocket } from 'ws';
import { plainError, rejectSocket, requestHeadersForClient, responseHeadersForBrowser, sendableCode } from './headers';
import { CHUNK_BYTES, CLIENT_FRAME_KINDS, CLOSE, MAX_CONTROL_BYTES, MAX_FRAME_BYTES, MAX_STATS_BYTES, MAX_STREAM_ID, MAX_WS_MESSAGE_BYTES, decodeControl, decodeData, encodeControl, encodeData, outgoingProblem, wsParts } from './protocol';
import type { ControlFrame, FrameHeaders, Seat } from './protocol';
import { CHOSEN_PROTOCOL, END, toBuffer, type ConnHost, type DeviceAuth, type HttpStream, type Limits, type Stream, type WsStream } from './streams';

export { CHOSEN_PROTOCOL, type ConnHost, type DeviceAuth, type Limits, type UpgradeReq } from './streams';

export class Connection {
  private readonly streams = new Map<number, Stream>();
  private nextId = 1;
  private wsCount = 0;
  private inflightTotal = 0;
  private closed = false;
  private alive = true;
  private congested = false;
  /** 지금 누가 앉아 있는가(허브가 연결 직후·착석이 바뀔 때 정한다) — 앉지 않은 자리는 stats 를 버리고 텍스트 프레임을 작게 묶는다.
   *  course 프레임(비밀값)은 이 착석의 사람 몫으로만 보낸다. */
  seat: Seat | null = null;
  get seated(): boolean {
    return this.seat !== null;
  }
  private readonly pingTimer: NodeJS.Timeout;
  // 최소 간격보다 일찍 온 stats — 마지막 하나만 들고 있다가 간격이 차면 반영(버리면 client 는 보낸 줄 알고 다시 안 보내 대시보드가 옛 값에 멈춘다)
  private heldStats: { stats: Record<string, unknown>; seat: Seat } | null = null;
  private statsTimer?: NodeJS.Timeout;
  private readonly limits: Limits;

  constructor(
    private readonly host: ConnHost,
    private readonly ws: WebSocket,
    readonly device: DeviceAuth,
  ) {
    this.limits = host.limits;
    ws.on('message', (data, isBinary) => this.onMessage(toBuffer(data), isBinary));
    ws.on('pong', () => (this.alive = true));
    ws.on('close', () => this.onClose());
    ws.on('error', () => {});
    this.pingTimer = setInterval(() => {
      if (!this.alive) return void ws.terminate();
      this.alive = false;
      ws.ping();
    }, this.limits.pingIntervalMs);
    this.pingTimer.unref?.();
  }

  /** 연결을 닫고 진행 중 스트림을 모두 실패시킨다. hard 면 닫힘 프레임만 써 두고 곧바로 소켓을 끊는다(교체). */
  close(code: number, reason: string, hard = false): void {
    if (this.closed) return;
    this.closed = true;
    this.ws.close(code, reason);
    if (hard) this.ws.terminate();
    this.failAll();
  }

  private onClose(): void {
    this.closed = true;
    clearInterval(this.pingTimer);
    clearTimeout(this.statsTimer);
    this.heldStats = null;
    this.failAll();
  }

  // 진행 중 스트림: HTTP 는 502(이미 머리를 보냈으면 끊기), WS 는 대기 중 502 / 열림 1011
  private failAll(): void {
    for (const s of [...this.streams.values()]) this.failStream(s, 502);
    this.host.detach(this);
  }

  private protocolError(): void {
    this.host.counters.protocolErrors++;
    this.close(CLOSE.protocolError, 'protocol error');
  }

  sendControl(frame: ControlFrame): void {
    this.send(encodeControl(frame));
  }

  /** 이미 인코딩한 제어 프레임(허브가 크기를 먼저 잰 course 프레임) */
  sendText(text: string): void {
    this.send(text);
  }

  private send(data: string | Buffer): void {
    if (this.closed) return;
    this.ws.send(data, () => this.checkDrain());
    if (!this.congested && this.ws.bufferedAmount > this.limits.highWaterMark) {
      this.congested = true;
      for (const s of this.streams.values()) this.applyFlow(s);
    }
  }

  private checkDrain(): void {
    if (this.congested && this.ws.bufferedAmount < this.limits.lowWaterMark) {
      this.congested = false;
      for (const s of this.streams.values()) this.applyFlow(s);
    }
  }

  // 원 소켓(업로드 바디·브라우저 WS)을 창·대기열·연결 혼잡에 맞춰 멈추거나 흘린다
  private applyFlow(s: Stream): void {
    const stop = this.congested || s.queue.length > 0 || s.sendWindow <= 0;
    const src = s.kind === 'http' ? s.req : s.browser;
    if (!src) return;
    if (stop) src.pause();
    else src.resume();
  }

  // 대기열을 창이 허락하는 만큼 보낸다(창이 0 보다 클 때만 다음 조각)
  private flush(s: Stream): void {
    while (s.queue.length && this.streams.get(s.id) === s) {
      const item = s.queue[0];
      if (item !== END && s.sendWindow <= 0) break;
      s.queue.shift();
      if (item === END) {
        this.sendControl({ t: 'end', id: s.id });
        continue;
      }
      if (item.text || item.more) this.sendControl({ t: 'ws-msg', id: s.id, binary: !item.text, ...(item.more ? { more: true as const } : {}) });
      this.send(encodeData(s.id, item.payload));
      s.sendWindow -= item.payload.byteLength;
    }
    this.applyFlow(s);
  }

  private allocId(): number | null {
    if (this.streams.size >= this.limits.maxStreams) return null;
    for (;;) {
      const id = this.nextId;
      this.nextId = id >= MAX_STREAM_ID ? 1 : id + 1;
      if (!this.streams.has(id)) return id;
    }
  }

  private touch(s: Stream): void {
    if (s.kind === 'ws' && s.browser) return; // 열린 WS 는 유휴 제한 없음(터널 ping 이 생존 확인)
    clearTimeout(s.idle);
    s.idle = setTimeout(() => {
      this.sendControl({ t: 'err', id: s.id, msg: 'timeout' });
      this.failStream(s, 502);
    }, this.limits.requestIdleMs);
    s.idle.unref?.();
  }

  /** 스트림을 표에서 뺀다. 이미 빠졌으면 false. */
  private remove(s: Stream): boolean {
    if (this.streams.get(s.id) !== s) return false;
    clearTimeout(s.idle);
    this.streams.delete(s.id);
    this.inflightTotal -= s.inflight;
    s.queue.length = 0;
    if (s.kind === 'ws') this.wsCount--;
    // 멈춰 둔 업로드는 흘려 버린다(남은 바디가 소켓을 막지 않게)
    else s.req.resume();
    return true;
  }

  private failStream(s: Stream, status: number): void {
    if (!this.remove(s)) return;
    if (s.kind === 'http') return plainError(s.res, status);
    if (s.browser) s.browser.close(CLOSE.browserTunnelLost);
    else rejectSocket(s.socket, status);
  }

  // 받은 바디가 목적지에 써졌다 — credit 을 모아서 돌려준다(창의 1/4 단위, 또는 force)
  private consumed(s: Stream, bytes: number, force = false): void {
    if (this.streams.get(s.id) !== s) return;
    s.pendingCredit += bytes;
    if (s.pendingCredit >= this.limits.window / 4 || (force && s.pendingCredit > 0)) {
      s.inflight -= s.pendingCredit;
      this.inflightTotal -= s.pendingCredit;
      this.sendControl({ t: 'credit', id: s.id, bytes: s.pendingCredit });
      s.pendingCredit = 0;
    }
  }

  openHttp(req: IncomingMessage, res: ServerResponse, basePath: string, decorate?: (h: FrameHeaders) => FrameHeaders): void {
    const path = req.url ?? '/';
    const headers = requestHeadersForClient(req.headers);
    const bad = outgoingProblem(path, headers);
    if (bad) return plainError(res, bad);
    const id = this.allocId();
    if (id === null) return plainError(res, 503);
    const s: HttpStream = { kind: 'http', id, req, res, basePath, decorate, responded: false, undrained: 0, sendWindow: this.limits.window, queue: [], inflight: 0, pendingCredit: 0 };
    this.streams.set(id, s);
    this.sendControl({ t: 'req', id, method: req.method ?? 'GET', path, headers });
    this.touch(s);
    this.applyFlow(s);
    req.on('data', (chunk: Buffer) => {
      if (this.streams.get(id) !== s) return;
      this.touch(s);
      for (let off = 0; off < chunk.byteLength; off += CHUNK_BYTES) s.queue.push({ payload: chunk.subarray(off, off + CHUNK_BYTES), text: false });
      this.flush(s);
    });
    req.on('end', () => {
      if (this.streams.get(id) !== s) return;
      s.queue.push(END);
      this.flush(s);
    });
    // 브라우저가 응답을 다 받기 전에 끊으면 client 에 알린다
    res.on('close', () => {
      if (this.remove(s) && !res.writableFinished) this.sendControl({ t: 'err', id, msg: 'aborted' });
    });
  }

  openWs(req: IncomingMessage, socket: Duplex, head: Buffer, owner?: string): void {
    const path = req.url ?? '/';
    const headers = requestHeadersForClient(req.headers, true);
    const bad = outgoingProblem(path, headers);
    if (bad) return rejectSocket(socket, bad);
    const id = this.wsCount >= this.limits.maxWsStreams ? null : this.allocId();
    if (id === null) return rejectSocket(socket, 503);
    const s: WsStream = { kind: 'ws', id, req, socket, head, owner, nextText: false, nextMore: false, partial: null, sendWindow: this.limits.window, queue: [], inflight: 0, pendingCredit: 0 };
    this.streams.set(id, s);
    this.wsCount++;
    this.sendControl({ t: 'ws-open', id, path, headers });
    this.touch(s);
    socket.on('close', () => {
      if (!s.browser && this.remove(s)) this.sendControl({ t: 'err', id, msg: 'aborted' });
    });
  }

  /** 브라우저 WS 를 닫는다(owner 를 주면 그 사람 것만): 브라우저에는 1008(권한 없음), client 에는 ws-close 1008. 닫은 수. */
  closeBrowserWs(owner?: string): number {
    let n = 0;
    for (const s of [...this.streams.values()]) {
      if (s.kind !== 'ws' || (owner !== undefined && s.owner !== owner) || !this.remove(s)) continue;
      n++;
      this.sendControl({ t: 'ws-close', id: s.id, code: CLOSE.policy });
      if (s.browser) s.browser.close(CLOSE.policy, 'access revoked');
      else rejectSocket(s.socket, 403);
    }
    return n;
  }

  /** 열린(또는 수락 대기 중) 브라우저 WS 를 연 사람들 */
  browserWsOwners(): Set<string> {
    const out = new Set<string>();
    for (const s of this.streams.values()) if (s.kind === 'ws' && s.owner !== undefined) out.add(s.owner);
    return out;
  }

  private acceptWs(s: WsStream, status: number, headers: FrameHeaders): void {
    clearTimeout(s.idle);
    if (status !== 101) {
      this.remove(s);
      return rejectSocket(s.socket, status >= 200 ? status : 502);
    }
    const proto = headers['sec-websocket-protocol'];
    if (typeof proto === 'string') s.req[CHOSEN_PROTOCOL] = proto;
    this.host.browserWss.handleUpgrade(s.req, s.socket, s.head, (browser) => {
      if (this.streams.get(s.id) !== s) return void browser.close(CLOSE.browserTunnelLost);
      s.browser = browser;
      this.applyFlow(s);
      // ws.pause() 는 이미 읽은 메시지까지 막지는 못한다 — 창이 없으면 대기열에 쌓았다가 credit 에 보낸다
      browser.on('message', (data: RawData, isBinary: boolean) => {
        if (this.streams.get(s.id) !== s) return;
        const parts = wsParts(toBuffer(data), !isBinary);
        parts.forEach((payload, i) => s.queue.push({ payload, text: !isBinary, more: i < parts.length - 1 }));
        this.flush(s);
      });
      browser.on('close', (code: number) => {
        if (this.remove(s)) this.sendControl({ t: 'ws-close', id: s.id, code: code >= 1000 && code <= 4999 ? code : 1000 });
      });
      browser.on('error', () => {});
    });
  }

  private onMessage(buf: Buffer, isBinary: boolean): void {
    if (this.closed) return;
    this.alive = true;
    // 해석 전에 크기부터(JSON 해석 비용이 프레임 크기에 비례 — 큰 텍스트 프레임으로 이벤트 루프를 붙잡지 못하게)
    if (!isBinary && buf.byteLength > (this.seated || this.streams.size ? MAX_CONTROL_BYTES : MAX_STATS_BYTES)) return this.tooBig();
    try {
      if (isBinary) this.onData(buf);
      else this.onControl(decodeControl(buf.toString('utf8')), buf.byteLength);
    } catch {
      this.protocolError();
    }
  }

  private tooBig(): void {
    this.host.counters.protocolErrors++;
    this.close(CLOSE.frameTooBig, 'frame too big');
  }

  private ignored(): void {
    this.host.counters.ignoredFrames++;
  }

  private onData(buf: Buffer): void {
    const { id, payload } = decodeData(buf);
    const s = this.streams.get(id);
    if (!s) return this.ignored();
    const n = payload.byteLength;
    if (s.kind === 'http' && n > CHUNK_BYTES) throw new Error('http frame too large');
    s.inflight += n;
    this.inflightTotal += n;
    if (s.inflight > this.limits.window + (s.kind === 'http' ? CHUNK_BYTES : MAX_FRAME_BYTES)) throw new Error('window exceeded');
    if (this.inflightTotal > this.limits.maxConnInflight) throw new Error('connection in-flight exceeded');
    this.touch(s);
    if (s.kind === 'http') {
      if (!s.responded) throw new Error('body before res');
      if (s.undrained === 0 && s.res.write(payload)) return this.consumed(s, n);
      if (s.undrained > 0) s.res.write(payload);
      else
        s.res.once('drain', () => {
          const b = s.undrained;
          s.undrained = 0;
          this.consumed(s, b, true);
        });
      s.undrained += n;
      return;
    }
    if (!s.browser) throw new Error('ws data before accept');
    const text = s.nextText;
    const more = s.nextMore;
    s.nextText = false;
    s.nextMore = false;
    if (s.partial && s.partial.text !== text) throw new Error('mixed ws parts');
    if (text && !isUtf8(payload)) throw new Error('bad utf8');
    const bytes = (s.partial?.bytes ?? 0) + n;
    if (bytes > MAX_WS_MESSAGE_BYTES) throw new Error('ws message too large');
    s.partial = more ? { text, bytes } : null;
    // 조각은 모으지 않고 WebSocket 조각(fin:false)으로 바로 흘린다 — 브라우저가 메시지 하나로 합친다
    s.browser.send(payload, { binary: !text, fin: !more }, () => this.consumed(s, n));
  }

  // 앉은 자리의 보고 하나. 간격이 안 찼으면 마지막 것만 들고 있다가 찼을 때 반영한다(그 사이 사람이 바뀌면 버린다)
  private takeStats(stats: Record<string, unknown>, seat: Seat): void {
    const wait = this.host.takeStatsSlot(this.device.deviceId);
    if (wait <= 0) {
      this.heldStats = null;
      return this.host.emitStats(this.device.deviceId, stats);
    }
    if (this.heldStats) this.ignored();
    this.heldStats = { stats, seat };
    if (this.statsTimer) return;
    this.statsTimer = setTimeout(() => {
      this.statsTimer = undefined;
      const h = this.heldStats;
      this.heldStats = null;
      if (!h || this.closed || this.seat?.userId !== h.seat.userId || this.seat.courseId !== h.seat.courseId) return;
      this.takeStats(h.stats, h.seat);
    }, wait);
    this.statsTimer.unref?.();
  }

  private onControl(f: ControlFrame, bytes: number): void {
    if (!CLIENT_FRAME_KINDS.has(f.t)) throw new Error('wrong direction');
    if (f.t === 'ping') return;
    if (f.t === 'stats') {
      if (bytes > MAX_STATS_BYTES) return this.tooBig();
      // 앉지 않은 자리(대시보드에 없음)의 보고는 버린다
      if (!this.seat) return this.ignored();
      const stats: Record<string, unknown> = { ...f };
      delete stats.t;
      return this.takeStats(stats, this.seat);
    }
    if (f.t !== 'res' && f.t !== 'end' && f.t !== 'err' && f.t !== 'ws-msg' && f.t !== 'ws-close' && f.t !== 'credit') throw new Error('wrong direction');
    const s = this.streams.get(f.id);
    if (!s) return this.ignored();
    switch (f.t) {
      case 'credit':
        s.sendWindow += f.bytes;
        if (s.sendWindow > this.limits.window) throw new Error('credit overflow');
        return this.flush(s);
      case 'res':
        if (s.kind === 'ws') {
          if (s.browser) throw new Error('duplicate ws accept');
          return this.acceptWs(s, f.status, f.headers);
        }
        if (s.responded) throw new Error('duplicate res');
        s.responded = true;
        this.touch(s);
        try {
          if (f.status < 200) throw new Error('informational status');
          const h = responseHeadersForBrowser(f.headers, s.basePath);
          s.res.writeHead(f.status, s.decorate ? s.decorate(h) : h);
        } catch {
          // 이 스트림만 실패(터널 전체는 유지)
          this.sendControl({ t: 'err', id: s.id, msg: 'bad response' });
          this.failStream(s, 502);
        }
        return;
      case 'end':
        if (s.kind !== 'http' || !s.responded) throw new Error('bad end');
        this.remove(s);
        s.res.end();
        return;
      case 'err':
        return this.failStream(s, 502);
      case 'ws-msg':
        if (s.kind !== 'ws' || !s.browser) throw new Error('bad ws-msg');
        s.nextText = !f.binary;
        s.nextMore = f.more === true;
        return;
      case 'ws-close':
        if (s.kind !== 'ws') throw new Error('bad ws-close');
        this.remove(s);
        if (s.browser) s.browser.close(sendableCode(f.code));
        else rejectSocket(s.socket, 502);
        return;
    }
  }
}
