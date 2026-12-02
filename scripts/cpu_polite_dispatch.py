"""Polite SCHED_IDLE + load-aware guard wrapper for shared independent CPU server dispatch.

Used automatically by White Night City's independent CPU server online dispatch
(`dispatchGlobalManualBatch`) so manual batches never disrupt other lab users,
never trigger SC2 WebSocket IPC startup storms, and never write caches to `/`.

Two modes:
  1. `v17`: Staggered per-arm SCHED_IDLE supervisor reusing
     `hrl_v2.v17_distributed._run_one_v17_arm` verbatim (100% native status.json,
     done.json, .claim.lock, and White Night City telemetry).
  2. `exec`: Generic pre-launch load gate + SCHED_IDLE + `/data`-only cache
     redirection wrapper for v16 / v15 / v14 or any other distributed command.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import resource
import subprocess
import sys
import time

DEFAULT_REPO_ROOT = Path("/data/Share/Student/2020/BaiChunhui/SC2BA-Lab")

# Polite shared-server guardrails (tuned for 256-core / 503 GiB amax)
DEFAULT_MIN_IDLE_CORES = 48.0       # Always preserve >= 48 idle cores
DEFAULT_MAX_LOAD1 = 150.0           # Pause new spawns if 1-min load > 150
DEFAULT_MAX_OTHER_USER_CORES = 80.0 # Yield immediately when other users occupy >= 80 cores
DEFAULT_MIN_FREE_RAM_GIB = 100.0    # Always preserve >= 100 GiB available RAM
DEFAULT_STAGGER_STEP = 4            # Add at most 4 workers per wave
DEFAULT_RAMP_INTERVAL_S = 45.0      # Wait 45s between ramp waves
DEFAULT_SPAWN_PACE_S = 4.0          # Wait 4s between individual SC2 startups
HARD_MAX_WORKERS = 128


def write_atomic(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def build_data_only_env(rt_root: Path, repo_root: Path, base_env: dict[str, str] | None = None) -> dict[str, str]:
    for sub in ("home", "cache", "config", "data", "state", "mpl", "torch", "tmp"):
        (rt_root / sub).mkdir(parents=True, exist_ok=True)
    env = dict(base_env if base_env is not None else os.environ)
    env.update({
        "PYTHONPATH": str(repo_root),
        "SC2PATH": str(repo_root / ".sc2"),
        "CUDA_VISIBLE_DEVICES": "",
        "OMP_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUNBUFFERED": "1",
        "HOME": str(rt_root / "home"),
        "XDG_CACHE_HOME": str(rt_root / "cache"),
        "XDG_CONFIG_HOME": str(rt_root / "config"),
        "XDG_DATA_HOME": str(rt_root / "data"),
        "XDG_STATE_HOME": str(rt_root / "state"),
        "MPLCONFIGDIR": str(rt_root / "mpl"),
        "TORCH_HOME": str(rt_root / "torch"),
        "TMPDIR": str(rt_root / "tmp"),
        "TEMP": str(rt_root / "tmp"),
        "TMP": str(rt_root / "tmp"),
    })
    return env


def sample_host() -> dict:
    def read_stat():
        nums = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
        return sum(nums), nums[3]

    a = read_stat()
    time.sleep(1.0)
    b = read_stat()
    try:
        cores = len(os.sched_getaffinity(0))
    except Exception:
        cores = os.cpu_count() or 1
    idle = cores * (b[1] - a[1]) / max(1, b[0] - a[0])
    load1, load5, load15 = os.getloadavg()
    mem_gib = 0.0
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemAvailable:"):
                mem_gib = int(line.split()[1]) / (1024 * 1024)
                break
    except Exception:
        pass
    me = os.environ.get("USER", "")
    other_cpu_pct = 0.0
    my_cpu_pct = 0.0
    try:
        out = subprocess.check_output(["ps", "-eo", "user:24,pcpu", "--no-headers"], text=True, timeout=10)
        for ln in out.splitlines():
            parts = ln.split()
            if len(parts) == 2:
                u, p = parts[0], float(parts[1])
                if me and (u == me or me.startswith(u.rstrip("+"))):
                    my_cpu_pct += p
                else:
                    other_cpu_pct += p
    except Exception:
        pass
    return {
        "total_cores": cores,
        "idle_cores": round(idle, 1),
        "idle_pct": round(idle / max(1, cores) * 100.0, 1),
        "load1": round(load1, 2),
        "load5": round(load5, 2),
        "load15": round(load15, 2),
        "mem_avail_gib": round(mem_gib, 1),
        "my_cpu_cores": round(my_cpu_pct / 100.0, 1),
        "other_users_cpu_cores": round(other_cpu_pct / 100.0, 1),
    }


def evaluate_guardrails(
    host: dict,
    *,
    min_idle_cores: float,
    max_load1: float,
    max_other_user_cores: float,
    min_free_ram_gib: float,
) -> list[str]:
    reasons: list[str] = []
    if host["idle_cores"] < min_idle_cores:
        reasons.append(f"idle_cores={host['idle_cores']}<{min_idle_cores}")
    if host["load1"] > max_load1:
        reasons.append(f"load1={host['load1']}>{max_load1}")
    if host["other_users_cpu_cores"] >= max_other_user_cores:
        reasons.append(f"other_users={host['other_users_cpu_cores']}>={max_other_user_cores}")
    if host["mem_avail_gib"] < min_free_ram_gib:
        reasons.append(f"mem={host['mem_avail_gib']}G<{min_free_ram_gib}G")
    return reasons


def apply_sched_idle() -> None:
    try:
        os.sched_setscheduler(0, os.SCHED_IDLE, os.sched_param(0))
    except Exception:
        try:
            os.nice(19)
        except Exception:
            pass
    try:
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    except Exception:
        pass


def read_wave_guard_active_keys(out_root: Path) -> set[str]:
    wg_status = out_root / "cpu_supervisor_status.json"
    if not wg_status.is_file():
        return set()
    try:
        if (time.time() - wg_status.stat().st_mtime) > 300:
            return set()
        obj = json.loads(wg_status.read_text(encoding="utf-8"))
        running = obj.get("running") or {}
        alive: set[str] = set()
        for k, info in running.items():
            pid = info.get("pid")
            if isinstance(pid, int) and Path(f"/proc/{pid}").exists():
                alive.add(k)
        return alive
    except Exception:
        return set()


def run_v17_child(args: argparse.Namespace) -> int:
    repo_root = Path(args.repo_root).resolve()
    out_root = Path(args.out_root).resolve()
    sys.path.insert(0, str(repo_root))
    from hrl_v2 import v17_distributed as v17

    manifest = v17._load_or_init_manifest(out_root)
    spec = None
    for g in manifest["groups"]:
        if g["spec"]["arm_key"] == args.child_arm:
            spec = g["spec"]
            break
    if spec is None:
        print(f"[CHILD-ERR] unknown arm_key={args.child_arm}", flush=True)
        return 2
    res = v17._run_one_v17_arm(
        spec,
        out_root=out_root,
        host_id=args.host_id,
        direction=args.direction,
        device="cpu",
        gpu_idx=None,
        wnc_url=args.wnc_url,
        repo_root=repo_root,
        pre_claimed=True,
    )
    print(f"[CHILD-DONE] {args.child_arm} -> {res.get('status')}", flush=True)
    return 0 if res.get("status") in ("completed", "skipped") else 1


def run_v17_guarded(args: argparse.Namespace) -> int:
    if args.child_arm:
        return run_v17_child(args)

    try:
        os.nice(15)
    except Exception:
        pass

    repo_root = Path(args.repo_root).resolve()
    out_root = Path(args.out_root).resolve()
    session = args.session or "v17_cpu_guarded"
    rt_root = out_root / "_runtime" / session
    status_file = out_root / f"cpu_polite_{session}_status.json"
    drain_file = out_root / f"drain_{session}"
    max_workers_file = out_root / f"max_workers_{session}.txt"

    sys.path.insert(0, str(repo_root))
    from hrl_v2 import v17_distributed as v17

    manifest = v17._load_or_init_manifest(out_root)
    full_specs = [g["spec"] for g in manifest["groups"]]
    p01_specs = [sp for sp in full_specs if int(sp.get("priority", 1)) <= 1]
    p0 = [sp for sp in full_specs if int(sp.get("priority", 1)) == 0]
    p1 = [sp for sp in full_specs if int(sp.get("priority", 1)) == 1]
    p2 = [sp for sp in full_specs if int(sp.get("priority", 1)) >= 2]
    ordered_specs = (
        list(reversed(p0)) + list(reversed(p1)) + list(reversed(p2))
        if args.direction == "backward"
        else p0 + p1 + p2
    )

    if args.dry_run:
        gate = v17.compute_priority1_gate(out_root, p01_specs)
        wg_alive = read_wave_guard_active_keys(out_root)
        picks = []
        for sp in ordered_specs:
            prio = int(sp.get("priority", 1))
            if prio >= 2 and not gate["p2_unlocked"]:
                continue
            if sp["arm_key"] in wg_alive:
                continue
            if not v17._is_arm_idle_unclaimed(out_root, sp, args.host_id):
                continue
            picks.append(sp)
            if args.max_arms > 0 and len(picks) >= args.max_arms:
                break
        host = sample_host()
        reasons = evaluate_guardrails(
            host,
            min_idle_cores=args.min_idle_cores,
            max_load1=args.max_load1,
            max_other_user_cores=args.max_other_user_cores,
            min_free_ram_gib=args.min_free_ram_gib,
        )
        print(json.dumps({
            "mode": "v17",
            "dry_run": True,
            "session": session,
            "direction": args.direction,
            "requested_max_arms": args.max_arms,
            "requested_max_workers": args.max_workers,
            "selected_count": len(picks),
            "wave_guard_alive_skipped": len(wg_alive),
            "throttled_now": bool(reasons),
            "throttle_reasons": reasons,
            "host": host,
            "first_5": [sp["arm_key"] for sp in picks[:5]],
        }, ensure_ascii=False, indent=2))
        return 0

    max_workers_file.parent.mkdir(parents=True, exist_ok=True)
    if not max_workers_file.is_file():
        max_workers_file.write_text(f"{args.max_workers}\n", encoding="utf-8")

    def read_max_w() -> int:
        if max_workers_file.is_file():
            try:
                v = int(max_workers_file.read_text(encoding="utf-8").strip())
                return max(0, min(HARD_MAX_WORKERS, v))
            except Exception:
                pass
        return max(1, min(HARD_MAX_WORKERS, args.max_workers))

    active: dict[str, dict] = {}
    dispatched = 0
    completed = 0
    failures: dict[str, int] = {}
    wave_cap = args.stagger_step
    last_ramp_t = 0.0
    last_wait_log_t = 0.0

    print(
        f"[POLITE-START v17] session={session} host={args.host_id} dir={args.direction} "
        f"max_arms={args.max_arms or 'ALL'} max_workers={args.max_workers} "
        f"guardrails=(idle>={args.min_idle_cores}, load1<={args.max_load1}, "
        f"other<{args.max_other_user_cores}, ram>={args.min_free_ram_gib}G)",
        flush=True,
    )

    while True:
        now = time.time()
        for ak in list(active.keys()):
            info = active[ak]
            rc = info["proc"].poll()
            if rc is not None:
                try:
                    info["log_f"].close()
                except Exception:
                    pass
                ad = v17._arm_dir(out_root, info["spec"])
                if rc == 0 and (ad / "done.json").is_file():
                    completed += 1
                    print(f"[DONE] {ak} (completed={completed}/{dispatched}/{args.max_arms or 'ALL'})", flush=True)
                else:
                    failures[ak] = rc
                    print(f"[FAIL] {ak} rc={rc} (failures={len(failures)})", flush=True)
                active.pop(ak, None)

        host = sample_host()
        max_w = read_max_w()
        drain = drain_file.exists()
        reasons = evaluate_guardrails(
            host,
            min_idle_cores=args.min_idle_cores,
            max_load1=args.max_load1,
            max_other_user_cores=args.max_other_user_cores,
            min_free_ram_gib=args.min_free_ram_gib,
        )
        if drain:
            reasons.insert(0, "drain_file")
        if len(failures) >= 5 and completed == 0:
            reasons.append(f"early_failures={len(failures)}")
        throttled = bool(reasons)

        if throttled:
            wave_cap = max(args.stagger_step, len(active))
            if (now - last_wait_log_t) >= 120.0:
                print(
                    f"[LOAD-WAIT] session={session} active={len(active)} "
                    f"dispatched={dispatched}/{args.max_arms or 'ALL'} reasons={'; '.join(reasons)}",
                    flush=True,
                )
                last_wait_log_t = now
        else:
            if last_ramp_t == 0.0:
                last_ramp_t = now
            elif wave_cap < max_w and (now - last_ramp_t) >= args.ramp_interval_s:
                wave_cap = min(max_w, wave_cap + args.stagger_step)
                last_ramp_t = now
                print(
                    f"[RAMP] session={session} wave_cap -> {wave_cap} "
                    f"(max={max_w}, idle={host['idle_cores']}, load1={host['load1']})",
                    flush=True,
                )

        gate = v17.compute_priority1_gate(out_root, p01_specs)
        wg_alive = read_wave_guard_active_keys(out_root)
        remaining_budget = (max(0, args.max_arms - dispatched)) if args.max_arms > 0 else 999999

        if not throttled and remaining_budget > 0 and len(active) < min(wave_cap, max_w):
            headroom_slots = max(1, int((host["idle_cores"] - args.min_idle_cores) // 1.2) + 1)
            to_start = min(args.stagger_step, min(wave_cap, max_w) - len(active), remaining_budget, headroom_slots)
            started_now = 0
            for sp in ordered_specs:
                if started_now >= to_start:
                    break
                ak = sp["arm_key"]
                if ak in active or ak in failures or ak in wg_alive:
                    continue
                prio = int(sp.get("priority", 1))
                if prio >= 2 and not gate["p2_unlocked"]:
                    continue
                if not v17._is_arm_idle_unclaimed(out_root, sp, args.host_id):
                    continue
                ad = v17._arm_dir(out_root, sp)
                if not v17._try_claim_arm(ad, args.host_id):
                    continue
                env = build_data_only_env(rt_root, repo_root)
                cmd = [
                    str(repo_root / ".venv/bin/python"),
                    "-B",
                    str(Path(__file__).resolve()),
                    "v17",
                    "--repo-root", str(repo_root),
                    "--out-root", str(out_root),
                    "--host-id", args.host_id,
                    "--direction", args.direction,
                    "--wnc-url", args.wnc_url,
                    "--child-arm", ak,
                ]
                ad.mkdir(parents=True, exist_ok=True)
                log_f = (ad / f"worker_{session}.log").open("ab")
                proc = subprocess.Popen(
                    cmd,
                    cwd=str(repo_root),
                    env=env,
                    stdout=log_f,
                    stderr=subprocess.STDOUT,
                    preexec_fn=apply_sched_idle,
                    start_new_session=True,
                )
                active[ak] = {"proc": proc, "log_f": log_f, "spec": sp, "started": time.time()}
                dispatched += 1
                started_now += 1
                print(
                    f"[START] {ak} pid={proc.pid} "
                    f"(active={len(active)}/{min(wave_cap, max_w)}, dispatched={dispatched}/{args.max_arms or 'ALL'})",
                    flush=True,
                )
                if started_now < to_start:
                    time.sleep(args.spawn_pace_s)

        write_atomic(status_file, {
            "updated_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "session": session,
            "supervisor_pid": os.getpid(),
            "direction": args.direction,
            "requested_max_arms": args.max_arms,
            "dispatched": dispatched,
            "completed": completed,
            "active_count": len(active),
            "wave_cap": wave_cap,
            "max_workers_cap": max_w,
            "throttled": throttled,
            "throttle_reasons": reasons,
            "wave_guard_alive_count": len(wg_alive),
            "host": host,
            "failures": failures,
            "active_arms": {
                k: {"pid": v["proc"].pid, "uptime_min": round((now - v["started"]) / 60.0, 1)}
                for k, v in active.items()
            },
        })

        budget_done = (args.max_arms > 0 and dispatched >= args.max_arms)
        if (drain or budget_done) and not active:
            print(
                f"[POLITE-FINISH v17] session={session} dispatched={dispatched} "
                f"completed={completed} failures={len(failures)}",
                flush=True,
            )
            return 0
        time.sleep(25)


def run_exec_guarded(args: argparse.Namespace) -> int:
    target_cmd = list(args.cmd)
    if target_cmd and target_cmd[0] == "--":
        target_cmd = target_cmd[1:]
    if not target_cmd:
        print("[POLITE-ERR] exec mode requires a target command after --", flush=True)
        return 2

    repo_root = Path(args.repo_root).resolve()
    out_root = Path(args.out_root).resolve()
    session = args.session or "cpu_exec_guarded"
    rt_root = out_root / "_runtime" / session
    status_file = out_root / f"cpu_polite_{session}_status.json"
    env = build_data_only_env(rt_root, repo_root)

    if args.dry_run:
        host = sample_host()
        reasons = evaluate_guardrails(
            host,
            min_idle_cores=args.min_idle_cores,
            max_load1=args.max_load1,
            max_other_user_cores=args.max_other_user_cores,
            min_free_ram_gib=args.min_free_ram_gib,
        )
        print(json.dumps({
            "mode": "exec",
            "dry_run": True,
            "session": session,
            "target_cmd": target_cmd,
            "throttled_now": bool(reasons),
            "throttle_reasons": reasons,
            "host": host,
        }, ensure_ascii=False, indent=2))
        return 0

    print(
        f"[POLITE-START exec] session={session} guardrails=(idle>={args.min_idle_cores}, "
        f"load1<={args.max_load1}, other<{args.max_other_user_cores}, ram>={args.min_free_ram_gib}G)",
        flush=True,
    )
    last_log_t = 0.0
    while True:
        host = sample_host()
        reasons = evaluate_guardrails(
            host,
            min_idle_cores=args.min_idle_cores,
            max_load1=args.max_load1,
            max_other_user_cores=args.max_other_user_cores,
            min_free_ram_gib=args.min_free_ram_gib,
        )
        write_atomic(status_file, {
            "updated_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "session": session,
            "mode": "exec",
            "pid": os.getpid(),
            "throttled": bool(reasons),
            "throttle_reasons": reasons,
            "host": host,
            "target_cmd": target_cmd,
        })
        if not reasons:
            break
        now = time.time()
        if (now - last_log_t) >= 120.0:
            print(f"[LOAD-WAIT] session={session} reasons={'; '.join(reasons)}", flush=True)
            last_log_t = now
        time.sleep(25)

    print(f"[POLITE-EXEC] session={session} host clear -> applying SCHED_IDLE and launching target", flush=True)
    apply_sched_idle()
    os.chdir(str(repo_root))
    os.execvpe(target_cmd[0], target_cmd, env)
    return 0


def add_common_guard_flags(p: argparse.ArgumentParser) -> None:
    p.add_argument("--repo-root", default=str(DEFAULT_REPO_ROOT))
    p.add_argument("--out-root", required=True)
    p.add_argument("--session", default="")
    p.add_argument("--min-idle-cores", type=float, default=DEFAULT_MIN_IDLE_CORES)
    p.add_argument("--max-load1", type=float, default=DEFAULT_MAX_LOAD1)
    p.add_argument("--max-other-user-cores", type=float, default=DEFAULT_MAX_OTHER_USER_CORES)
    p.add_argument("--min-free-ram-gib", type=float, default=DEFAULT_MIN_FREE_RAM_GIB)
    p.add_argument("--dry-run", action="store_true")


def main() -> int:
    ap = argparse.ArgumentParser(description="Polite SCHED_IDLE + load-aware CPU server dispatcher")
    sub = ap.add_subparsers(dest="mode", required=True)

    p_v17 = sub.add_parser("v17", help="Load-guarded staggered SCHED_IDLE v17 runner")
    add_common_guard_flags(p_v17)
    p_v17.add_argument("--max-arms", type=int, default=0)
    p_v17.add_argument("--max-workers", type=int, default=64)
    p_v17.add_argument("--direction", default="backward", choices=("forward", "backward"))
    p_v17.add_argument("--host-id", default="cpu-server")
    p_v17.add_argument("--wnc-url", default="")
    p_v17.add_argument("--stagger-step", type=int, default=DEFAULT_STAGGER_STEP)
    p_v17.add_argument("--ramp-interval-s", type=float, default=DEFAULT_RAMP_INTERVAL_S)
    p_v17.add_argument("--spawn-pace-s", type=float, default=DEFAULT_SPAWN_PACE_S)
    p_v17.add_argument("--child-arm", default="")

    p_exec = sub.add_parser("exec", help="Pre-launch load gate + SCHED_IDLE exec wrapper")
    add_common_guard_flags(p_exec)
    p_exec.add_argument("cmd", nargs=argparse.REMAINDER)

    args = ap.parse_args()
    if args.mode == "v17":
        return run_v17_guarded(args)
    return run_exec_guarded(args)


if __name__ == "__main__":
    sys.exit(main())
