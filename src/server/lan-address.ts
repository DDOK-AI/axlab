// 교육장에서 이 서버에 닿을 IPv4 주소 고르기 — 시작 배너(접속 주소·설정 주소·수강생 한 줄)와 실습 출처 호스트(LAN)가 쓴다.
// 첫 사설 주소를 그냥 쓰면 VM 브리지(macOS bridge100 192.168.64.1)·VPN(utun)·Docker 브리지가 실제 Wi-Fi 보다 먼저 잡혀 교육생이 붙지 못한다.
// 순서: 기본 경로(인터넷으로 나가는) 주소(가상·터널이 아니면) → 가상·터널이 아닌 사설 → 그 밖 실제 → 가상·터널(없는 것보다 나음).
import { createSocket } from 'node:dgram';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

export interface LanCandidate {
  address: string;
  iface: string;
  /** 가상·터널 인터페이스(VM 브리지·VPN·컨테이너 브리지 등) — 교육생이 닿지 않을 가능성이 크다 */
  virtual: boolean;
}

const VIRTUAL = /^(bridge|vmnet|vboxnet|docker|br-|veth|virbr|utun|tun|tap|awdl|llw|anpi|zt|tailscale|vEthernet|VirtualBox|VMware|Hyper-V|wg|ppp|ipsec|gpd|ZeroTier|Local Area Connection\*|cni|flannel|podman|lxc)/i;
const PRIVATE = [/^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./];

export function isVirtualInterface(name: string): boolean {
  return VIRTUAL.test(name);
}

export function lanCandidates(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>, defaultRoute: string | null): LanCandidate[] {
  const seen = new Set<string>();
  const all: LanCandidate[] = [];
  for (const [iface, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || seen.has(a.address)) continue;
      seen.add(a.address);
      all.push({ address: a.address, iface, virtual: isVirtualInterface(iface) });
    }
  }
  const rank = (c: LanCandidate) =>
    c.virtual ? 3 : c.address === defaultRoute ? 0 : PRIVATE.some((re) => re.test(c.address)) ? 1 : 2;
  // 같은 순위 안에서는 운영체제가 준 순서 그대로(정렬 안정)
  return all.map((c, i) => ({ c, i })).sort((x, y) => rank(x.c) - rank(y.c) || x.i - y.i).map((x) => x.c);
}

/** 기본 경로의 출발 주소 — UDP 소켓 connect 는 경로만 고르고 패킷은 보내지 않는다(192.0.2.1 = 문서용 주소). 경로가 없으면 null */
export function defaultRouteAddress(timeoutMs = 500): Promise<string | null> {
  return new Promise((resolve) => {
    const s = createSocket('udp4');
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        s.close();
      } catch {
        // 이미 닫힘
      }
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
    s.on('error', () => finish(null));
    try {
      s.connect(53, '192.0.2.1', () => {
        try {
          const a = s.address().address;
          finish(a && a !== '0.0.0.0' ? a : null);
        } catch {
          finish(null);
        }
      });
    } catch {
      finish(null);
    }
  });
}

/** 지금 이 컴퓨터의 후보(첫째가 고른 주소) */
export async function currentLanCandidates(): Promise<LanCandidate[]> {
  return lanCandidates(networkInterfaces(), await defaultRouteAddress());
}
