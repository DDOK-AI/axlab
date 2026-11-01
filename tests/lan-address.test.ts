import { expect, test } from 'vitest';
import type { NetworkInterfaceInfo } from 'node:os';
import { defaultRouteAddress, lanCandidates, isVirtualInterface } from '@/server/lan-address';

// 배너·설정 주소·수강생 한 줄·실습 출처 호스트에 쓸 LAN 주소: 기본 경로(인터넷으로 나가는) 주소 먼저, 가상·터널 인터페이스는 뒤로.

const v4 = (address: string, internal = false): NetworkInterfaceInfo =>
  ({ address, family: 'IPv4', internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: `${address}/24` }) as NetworkInterfaceInfo;
const v6 = (address: string): NetworkInterfaceInfo =>
  ({ address, family: 'IPv6', internal: false, netmask: 'ffff:ffff:ffff:ffff::', mac: '00:00:00:00:00:00', cidr: `${address}/64`, scopeid: 0 }) as NetworkInterfaceInfo;

// 이 Mac 의 모양: VM 브리지가 en0 보다 먼저, VPN utun 도 사설 주소
const MAC = {
  lo0: [v4('127.0.0.1', true)],
  bridge100: [v4('192.168.64.1')],
  en0: [v6('fe80::1'), v4('192.168.0.145')],
  utun8: [v4('10.8.0.10')],
};

test('기본 경로 주소가 있으면 그것이 먼저(가상 브리지·VPN 보다)', () => {
  const c = lanCandidates(MAC, '192.168.0.145');
  expect(c[0]).toEqual({ address: '192.168.0.145', iface: 'en0', virtual: false });
  expect(c.map((x) => x.address)).toEqual(['192.168.0.145', '192.168.64.1', '10.8.0.10']);
});

test('기본 경로를 모르면(오프라인 교육장) 가상·터널이 아닌 사설 주소 먼저', () => {
  expect(lanCandidates(MAC, null)[0].address).toBe('192.168.0.145');
});

test('기본 경로가 VPN(utun)이면 그 주소는 고르지 않는다 — 교육생이 닿지 않음', () => {
  expect(lanCandidates(MAC, '10.8.0.10')[0].address).toBe('192.168.0.145');
});

test('가상 인터페이스만 있으면 그래도 그중 하나(없는 것보다 낫다), 모두 목록에 이름과 함께', () => {
  const c = lanCandidates({ bridge100: [v4('192.168.64.1')], docker0: [v4('172.17.0.1')] }, null);
  expect(c.map((x) => x.iface)).toEqual(['bridge100', 'docker0']);
  expect(c.every((x) => x.virtual)).toBe(true);
});

test('Docker 컨테이너(eth0)·Linux(wlan0·enp3s0)·Windows(Wi-Fi) 는 실제 인터페이스', () => {
  expect(lanCandidates({ eth0: [v4('172.17.0.2')] }, null)[0]).toEqual({ address: '172.17.0.2', iface: 'eth0', virtual: false });
  const linux = lanCandidates({ docker0: [v4('172.17.0.1')], 'br-1a2b': [v4('172.18.0.1')], virbr0: [v4('192.168.122.1')], enp3s0: [v4('10.0.0.7')] }, null);
  expect(linux[0].iface).toBe('enp3s0');
  const win = lanCandidates({ 'vEthernet (WSL)': [v4('172.20.0.1')], 'Wi-Fi': [v4('192.168.1.20')] }, null);
  expect(win[0].iface).toBe('Wi-Fi');
});

test('사설 주소가 없으면 공인 주소, IPv6·내부 주소는 빼고, 같은 주소는 한 번', () => {
  expect(lanCandidates({ en0: [v4('203.0.113.5')], lo: [v4('127.0.0.1', true)] }, null).map((x) => x.address)).toEqual(['203.0.113.5']);
  expect(lanCandidates({ en0: [v4('192.168.0.2'), v4('192.168.0.2')] }, '192.168.0.2')).toHaveLength(1);
  expect(lanCandidates({}, null)).toEqual([]);
});

test('가상·터널 인터페이스 이름', () => {
  for (const n of ['bridge100', 'vmnet8', 'vboxnet0', 'docker0', 'br-abc', 'veth12', 'virbr0', 'utun3', 'tun0', 'tap0', 'awdl0', 'llw0', 'anpi0', 'zt0', 'tailscale0', 'vEthernet (WSL)', 'VirtualBox Host-Only Network', 'VMware Network Adapter VMnet8', 'Hyper-V Virtual Ethernet Adapter'])
    expect(isVirtualInterface(n), n).toBe(true);
  for (const n of ['en0', 'en1', 'eth0', 'wlan0', 'wlp2s0', 'enp3s0', 'Wi-Fi', 'Ethernet', '이더넷']) expect(isVirtualInterface(n), n).toBe(false);
});

test('VPN·컨테이너 인터페이스 이름(WireGuard·PPP·IPsec·GlobalProtect·ZeroTier·Windows Wi-Fi Direct·CNI·flannel·Podman·LXC)', () => {
  for (const n of ['wg0', 'ppp0', 'ipsec0', 'gpd0', 'ZeroTier One [8056c2e21c000001]', 'Local Area Connection* 2', 'cni0', 'flannel.1', 'podman0', 'lxcbr0'])
    expect(isVirtualInterface(n), n).toBe(true);
  // 옛 Windows 의 실제 유선 이름(별표 없음)은 실제
  expect(isVirtualInterface('Local Area Connection')).toBe(false);
});

test('defaultRouteAddress: 패킷을 보내지 않는 UDP connect — IPv4 문자열 또는 null', async () => {
  const a = await defaultRouteAddress();
  expect(a === null || /^\d+\.\d+\.\d+\.\d+$/.test(a)).toBe(true);
});
