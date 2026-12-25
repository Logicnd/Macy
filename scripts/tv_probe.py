#!/usr/bin/env python3
"""
MACY TV Passive Telemetry Sidecar (stdlib only, zero third-party deps).
Measures single-probe ICMP/TCP RTT to Macy TV IP only (1 probe per interval, no flooding).
Emits one JSON line per sample to stdout.
"""
import argparse
import json
import platform
import re
import socket
import subprocess
import sys
import time


def parse_ping_ms(output: str):
    match = re.search(r"time[=<]\s*(\d+(?:\.\d+)?)\s*ms", output, re.IGNORECASE)
    if match:
        return float(match.group(1))
    return None


def measure_icmp(ip: str, timeout_ms: int = 1200):
    is_win = platform.system().lower().startswith("win")
    if is_win:
        cmd = ["ping", "-n", "1", "-w", str(timeout_ms), ip]
    else:
        sec = max(1, int(round(timeout_ms / 1000.0)))
        cmd = ["ping", "-c", "1", "-W", str(sec), ip]

    try:
        completed = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=max(2.0, timeout_ms / 1000.0 + 1.0),
        )
        rtt = parse_ping_ms(completed.stdout or "")
        if rtt is not None:
            return round(rtt, 2), "icmp"
    except Exception:
        pass
    return None, "icmp"


def measure_tcp_fallback(ip: str, ports=(8009, 5555, 6466), timeout_sec: float = 0.9):
    for port in ports:
        t0 = time.perf_counter()
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(timeout_sec)
        try:
            code = sock.connect_ex((ip, port))
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            # connect_ex == 0 or ECONNREFUSED still proves host L3/L4 RTT on LAN
            if code == 0 or elapsed_ms < (timeout_sec * 1000.0 * 0.92):
                return round(elapsed_ms, 2), f"tcp:{port}"
        except Exception:
            pass
        finally:
            try:
                sock.close()
            except Exception:
                pass
    return None, "unreachable"


def main():
    parser = argparse.ArgumentParser(description="MACY TV RTT/Jitter sidecar probe")
    parser.add_argument("--ip", required=True, help="Target Macy TV IP")
    parser.add_argument("--interval", type=float, default=2.0, help="Seconds between single probes")
    parser.add_argument("--once", action="store_true", help="Run a single sample and exit")
    args = parser.parse_args()

    ip = args.ip.strip()
    interval = max(1.0, float(args.interval))
    prev_rtt = None

    while True:
        rtt_ms, method = measure_icmp(ip)
        if rtt_ms is None:
            rtt_ms, method = measure_tcp_fallback(ip)

        jitter_ms = None
        if rtt_ms is not None and prev_rtt is not None:
            jitter_ms = round(abs(rtt_ms - prev_rtt), 2)
        if rtt_ms is not None:
            prev_rtt = rtt_ms

        payload = {
            "ts": round(time.time() * 1000),
            "ip": ip,
            "reachable": rtt_ms is not None,
            "pingMs": rtt_ms,
            "jitterMs": jitter_ms if jitter_ms is not None else (0.0 if rtt_ms is not None else None),
            "method": method,
        }
        sys.stdout.write(json.dumps(payload) + "\n")
        sys.stdout.flush()

        if args.once:
            break
        time.sleep(interval)


if __name__ == "__main__":
    main()
