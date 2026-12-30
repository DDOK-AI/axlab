"""자원 보고(stats 프레임) — cpu%·메모리·디스크·GPU(nvidia-smi 가 있으면)·IDE 상태.

값을 반올림해 잔떨림을 없애고, 바뀌었을 때만 보낸다(최대 30초 간격은 터널 쪽 루프가 정한다).
"""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path
from typing import Any

import psutil

NVIDIA_SMI_TIMEOUT = 5.0
MAX_GPUS = 8  # server 가 화면에 쓰는 수 — stats 프레임을 작게(MAX_STATS_BYTES)
MB = 1024 * 1024

psutil.cpu_percent(interval=None)  # 첫 호출은 기준점만 잡고 0 을 돌려준다 — 미리 한 번


async def gpu_stats() -> list[dict[str, int]] | None:
    """nvidia-smi 가 있으면 GPU 별 사용률·메모리(MB). 없거나 실패하면 None."""
    exe = shutil.which("nvidia-smi")
    if not exe:
        return None
    try:
        proc = await asyncio.create_subprocess_exec(
            exe,
            "--query-gpu=utilization.gpu,memory.used,memory.total",
            "--format=csv,noheader,nounits",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), NVIDIA_SMI_TIMEOUT)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return None
    except OSError:
        return None
    if proc.returncode != 0:
        return None
    return parse_nvidia_smi(out.decode("utf-8", "replace"))


def parse_nvidia_smi(text: str) -> list[dict[str, int]] | None:
    gpus = []
    for line in text.strip().splitlines():
        parts = [x.strip() for x in line.split(",")]
        if len(parts) != 3:
            continue
        try:
            util, used, total = (int(float(x)) for x in parts)
        except ValueError:
            continue
        gpus.append({"util": util, "memUsedMb": used, "memTotalMb": total})
    return gpus or None


def system_stats(disk_path: Path | None = None) -> dict[str, Any]:
    vm = psutil.virtual_memory()
    du = psutil.disk_usage(str(disk_path or Path.home()))
    return {
        "cpu": round(psutil.cpu_percent(interval=None)),
        "memUsedMb": vm.used // MB,
        "memTotalMb": vm.total // MB,
        "memPct": round(vm.percent),
        "diskFreeMb": du.free // MB,
        "diskPct": round(du.percent),
    }


async def sample(ide_status: str) -> dict[str, Any]:
    s = system_stats()
    gpu = await gpu_stats()
    if gpu is not None:
        s["gpu"] = gpu[:MAX_GPUS]
    s["ide"] = ide_status
    return s


def changed(prev: dict[str, Any] | None, cur: dict[str, Any]) -> bool:
    """보낼 만큼 바뀌었는가 — 메모리·디스크 MB 의 작은 출렁임(1% 미만)은 무시, 빠진 키는 바뀜"""
    if prev is None:
        return True
    if prev.keys() - cur.keys():
        return True  # 빠진 값(실습 기능 꺼짐·사람 바뀜으로 practice·materials 가 없어짐) — 대시보드에 남지 않게
    for k, v in cur.items():
        if k in ("memUsedMb", "diskFreeMb"):
            continue
        if prev.get(k) != v:
            return True
    return False
