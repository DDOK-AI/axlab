# AXLAB 실습 칸(iframe)용 JupyterLab 설정.
#
# LMS 는 방 설정에 커스텀 이미지(labImage)가 지정되면 부팅 스크립트를 씌우지 않는다.
# 따라서 아래 항목(오리진·CSP·토큰)은 이미지가 스스로 갖고 있어야 한다. 없으면 이렇게 깨진다:
#   allow_origin 없음      → 크로스오리진 차단
#   frame-ancestors 없음   → iframe 자체가 안 뜸
#   쿠키 인증 사용         → 화면은 뜨는데 커널/터미널 WebSocket 만 403
import os
import re
import sys


def _warn(msg):
    print(f"[lms-jupyter-config] {msg}", file=sys.stderr, flush=True)


# LMS 도메인은 이미지에 박지 않고 env 로만 받는다. LMS 가 RunPod 파드 생성 시 LMS_ORIGIN 을 주입한다.
# 형식이 아니면(경로·공백·와일드카드 등) 정규식과 CSP 에 넣지 않고 버린다.
_ORIGIN_RE = re.compile(r"https?://[A-Za-z0-9.-]+(:\d+)?")
_raw_lms = os.environ.get("LMS_ORIGIN", "").strip().rstrip("/")
if _raw_lms and not _ORIGIN_RE.fullmatch(_raw_lms):
    _warn(f"invalid LMS_ORIGIN ignored: {_raw_lms!r}")
    LMS_ORIGIN = ""
else:
    LMS_ORIGIN = _raw_lms

c.ServerApp.ip = "0.0.0.0"
c.ServerApp.port = int(os.environ.get("JUPYTER_PORT", "8888"))
c.ServerApp.open_browser = False
c.ServerApp.allow_root = True
c.ServerApp.allow_remote_access = True

# 토큰은 env 가 있을 때만 쓰고, 없으면 빈 토큰(인증 없음)이다.
# 쿠키 인증이 없으면 iframe 의 SameSite 문제가 생길 여지가 없어 WebSocket 403 을 막는다.
_token = os.environ.get("JUPYTER_TOKEN", "")
c.ServerApp.token = _token
c.ServerApp.password = ""
c.IdentityProvider.token = _token

# 허용 Origin. jupyter_server 는 allow_origin 이 비어 있을 때만 allow_origin_pat 을 본다.
# iframe 안의 JupyterLab 이 보내는 Origin 은 LMS 가 아니라 "파드 자신"이다.
#   RUNPOD_POD_ID 가 있으면(RunPod 파드): 이 파드의 정확한 오리진 하나만 허용한다.
#   없으면(로컬 등): RunPod 프록시 호스트 전체 패턴으로 넓게 허용한다.
# 어느 쪽이든 LMS_ORIGIN(검증 통과분)은 추가로 허용한다.
_pod_id = os.environ.get("RUNPOD_POD_ID", "").strip()
_port = os.environ.get("JUPYTER_PORT", "8888")
_origin_alts = []
if _pod_id:
    _origin_alts.append(re.escape(f"https://{_pod_id}-{_port}.proxy.runpod.net"))
    _mode = f"pod-exact ({_pod_id}-{_port})"
else:
    _origin_alts.append(r"https://[A-Za-z0-9_-]+-\d+\.proxy\.runpod\.net")
    _mode = "generic-runpod"
if LMS_ORIGIN:
    _origin_alts.append(re.escape(LMS_ORIGIN))
c.ServerApp.allow_origin_pat = "^(" + "|".join(_origin_alts) + r")\Z"
_warn(f"allow_origin mode: {_mode}; LMS_ORIGIN {'allowed' if LMS_ORIGIN else 'unset'}")

c.ServerApp.trust_xheaders = True
# 쿠키 기반 XSRF 검사를 끈다. 토큰이 없으므로 iframe 의 쿠키 문제를 되살리지 않기 위함이다.
# 교차 오리진 차단은 위 allow_origin_pat 이 맡는다.
c.ServerApp.disable_check_xsrf = True

# CSP frame-ancestors: LMS_ORIGIN 이 없거나 형식이 틀리면 'self' 만 허용한다.
_frame_sources = ["'self'"] + ([LMS_ORIGIN] if LMS_ORIGIN else [])
c.ServerApp.tornado_settings = {
    "headers": {"Content-Security-Policy": "frame-ancestors " + " ".join(_frame_sources)}
}

# RunPod 은 호스트 기반 프록시라 루트에서 뜬다. k3s 스폰너는 경로 기반이라 JUPYTER_BASE_URL 을 준다.
_base_url = os.environ.get("JUPYTER_BASE_URL", "")
if _base_url:
    c.ServerApp.base_url = _base_url

# 작업 디렉터리(root_dir)는 CMD 의 --ServerApp.root_dir=/workspace 가 정한다. 여기서는 다시 정하지 않는다.

# 숨김 파일 접근 허용. 부팅 진단 파일(.boot-diag.txt)을 contents API 로 회수하기 위함이다.
c.ContentsManager.allow_hidden = True
