#!/usr/bin/env python3
"""Safe, TTL-bounded GPU reservation (hold) & atomic pre-launch handoff utility.

Designed for shared multi-GPU research servers:
- Verifies target GPU is genuinely idle before holding (no compute apps, <500 MiB used, <=10% util).
- Allocates only a modest configurable VRAM placeholder with zero compute spinning.
- Enforces an automatic TTL timeout (default 60 min) so forgotten holds NEVER turn into zombie locks.
- Records ownership metadata (`owner="wnc-gpu-hold"`, pid, start_ticks, expires_at) in a state dir.
- Provides `release` and `handoff` so an experiment launcher atomically frees our own hold right
  before binding `CUDA_VISIBLE_DEVICES=<gpu>` without touching any other user's processes.
"""
from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

OWNER_TAG = "wnc-gpu-hold"
DEFAULT_STATE_DIR = Path(
    os.environ.get("WNC_GPU_HOLD_DIR")
    or (Path(__file__).resolve().parent / ".wnc_gpu_holds")
)


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso_now() -> str:
    return utc_now().isoformat()


def proc_start_ticks(pid: int) -> str | None:
    if os.name != "posix" or not pid:
        return None
    try:
        fields = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8").rsplit(")", 1)[1].split()
        if fields[0] == "Z":
            return None
        boot = Path("/proc/sys/kernel/random/boot_id").read_text(encoding="utf-8").strip()
        return f"{boot}:{fields[19]}"
    except (OSError, IndexError):
        return None


def is_pid_alive(pid: int, expected_ticks: str | None = None) -> bool:
    if not pid or pid <= 0:
        return False
    if os.name == "posix":
        cur = proc_start_ticks(pid)
        if cur is None:
            return False
        if expected_ticks and cur != expected_ticks:
            return False
        return True
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def query_gpus() -> list[dict]:
    stats = subprocess.run(
        ["nvidia-smi", "--query-gpu=index,uuid,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
        check=True,
        capture_output=True,
        text=True,
        timeout=8,
    ).stdout
    apps_raw = subprocess.run(
        ["nvidia-smi", "--query-compute-apps=gpu_uuid,pid,used_memory", "--format=csv,noheader,nounits"],
        check=True,
        capture_output=True,
        text=True,
        timeout=8,
    ).stdout
    apps_by_uuid: dict[str, list[dict]] = {}
    for line in apps_raw.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) >= 3 and parts[0].startswith("GPU-"):
            try:
                apps_by_uuid.setdefault(parts[0], []).append({"pid": int(parts[1]), "used_mib": int(float(parts[2]))})
            except ValueError:
                pass
    out = []
    for line in stats.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 5:
            continue
        idx, uuid, util, used, total = int(parts[0]), parts[1], float(parts[2]), int(float(parts[3])), int(float(parts[4]))
        apps = apps_by_uuid.get(uuid, [])
        idle = (len(apps) == 0) and (used < 500) and (util <= 10.0)
        out.append({"index": idx, "uuid": uuid, "utilization": util, "used_mib": used, "total_mib": total, "apps": apps, "idle": idle})
    return out


def meta_path(state_dir: Path, gpu: int) -> Path:
    return state_dir / f"gpu_{gpu}.json"


def read_meta(state_dir: Path, gpu: int) -> dict | None:
    p = meta_path(state_dir, gpu)
    if not p.exists():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def cleanup_stale(state_dir: Path, gpu: int) -> dict | None:
    meta = read_meta(state_dir, gpu)
    if not meta:
        return None
    if not is_pid_alive(int(meta.get("pid") or 0), meta.get("start_ticks")):
        try:
            meta_path(state_dir, gpu).unlink()
        except OSError:
            pass
        return None
    return meta


def cmd_daemon(args):
    """Internal foreground worker that actually holds VRAM until SIGTERM or TTL expiry."""
    os.environ["CUDA_VISIBLE_DEVICES"] = str(args.gpu)
    stop_flag = {"stop": False}

    def handle_sig(_signum, _frame):
        stop_flag["stop"] = True

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)

    buf = None
    backend = "torch"
    try:
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("CUDA unavailable in PyTorch")
        n_bytes = max(64, int(args.mem_mb)) * 1024 * 1024
        buf = torch.empty(n_bytes // 4, dtype=torch.float32, device="cuda:0")
        torch.cuda.synchronize()
    except Exception as exc:
        print(f"[gpu_hold] CUDA allocation failed on GPU {args.gpu}: {exc}", file=sys.stderr)
        sys.exit(2)

    state_dir = Path(args.state_dir)
    state_dir.mkdir(parents=True, exist_ok=True)
    started = utc_now()
    expires = started + timedelta(minutes=max(1, int(args.ttl_min)))
    meta = {
        "owner": OWNER_TAG,
        "gpu": int(args.gpu),
        "pid": os.getpid(),
        "start_ticks": proc_start_ticks(os.getpid()),
        "mem_mb": int(args.mem_mb),
        "ttl_min": int(args.ttl_min),
        "backend": backend,
        "started_at": started.isoformat(),
        "expires_at": expires.isoformat(),
        "note": args.note or "",
    }
    meta_path(state_dir, args.gpu).write_text(json.dumps(meta, indent=2), encoding="utf-8")

    try:
        while not stop_flag["stop"] and utc_now() < expires:
            time.sleep(1.0)
    finally:
        del buf
        try:
            import torch

            torch.cuda.empty_cache()
        except Exception:
            pass
        cur = read_meta(state_dir, args.gpu)
        if cur and cur.get("pid") == os.getpid():
            try:
                meta_path(state_dir, args.gpu).unlink()
            except OSError:
                pass


def cmd_hold(args):
    state_dir = Path(args.state_dir)
    state_dir.mkdir(parents=True, exist_ok=True)
    existing = cleanup_stale(state_dir, args.gpu)
    if existing:
        print(json.dumps({"ok": True, "already_held": True, "hold": existing}, ensure_ascii=False))
        return

    gpus = query_gpus()
    target = next((g for g in gpus if g["index"] == args.gpu), None)
    if not target:
        print(json.dumps({"ok": False, "error": f"GPU {args.gpu} not found"}, ensure_ascii=False))
        sys.exit(1)
    if not target["idle"]:
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": f"GPU {args.gpu} is not idle (util={target['utilization']}%, used={target['used_mib']} MiB, apps={len(target['apps'])})",
                    "gpu": target,
                },
                ensure_ascii=False,
            )
        )
        sys.exit(1)

    log_file = state_dir / f"gpu_{args.gpu}.log"
    cmd = [
        sys.executable,
        "-u",
        str(Path(__file__).resolve()),
        "--state-dir",
        str(state_dir),
        "_daemon",
        "--gpu",
        str(args.gpu),
        "--ttl-min",
        str(args.ttl_min),
        "--mem-mb",
        str(args.mem_mb),
        "--note",
        args.note or "",
    ]
    with log_file.open("ab") as log_out:
        subprocess.Popen(
            cmd,
            start_new_session=(os.name == "posix"),
            stdin=subprocess.DEVNULL,
            stdout=log_out,
            stderr=subprocess.STDOUT,
        )

    deadline = time.time() + 12.0
    while time.time() < deadline:
        meta = cleanup_stale(state_dir, args.gpu)
        if meta:
            print(json.dumps({"ok": True, "hold": meta}, ensure_ascii=False))
            return
        time.sleep(0.3)

    tail = log_file.read_text(encoding="utf-8", errors="replace")[-600:] if log_file.exists() else ""
    print(json.dumps({"ok": False, "error": f"GPU hold daemon did not become ready: {tail}"}, ensure_ascii=False))
    sys.exit(1)


def cmd_release(args):
    state_dir = Path(args.state_dir)
    meta = cleanup_stale(state_dir, args.gpu)
    if not meta:
        print(json.dumps({"ok": True, "released": False, "message": f"No active {OWNER_TAG} hold on GPU {args.gpu}"}, ensure_ascii=False))
        return
    if meta.get("owner") != OWNER_TAG:
        print(json.dumps({"ok": False, "error": "Refusing to terminate non-owned process"}, ensure_ascii=False))
        sys.exit(1)
    pid = int(meta["pid"])
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass
    deadline = time.time() + 10.0
    while time.time() < deadline and is_pid_alive(pid, meta.get("start_ticks")):
        time.sleep(0.2)
    if is_pid_alive(pid, meta.get("start_ticks")):
        print(json.dumps({"ok": False, "released": False, "pid": pid,
                          "error": "Owned GPU hold is still running after SIGTERM"}, ensure_ascii=False))
        sys.exit(1)
    try:
        current = read_meta(state_dir, args.gpu)
        if current and current.get("pid") == pid and current.get("start_ticks") == meta.get("start_ticks"):
            meta_path(state_dir, args.gpu).unlink()
    except OSError:
        pass
    # Confirm GPU is now idle again
    gpus = query_gpus()
    target = next((g for g in gpus if g["index"] == args.gpu), None)
    idle = bool(target and target["idle"])
    result = {"ok": idle, "released": True, "pid": pid, "gpu": target}
    if not idle:
        result["error"] = "GPU is not idle after releasing our hold"
    print(json.dumps(result, ensure_ascii=False))
    if not idle:
        sys.exit(1)


def cmd_status(args):
    state_dir = Path(args.state_dir)
    gpus = query_gpus()
    holds = {}
    if state_dir.exists():
        for p in sorted(state_dir.glob("gpu_*.json")):
            try:
                idx = int(p.stem.split("_")[1])
            except (IndexError, ValueError):
                continue
            meta = cleanup_stale(state_dir, idx)
            if meta:
                holds[str(idx)] = meta
    print(json.dumps({"ok": True, "observed_at": iso_now(), "gpus": gpus, "holds": holds}, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser(description="Safe TTL-bounded GPU reservation & pre-launch handoff helper.")
    ap.add_argument("--state-dir", default=str(DEFAULT_STATE_DIR))
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_hold = sub.add_parser("hold", help="Hold an idle GPU with automatic TTL release.")
    p_hold.add_argument("--gpu", type=int, required=True)
    p_hold.add_argument("--ttl-min", type=int, default=60)
    p_hold.add_argument("--mem-mb", type=int, default=1024)
    p_hold.add_argument("--note", default="")
    p_hold.set_defaults(func=cmd_hold)

    p_rel = sub.add_parser("release", help="Release our active hold on a GPU before launching a job.")
    p_rel.add_argument("--gpu", type=int, required=True)
    p_rel.set_defaults(func=cmd_release)

    p_st = sub.add_parser("status", help="List GPU readings and active self-owned holds.")
    p_st.set_defaults(func=cmd_status)

    p_dm = sub.add_parser("_daemon")
    p_dm.add_argument("--gpu", type=int, required=True)
    p_dm.add_argument("--ttl-min", type=int, default=60)
    p_dm.add_argument("--mem-mb", type=int, default=1024)
    p_dm.add_argument("--note", default="")
    p_dm.set_defaults(func=cmd_daemon)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
