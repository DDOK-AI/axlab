"""교육생 PC client — 자리 등록·터널·로컬 IDE 중계 (`axlab client join <서버주소>`).

모듈: protocol(터널 규약, server 와 골든 픽스처 공유) · config(설정·서버 주소) · register(server API) ·
tunnel·mux(연결 유지·흐름 제어) · localproxy(로컬 IDE 중계) · seat(착석 → IDE 전환) · workspace(사람별 작업 폴더) ·
ide_base·ide_guard(IDE 프로세스·경비) · ide_jupyter·ide_vscode·ide_codeserver(어댑터) · stats(자원 보고) · cli(명령).
"""
