import pkg from '../../package.json';
import { PROTOCOL_VERSION } from './tunnel/protocol';

// 서버·client·CLI 는 한 버전 번호를 함께 올린다(docs/okf/engineering-practices.md). client 는 /api/version 으로 맞춘다.
export const APP_VERSION: string = pkg.version;
// 이 서버와 붙을 수 있는 가장 낮은 client 버전(터널 규약이 호환되지 않게 바뀌면 올린다)
export const MIN_CLIENT_VERSION = '0.2.0';

export function versionInfo() {
  return { version: APP_VERSION, protocol: PROTOCOL_VERSION, minClient: MIN_CLIENT_VERSION };
}
