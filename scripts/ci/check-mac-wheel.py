"""관리자 Mac 에서 만든 macOS arm64 wheel 이 같은 태그의 CI 빌드(macOS x64)와 같은 코드인지 본다(release.yml).

    python3 scripts/ci/check-mac-wheel.py <arm64.whl> <x64.whl>

빌드마다 달라지는 것만 다를 수 있다: 빌드 번호, 매니페스트·미리 그린 화면(json·rsc·html), wheel 메타데이터, better-sqlite3 네이티브 모듈.
"""
import sys
import zipfile

NATIVE = "axlp_server/bundle/node_modules/better-sqlite3/prebuilds/darwin-"
NEXT = "axlp_server/bundle/.next/"
VARIES_JS = {NEXT + "server/server-reference-manifest.js", NEXT + "server/middleware-build-manifest.js"}


def load(path: str, arch: str) -> dict[str, bytes]:
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if len(names) != len(set(names)):
            sys.exit(f"{path}: 같은 이름의 파일이 두 번 들어 있다")
        files = {n: z.read(n) for n in names}
    build_id = files[NEXT + "BUILD_ID"].decode().strip()
    return {n.replace(f"/static/{build_id}/", "/static/BUILD_ID/").replace(f"{NATIVE}{arch}.node", NATIVE + "ARCH.node"): b for n, b in files.items()}


def may_vary(name: str) -> bool:
    if name.startswith(NEXT):
        return name in VARIES_JS or name == NEXT + "BUILD_ID" or name.endswith((".json", ".rsc", ".html"))
    return name in (NATIVE + "ARCH.node", "axlp_server/bundle/platform.json") or name.endswith((".dist-info/WHEEL", ".dist-info/RECORD"))


def main() -> None:
    arm, x64 = load(sys.argv[1], "arm64"), load(sys.argv[2], "x64")
    bad = [f"한쪽에만 있음: {n}" for n in sorted(set(arm) ^ set(x64))]
    bad += [f"내용이 다름: {n}" for n in sorted(set(arm) & set(x64)) if arm[n] != x64[n] and not may_vary(n)]
    if bad:
        sys.exit("macOS arm64 wheel 이 CI 빌드와 다르다:\n" + "\n".join(bad[:40]))
    print(f"같은 코드 확인: 파일 {len(arm)}개")


if __name__ == "__main__":
    main()
