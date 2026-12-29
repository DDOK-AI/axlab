"""IDE 테스트 공용 — 가짜 IDE 어댑터(실제 자식 프로세스), 착석 프레임, 기다리기."""

from __future__ import annotations

import asyncio
import hashlib
import stat
import sys
from pathlib import Path
from typing import Optional

import psutil

from axlab.client.ide_base import ProcessIde, free_port, new_token
from axlab.client.localproxy import IdeTarget

FAKE = Path(__file__).with_name("fake_ide.py")


def seat(name: str, course: str = "course1") -> dict[str, str]:
    h = lambda s: hashlib.sha256(s.encode()).hexdigest()[:16]  # noqa: E731
    return {"userId": name, "courseId": course, "userSlug": "u-" + h("user:" + name), "courseSlug": "c-" + h("course:" + course)}


class FakeIde(ProcessIde):
    """header(Jupyter 꼴) 가짜 IDE — tag 로 이 테스트가 띄운 프로세스만 센다"""

    name = "fake"

    def __init__(self, tag: str, env: Optional[dict[str, str]] = None):
        super().__init__()
        self.tag = tag
        self.env = env or {}
        self.start_timeout = 15

    def prepare(self, workdir, base_path, lab_origin, secret_dir):
        token = new_token()
        port = free_port()
        cmd = [sys.executable, str(FAKE), "header", "--port", str(port), "--base", base_path, "--token", token, "--tag", self.tag]
        return cmd, IdeTarget(port, {"Authorization": f"token {token}"}, secrets=(token,)), dict(self.env)

    def ready_path(self, base_path: str) -> str:
        return base_path + "files"


def tagged(tag: str) -> list[psutil.Process]:
    """tag 를 명령줄에 가진 살아 있는 가짜 IDE(경비 제외)"""
    out = []
    for p in psutil.process_iter(["cmdline"]):  # status 는 맞는 것만 — Windows 는 프로세스마다 느려 이벤트 루프를 수 초씩 막는다
        try:
            cmd = p.info["cmdline"] or []
            if tag in cmd and "axlab.client.ide_guard" not in cmd and p.status() != psutil.STATUS_ZOMBIE:
                out.append(p)
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    # Windows 가상 환경의 python.exe 는 기본 인터프리터를 자식으로 띄우는 런처라 같은 명령줄이 둘(부모·자식) — IDE 하나로 센다
    pids = {p.pid for p in out}
    kept = []
    for p in out:
        try:
            if p.ppid() not in pids:
                kept.append(p)
        except psutil.NoSuchProcess:
            pass
    return kept


def alive(pid: Optional[int]) -> bool:
    if pid is None:
        return False
    try:
        return psutil.Process(pid).status() != psutil.STATUS_ZOMBIE
    except psutil.NoSuchProcess:
        return False


async def until(pred, timeout: float = 15.0, step: float = 0.05):
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while True:
        v = pred()
        if v:
            return v
        if loop.time() > end:
            raise AssertionError("timed out waiting")
        await asyncio.sleep(step)


def shim(dir_: Path, name: str, mode: str) -> Path:
    """PATH 에 둘 가짜 실행 파일(`code`·`code-server`) — fake_ide.py <mode> 로 넘긴다(POSIX)"""
    path = dir_ / name
    path.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{FAKE}" {mode} "$@"\n', encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path
