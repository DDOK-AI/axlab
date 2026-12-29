import pkg from '../../package.json';
import { PROTOCOL_VERSION } from './tunnel/protocol';

// 서버·client·CLI 는 한 버전 번호를 함께 올린다(docs/okf/engineering-practices.md). client 는 /api/version 으로 맞춘다.
export const APP_VERSION: string = pkg.version;
// 이 서버와 붙을 수 있는 가장 낮은 client 버전(터널 규약이 호환되지 않게 바뀌면 올린다).
// 규약 2(course 프레임)부터 = 서버 버전과 같게 — 릴리즈 때 APP_VERSION 과 함께 1.0.0 으로 올린다. client 는 protocol 이 다르면 어차피 붙지 않는다.
export const MIN_CLIENT_VERSION = '1.0.0';

export function versionInfo() {
  return { version: APP_VERSION, protocol: PROTOCOL_VERSION, minClient: MIN_CLIENT_VERSION };
}
