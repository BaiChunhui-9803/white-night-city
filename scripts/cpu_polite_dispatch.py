"""Polite SCHED_IDLE + rolling-window tiered dynamic guard wrapper for shared CPU server dispatch.

Used automatically by White Night City's independent CPU server online dispatch
(`dispatchGlobalManualBatch`) so manual batches scale up smoothly when the server
has been relaxed/balanced over a recent rolling window, step down gracefully under
moderate pressure, and pause new spawns (without killing running workers) only when
sustained congestion or hard emergency limits are hit.

Rolling-Window Dynamic Tiers (evaluated across recent samples persisted on disk):
  - relaxed   (宽松 · 大规模): avg busy < 45%, load_ratio < 0.50, other < 45c, min RAM >= 120G
                -> 100% worker cap (up to 160), fast ramp (8/wave, 25s), generous headroom
  - balanced  (均衡 · 中等规模): avg busy < 72%, load_ratio < 0.80, other < 105c, min RAM >= 72G
                -> 70% worker cap, steady ramp (4/wave, 35s)
  - cautious  (偏紧 · 小规模): avg busy < 85%, load_ratio < 0.90, other < 150c, min RAM >= 56G
                -> 40% worker cap, cautious ramp (2/wave, 55s)
  - throttled (拥挤限流 · 暂停新增): sustained high pressure OR hard emergency floor tripped
                -> 0 new spawns while preserving all active workers

Two modes:
  1. `v17`: Staggered per-arm SCHED_IDLE supervisor reusing
     `hrl_v2.v17_distributed._run_one_v17_arm` verbatim (100% native status.json,
     done.json, .claim.lock, and White Night City telemetry).
  2. `exec`: Generic pre-launch rolling-window load gate + SCHED_IDLE + `/data`-only
     cache redirection wrapper for v16 / v15 / v14 / v21 or any distributed command.
"""
from __future__ import annotations

import argparse
from collections import deque
import json
import math
import os
from pathlib import Path
try:
    import resource
except ImportError:  # pragma: no cover - Windows unit tests
    resource = None  # type: ignore[assignment]
import subprocess
import sys
import time

DEFAULT_REPO_ROOT = Path("/data/Share/Student/2020/BaiChunhui/SC2BA-Lab")

# Relaxed hard emergency floor (tuned for 256-core / 503 GiB amax)
DEFAULT_MIN_IDLE_CORES = 20.0         # Hard emergency floor: always keep >= 20 idle cores
DEFAULT_MAX_LOAD1 = 230.0             # Hard emergency floor: ~0.90x on 256-core host
DEFAULT_MAX_OTHER_USER_CORES = 165.0  # Hard emergency yield when other users occupy >= 165 cores
DEFAULT_MIN_FREE_RAM_GIB = 48.0       # Hard emergency floor: always keep >= 48 GiB available RAM
DEFAULT_STAGGER_STEP = 6              # Base wave size (auto-scaled 8/4/2 by rolling tier)
DEFAULT_RAMP_INTERVAL_S = 35.0        # Base ramp cadence (auto-scaled 25s/35s/55s by tier)
DEFAULT_SPAWN_PACE_S = 3.0            # Base spacing between SC2 startups (auto-scaled 2.5/3.0/4.5s)
DEFAULT_GUARD_WINDOW = 10             # Rolling window sample count (~4 min at 25s loop)
WINDOW_MAX_AGE_S = 1800.0             # Reuse persisted host samples up to 30 min old
HARD_MAX_WORKERS = 160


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
    idle_pct = round(idle / max(1, cores) * 100.0, 1)
    return {
        "ts": round(time.time(), 1),
        "total_cores": cores,
        "idle_cores": round(idle, 1),
        "idle_pct": idle_pct,
        "busy_pct": round(max(0.0, min(100.0, 100.0 - idle_pct)), 1),
        "load1": round(load1, 2),
        "load5": round(load5, 2),
        "load15": round(load15, 2),
        "load_ratio": round(load1 / max(1, cores), 3),
        "mem_avail_gib": round(mem_gib, 1),
        "my_cpu_cores": round(my_cpu_pct / 100.0, 1),
        "other_users_cpu_cores": round(other_cpu_pct / 100.0, 1),
    }


def _percentile(vals: list[float], q: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(math.ceil(q * len(s))) - 1))
    return float(s[idx])


def load_window_history(history_path: Path, maxlen: int) -> deque[dict]:
    dq: deque[dict] = deque(maxlen=max(3, maxlen))
    if not history_path.is_file():
        return dq
    try:
        raw = json.loads(history_path.read_text(encoding="utf-8"))
        items = raw.get("samples") if isinstance(raw, dict) else raw
        now = time.time()
        if isinstance(items, list):
            for it in items:
                if isinstance(it, dict) and (now - float(it.get("ts", 0.0))) <= WINDOW_MAX_AGE_S:
                    dq.append(it)
    except Exception:
        pass
    return dq


def save_window_history(history_path: Path, window: deque[dict]) -> None:
    try:
        write_atomic(history_path, {
            "updated_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "samples": list(window),
        })
    except Exception:
        pass


def evaluate_guardrails(
    host: dict,
    *,
    min_idle_cores: float,
    max_load1: float,
    max_other_user_cores: float,
    min_free_ram_gib: float,
) -> list[str]:
    """Instantaneous hard-floor guardrail check (protects against OOM or severe saturation)."""
    reasons: list[str] = []
    if host["idle_cores"] < min_idle_cores:
        reasons.append(f"hard_idle={host['idle_cores']}<{min_idle_cores}")
    if host["load1"] > max_load1:
        reasons.append(f"hard_load1={host['load1']}>{max_load1}")
    if host["other_users_cpu_cores"] >= max_other_user_cores:
        reasons.append(f"hard_other_users={host['other_users_cpu_cores']}>={max_other_user_cores}")
    if host["mem_avail_gib"] < min_free_ram_gib:
        reasons.append(f"hard_mem={host['mem_avail_gib']}G<{min_free_ram_gib}G")
    return reasons


def evaluate_rolling_guard_tier(
    window: list[dict] | deque[dict],
    *,
    requested_max_workers: int,
    base_stagger_step: int,
    base_ramp_interval_s: float,
    base_spawn_pace_s: float,
    hard_min_idle_cores: float,
    hard_max_load1: float,
    hard_max_other_user_cores: float,
    hard_min_free_ram_gib: float,
    strict_static: bool = False,
) -> dict:
    """Evaluate dynamic multi-tier dispatch scale over the recent rolling host window.

    Uses rolling average and p80 pressure so brief transient spikes do not trigger false
    throttling, while sustained relaxed/balanced periods dynamically unlock larger waves.
    """
    samples = list(window)
    latest = samples[-1]
    cores = max(1, int(latest.get("total_cores") or 256))
    req_w = max(1, min(HARD_MAX_WORKERS, int(requested_max_workers)))

    hard_reasons = evaluate_guardrails(
        latest,
        min_idle_cores=hard_min_idle_cores,
        max_load1=hard_max_load1,
        max_other_user_cores=hard_max_other_user_cores,
        min_free_ram_gib=hard_min_free_ram_gib,
    )

    busy_vals = [float(s.get("busy_pct", max(0.0, 100.0 - float(s.get("idle_pct", 50.0))))) for s in samples]
    ratio_vals = [float(s.get("load_ratio", float(s.get("load1", 0.0)) / max(1, int(s.get("total_cores") or cores)))) for s in samples]
    other_vals = [float(s.get("other_users_cpu_cores", 0.0)) for s in samples]
    mem_vals = [float(s.get("mem_avail_gib", 0.0)) for s in samples]

    avg_busy = round(sum(busy_vals) / len(busy_vals), 1)
    p80_busy = round(_percentile(busy_vals, 0.80), 1)
    avg_ratio = round(sum(ratio_vals) / len(ratio_vals), 3)
    p80_ratio = round(_percentile(ratio_vals, 0.80), 3)
    avg_other = round(sum(other_vals) / len(other_vals), 1)
    min_mem = round(min(mem_vals), 1)

    window_stats = {
        "samples": len(samples),
        "avg_busy_pct": avg_busy,
        "p80_busy_pct": p80_busy,
        "avg_load_ratio": avg_ratio,
        "p80_load_ratio": p80_ratio,
        "avg_other_cores": avg_other,
        "min_mem_gib": min_mem,
    }

    if strict_static:
        throttled = bool(hard_reasons)
        return {
            "tier": "throttled" if throttled else "balanced",
            "label": "静态限流" if throttled else "静态放行",
            "throttled": throttled,
            "reasons": hard_reasons,
            "scale_ratio": 0.0 if throttled else 1.0,
            "effective_max_workers": 0 if throttled else req_w,
            "effective_stagger_step": max(1, base_stagger_step),
            "effective_ramp_interval_s": float(base_ramp_interval_s),
            "effective_spawn_pace_s": float(base_spawn_pace_s),
            "reserve_idle_cores": hard_min_idle_cores,
            "window": window_stats,
        }

    # Immediate emergency floor protection (cannot be bypassed by rolling average)
    if hard_reasons:
        return {
            "tier": "throttled",
            "label": "应急限流",
            "throttled": True,
            "reasons": hard_reasons,
            "scale_ratio": 0.0,
            "effective_max_workers": 0,
            "effective_stagger_step": 1,
            "effective_ramp_interval_s": max(60.0, float(base_ramp_interval_s) * 1.8),
            "effective_spawn_pace_s": max(5.0, float(base_spawn_pace_s) * 1.5),
            "reserve_idle_cores": hard_min_idle_cores,
            "window": window_stats,
        }

    # Tier 1: Relaxed (宽松 · 大规模派发)
    if (
        avg_busy < 45.0
        and p80_busy < 58.0
        and avg_ratio < 0.50
        and avg_other < 45.0
        and min_mem >= max(110.0, hard_min_free_ram_gib + 50.0)
    ):
        eff_w = min(HARD_MAX_WORKERS, max(req_w, min(HARD_MAX_WORKERS, int(round(req_w * 1.0)))))
        return {
            "tier": "relaxed",
            "label": "宽松·大规模",
            "throttled": False,
            "reasons": [],
            "scale_ratio": 1.0,
            "effective_max_workers": eff_w,
            "effective_stagger_step": max(8, base_stagger_step),
            "effective_ramp_interval_s": max(20.0, round(float(base_ramp_interval_s) * 0.7, 1)),
            "effective_spawn_pace_s": max(2.0, round(float(base_spawn_pace_s) * 0.8, 1)),
            "reserve_idle_cores": max(16.0, hard_min_idle_cores),
            "window": window_stats,
        }

    # Tier 2: Balanced (均衡 · 中等规模派发)
    if (
        avg_busy < 72.0
        and p80_busy < 82.0
        and avg_ratio < 0.80
        and avg_other < 105.0
        and min_mem >= max(72.0, hard_min_free_ram_gib + 20.0)
    ):
        eff_w = max(min(req_w, 16), int(round(req_w * 0.72)))
        return {
            "tier": "balanced",
            "label": "均衡·中规模",
            "throttled": False,
            "reasons": [],
            "scale_ratio": 0.72,
            "effective_max_workers": eff_w,
            "effective_stagger_step": max(4, min(6, base_stagger_step)),
            "effective_ramp_interval_s": float(base_ramp_interval_s),
            "effective_spawn_pace_s": float(base_spawn_pace_s),
            "reserve_idle_cores": max(24.0, hard_min_idle_cores + 4.0),
            "window": window_stats,
        }

    # Tier 3: Cautious (偏紧 · 小规模补位)
    if (
        avg_busy < 86.0
        and p80_ratio < 0.92
        and avg_other < 150.0
        and min_mem >= max(54.0, hard_min_free_ram_gib + 6.0)
    ):
        eff_w = max(min(req_w, 6), int(round(req_w * 0.40)))
        return {
            "tier": "cautious",
            "label": "偏紧·小规模",
            "throttled": False,
            "reasons": [],
            "scale_ratio": 0.40,
            "effective_max_workers": eff_w,
            "effective_stagger_step": 2,
            "effective_ramp_interval_s": max(50.0, round(float(base_ramp_interval_s) * 1.5, 1)),
            "effective_spawn_pace_s": max(4.0, round(float(base_spawn_pace_s) * 1.35, 1)),
            "reserve_idle_cores": max(30.0, hard_min_idle_cores + 10.0),
            "window": window_stats,
        }

    # Tier 4: Sustained congestion -> throttle new spawns while keeping active workers alive
    sustained_reasons: list[str] = []
    if avg_busy >= 86.0:
        sustained_reasons.append(f"win_avg_busy={avg_busy}%>=86%")
    if p80_ratio >= 0.92:
        sustained_reasons.append(f"win_p80_ratio={p80_ratio}>=0.92")
    if avg_other >= 150.0:
        sustained_reasons.append(f"win_avg_other={avg_other}c>=150c")
    if min_mem < max(54.0, hard_min_free_ram_gib + 6.0):
        sustained_reasons.append(f"win_min_mem={min_mem}G")
    if not sustained_reasons:
        sustained_reasons.append("rolling_window_saturated")

    return {
        "tier": "throttled",
        "label": "拥挤限流",
        "throttled": True,
        "reasons": sustained_reasons,
        "scale_ratio": 0.0,
        "effective_max_workers": 0,
        "effective_stagger_step": 1,
        "effective_ramp_interval_s": max(60.0, float(base_ramp_interval_s) * 1.8),
        "effective_spawn_pace_s": max(5.0, float(base_spawn_pace_s) * 1.5),
        "reserve_idle_cores": max(32.0, hard_min_idle_cores + 12.0),
        "window": window_stats,
    }


def apply_sched_idle() -> None:
    try:
        os.sched_setscheduler(0, os.SCHED_IDLE, os.sched_param(0))
    except Exception:
        try:
            os.nice(19)
        except Exception:
            pass
    if resource is not None:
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
    history_file = out_root / "cpu_polite_window_history.json"
    drain_file = out_root / f"drain_{session}"
    max_workers_file = out_root / f"max_workers_{session}.txt"

    sys.path.insert(0, str(repo_root))
    from hrl_v2 import v17_distributed as v17

    manifest = v17._load_or_init_manifest(out_root)
    full_specs = [g["spec"] for g in manifest["groups"]]
    p01_specs = [sp for sp in full_specs if int(sp.get("priority", 1)) <= 1]

    exclude_kinds = {s.strip().lower() for s in str(getattr(args, "exclude_kinds", "") or "").split(",") if s.strip()}
    exclude_methods = {s.strip().lower() for s in str(getattr(args, "exclude_methods", "") or "").split(",") if s.strip()}
    include_methods = {s.strip().lower() for s in str(getattr(args, "include_methods", "") or "").split(",") if s.strip()}
    allow_p2 = bool(getattr(args, "allow_p2", False))

    def _spec_allowed(sp: dict) -> bool:
        kind = str(sp.get("kind") or "").strip().lower()
        meth = str(sp.get("method") or "").strip().lower()
        if "dyim" in exclude_kinds and (kind == "dyim" or meth.startswith("dyim")):
            return False
        if kind and kind in exclude_kinds:
            return False
        if meth and meth in exclude_methods:
            return False
        if include_methods and meth not in include_methods:
            return False
        return True

    filtered_specs = [sp for sp in full_specs if _spec_allowed(sp)]
    p0 = [sp for sp in filtered_specs if int(sp.get("priority", 1)) == 0]
    p1 = [sp for sp in filtered_specs if int(sp.get("priority", 1)) == 1]
    p2 = [sp for sp in filtered_specs if int(sp.get("priority", 1)) >= 2]
    ordered_specs = (
        list(reversed(p0)) + list(reversed(p1)) + list(reversed(p2))
        if args.direction == "backward"
        else p0 + p1 + p2
    )

    window = load_window_history(history_file, args.guard_window)

    if args.dry_run:
        gate = v17.compute_priority1_gate(out_root, p01_specs)
        wg_alive = read_wave_guard_active_keys(out_root)
        picks = []
        for sp in ordered_specs:
            prio = int(sp.get("priority", 1))
            if prio >= 2 and not (allow_p2 or gate["p2_unlocked"]):
                continue
            if sp["arm_key"] in wg_alive:
                continue
            if not v17._is_arm_idle_unclaimed(out_root, sp, args.host_id):
                continue
            picks.append(sp)
            if args.max_arms > 0 and len(picks) >= args.max_arms:
                break
        host = sample_host()
        window.append(host)
        tier_eval = evaluate_rolling_guard_tier(
            window,
            requested_max_workers=args.max_workers,
            base_stagger_step=args.stagger_step,
            base_ramp_interval_s=args.ramp_interval_s,
            base_spawn_pace_s=args.spawn_pace_s,
            hard_min_idle_cores=args.min_idle_cores,
            hard_max_load1=args.max_load1,
            hard_max_other_user_cores=args.max_other_user_cores,
            hard_min_free_ram_gib=args.min_free_ram_gib,
            strict_static=args.strict_static,
        )
        print(json.dumps({
            "mode": "v17",
            "dry_run": True,
            "session": session,
            "direction": args.direction,
            "requested_max_arms": args.max_arms,
            "requested_max_workers": args.max_workers,
            "exclude_kinds": sorted(exclude_kinds),
            "exclude_methods": sorted(exclude_methods),
            "include_methods": sorted(include_methods),
            "allow_p2": allow_p2,
            "selected_count": len(picks),
            "wave_guard_alive_skipped": len(wg_alive),
            "guard_tier": tier_eval,
            "throttled_now": tier_eval["throttled"],
            "throttle_reasons": tier_eval["reasons"],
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
    wave_cap = max(4, args.stagger_step)
    last_ramp_t = 0.0
    last_wait_log_t = 0.0
    last_tier = ""

    print(
        f"[POLITE-START v17] session={session} host={args.host_id} dir={args.direction} "
        f"max_arms={args.max_arms or 'ALL'} max_workers={args.max_workers} "
        f"exclude_kinds={sorted(exclude_kinds) or 'NONE'} allow_p2={allow_p2} "
        f"mode={'strict_static' if args.strict_static else f'rolling_tiered(win={args.guard_window})'} "
        f"hard_floors=(idle>={args.min_idle_cores}, load1<={args.max_load1}, "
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
        window.append(host)
        save_window_history(history_file, window)

        max_w_cfg = read_max_w()
        drain = drain_file.exists()
        tier_eval = evaluate_rolling_guard_tier(
            window,
            requested_max_workers=max_w_cfg,
            base_stagger_step=args.stagger_step,
            base_ramp_interval_s=args.ramp_interval_s,
            base_spawn_pace_s=args.spawn_pace_s,
            hard_min_idle_cores=args.min_idle_cores,
            hard_max_load1=args.max_load1,
            hard_max_other_user_cores=args.max_other_user_cores,
            hard_min_free_ram_gib=args.min_free_ram_gib,
            strict_static=args.strict_static,
        )
        reasons = list(tier_eval["reasons"])
        if drain:
            reasons.insert(0, "drain_file")
        if len(failures) >= 5 and completed == 0:
            reasons.append(f"early_failures={len(failures)}")
        throttled = bool(reasons) or tier_eval["throttled"]

        eff_max_w = min(max_w_cfg, tier_eval["effective_max_workers"]) if not throttled else 0
        eff_step = int(tier_eval["effective_stagger_step"])
        eff_ramp_s = float(tier_eval["effective_ramp_interval_s"])
        eff_pace_s = float(tier_eval["effective_spawn_pace_s"])
        reserve_idle = float(tier_eval["reserve_idle_cores"])

        if tier_eval["tier"] != last_tier:
            ws = tier_eval["window"]
            print(
                f"[GUARD-TIER] {last_tier or 'init'} -> {tier_eval['tier']} ({tier_eval['label']}) | "
                f"win={ws['samples']} avg_busy={ws['avg_busy_pct']}% avg_ratio={ws['avg_load_ratio']} "
                f"other={ws['avg_other_cores']}c min_mem={ws['min_mem_gib']}G -> "
                f"cap={eff_max_w}/{max_w_cfg} step={eff_step} ramp={eff_ramp_s}s",
                flush=True,
            )
            last_tier = tier_eval["tier"]

        if throttled:
            wave_cap = max(eff_step, len(active))
            if (now - last_wait_log_t) >= 120.0:
                print(
                    f"[LOAD-WAIT] session={session} tier={tier_eval['tier']} active={len(active)} "
                    f"dispatched={dispatched}/{args.max_arms or 'ALL'} reasons={'; '.join(reasons)}",
                    flush=True,
                )
                last_wait_log_t = now
        else:
            if wave_cap < eff_step:
                wave_cap = min(eff_max_w, eff_step)
            if last_ramp_t == 0.0:
                last_ramp_t = now
            elif wave_cap < eff_max_w and (now - last_ramp_t) >= eff_ramp_s:
                wave_cap = min(eff_max_w, wave_cap + eff_step)
                last_ramp_t = now
                print(
                    f"[RAMP] session={session} tier={tier_eval['tier']} wave_cap -> {wave_cap} "
                    f"(eff_max={eff_max_w}/{max_w_cfg}, idle={host['idle_cores']}, load1={host['load1']})",
                    flush=True,
                )
            elif wave_cap > eff_max_w:
                wave_cap = max(eff_max_w, len(active))

        gate = v17.compute_priority1_gate(out_root, p01_specs)
        wg_alive = read_wave_guard_active_keys(out_root)
        remaining_budget = (max(0, args.max_arms - dispatched)) if args.max_arms > 0 else 999999

        if not throttled and remaining_budget > 0 and len(active) < min(wave_cap, eff_max_w):
            headroom_slots = max(1, int((host["idle_cores"] - reserve_idle) // 1.05) + 1)
            to_start = min(eff_step, min(wave_cap, eff_max_w) - len(active), remaining_budget, headroom_slots)
            started_now = 0
            for sp in ordered_specs:
                if started_now >= to_start:
                    break
                ak = sp["arm_key"]
                if ak in active or ak in failures or ak in wg_alive:
                    continue
                prio = int(sp.get("priority", 1))
                if prio >= 2 and not (allow_p2 or gate["p2_unlocked"]):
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
                    f"[START] {ak} pid={proc.pid} tier={tier_eval['tier']} "
                    f"(active={len(active)}/{min(wave_cap, eff_max_w)}, dispatched={dispatched}/{args.max_arms or 'ALL'})",
                    flush=True,
                )
                if started_now < to_start:
                    time.sleep(eff_pace_s)

        write_atomic(status_file, {
            "updated_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "session": session,
            "supervisor_pid": os.getpid(),
            "direction": args.direction,
            "requested_max_arms": args.max_arms,
            "exclude_kinds": sorted(exclude_kinds),
            "exclude_methods": sorted(exclude_methods),
            "include_methods": sorted(include_methods),
            "allow_p2": allow_p2,
            "dispatched": dispatched,
            "completed": completed,
            "active_count": len(active),
            "wave_cap": wave_cap,
            "max_workers_cap": max_w_cfg,
            "effective_max_workers": eff_max_w,
            "guard_tier": tier_eval["tier"],
            "guard_label": tier_eval["label"],
            "guard_window": tier_eval["window"],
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
        no_more_eligible = False
        if not active and not throttled and remaining_budget > 0:
            # Check if any eligible arm remains before exiting cleanly
            has_any = any(
                (int(sp.get("priority", 1)) < 2 or allow_p2 or gate["p2_unlocked"])
                and sp["arm_key"] not in failures
                and sp["arm_key"] not in wg_alive
                and v17._is_arm_idle_unclaimed(out_root, sp, args.host_id)
                for sp in ordered_specs
            )
            no_more_eligible = not has_any
        if (drain or budget_done or no_more_eligible) and not active:
            print(
                f"[POLITE-FINISH v17] session={session} dispatched={dispatched} "
                f"completed={completed} failures={len(failures)} no_more_eligible={no_more_eligible}",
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
    history_file = out_root / "cpu_polite_window_history.json"
    env = build_data_only_env(rt_root, repo_root)
    window = load_window_history(history_file, args.guard_window)

    if args.dry_run:
        host = sample_host()
        window.append(host)
        tier_eval = evaluate_rolling_guard_tier(
            window,
            requested_max_workers=64,
            base_stagger_step=DEFAULT_STAGGER_STEP,
            base_ramp_interval_s=DEFAULT_RAMP_INTERVAL_S,
            base_spawn_pace_s=DEFAULT_SPAWN_PACE_S,
            hard_min_idle_cores=args.min_idle_cores,
            hard_max_load1=args.max_load1,
            hard_max_other_user_cores=args.max_other_user_cores,
            hard_min_free_ram_gib=args.min_free_ram_gib,
            strict_static=args.strict_static,
        )
        print(json.dumps({
            "mode": "exec",
            "dry_run": True,
            "session": session,
            "target_cmd": target_cmd,
            "guard_tier": tier_eval,
            "throttled_now": tier_eval["throttled"],
            "throttle_reasons": tier_eval["reasons"],
            "host": host,
        }, ensure_ascii=False, indent=2))
        return 0

    print(
        f"[POLITE-START exec] session={session} mode={'strict_static' if args.strict_static else f'rolling_tiered(win={args.guard_window})'} "
        f"hard_floors=(idle>={args.min_idle_cores}, load1<={args.max_load1}, "
        f"other<{args.max_other_user_cores}, ram>={args.min_free_ram_gib}G)",
        flush=True,
    )
    last_log_t = 0.0
    while True:
        host = sample_host()
        window.append(host)
        save_window_history(history_file, window)
        tier_eval = evaluate_rolling_guard_tier(
            window,
            requested_max_workers=64,
            base_stagger_step=DEFAULT_STAGGER_STEP,
            base_ramp_interval_s=DEFAULT_RAMP_INTERVAL_S,
            base_spawn_pace_s=DEFAULT_SPAWN_PACE_S,
            hard_min_idle_cores=args.min_idle_cores,
            hard_max_load1=args.max_load1,
            hard_max_other_user_cores=args.max_other_user_cores,
            hard_min_free_ram_gib=args.min_free_ram_gib,
            strict_static=args.strict_static,
        )
        write_atomic(status_file, {
            "updated_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "session": session,
            "mode": "exec",
            "pid": os.getpid(),
            "guard_tier": tier_eval["tier"],
            "guard_label": tier_eval["label"],
            "guard_window": tier_eval["window"],
            "throttled": tier_eval["throttled"],
            "throttle_reasons": tier_eval["reasons"],
            "host": host,
            "target_cmd": target_cmd,
        })
        if not tier_eval["throttled"]:
            break
        now = time.time()
        if (now - last_log_t) >= 120.0:
            print(f"[LOAD-WAIT] session={session} tier={tier_eval['tier']} reasons={'; '.join(tier_eval['reasons'])}", flush=True)
            last_log_t = now
        time.sleep(25)

    # Optionally scale `--workers N` down cleanly only when tier is cautious
    if tier_eval["tier"] == "cautious" and "--workers" in target_cmd:
        try:
            wi = target_cmd.index("--workers")
            if wi + 1 < len(target_cmd):
                orig_w = int(target_cmd[wi + 1])
                scaled_w = max(2, int(round(orig_w * tier_eval["scale_ratio"])))
                if scaled_w < orig_w:
                    target_cmd[wi + 1] = str(scaled_w)
                    print(f"[GUARD-SCALE exec] tier=cautious scaled --workers {orig_w} -> {scaled_w}", flush=True)
        except Exception:
            pass

    print(
        f"[POLITE-EXEC] session={session} tier={tier_eval['tier']} ({tier_eval['label']}) "
        f"-> applying SCHED_IDLE and launching target",
        flush=True,
    )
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
    p.add_argument("--guard-window", type=int, default=DEFAULT_GUARD_WINDOW)
    p.add_argument("--strict-static", action="store_true")
    p.add_argument("--dry-run", action="store_true")


def main() -> int:
    ap = argparse.ArgumentParser(description="Polite SCHED_IDLE + rolling-window tiered dynamic CPU dispatcher")
    sub = ap.add_subparsers(dest="mode", required=True)

    p_v17 = sub.add_parser("v17", help="Rolling-window load-guarded staggered SCHED_IDLE v17 runner")
    add_common_guard_flags(p_v17)
    p_v17.add_argument("--max-arms", type=int, default=0)
    p_v17.add_argument("--max-workers", type=int, default=96)
    p_v17.add_argument("--direction", default="backward", choices=("forward", "backward"))
    p_v17.add_argument("--host-id", default="cpu-server")
    p_v17.add_argument("--wnc-url", default="")
    p_v17.add_argument("--stagger-step", type=int, default=DEFAULT_STAGGER_STEP)
    p_v17.add_argument("--ramp-interval-s", type=float, default=DEFAULT_RAMP_INTERVAL_S)
    p_v17.add_argument("--spawn-pace-s", type=float, default=DEFAULT_SPAWN_PACE_S)
    p_v17.add_argument("--exclude-kinds", default="")
    p_v17.add_argument("--exclude-methods", default="")
    p_v17.add_argument("--include-methods", default="")
    p_v17.add_argument("--allow-p2", action="store_true")
    p_v17.add_argument("--child-arm", default="")

    p_exec = sub.add_parser("exec", help="Rolling-window pre-launch load gate + SCHED_IDLE exec wrapper")
    add_common_guard_flags(p_exec)
    p_exec.add_argument("cmd", nargs=argparse.REMAINDER)

    args = ap.parse_args()
    if args.mode == "v17":
        return run_v17_guarded(args)
    return run_exec_guarded(args)


if __name__ == "__main__":
    sys.exit(main())
