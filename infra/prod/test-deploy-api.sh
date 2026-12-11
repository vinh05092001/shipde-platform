#!/usr/bin/env bash
# Local fake upstreams only; no sudo, Caddy, systemd, Bun, database or deploy.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
tmp=$(mktemp -d)
pid=
cleanup() {
  if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
bash -n "$here/deploy-api.sh"

run_case() {
  local name=$1 pattern=$2 live=$3 expected=$4 trace=$5 actual=0
  rm -f -- "$tmp/port" "$tmp/trace"
  python3 - "$tmp" "$pattern" "$live" <<'PY' &
from http.server import BaseHTTPRequestHandler, HTTPServer
from itertools import chain, repeat
from pathlib import Path
import sys

root = Path(sys.argv[1])
codes = iter(chain(map(int, sys.argv[2].split(",")), repeat(503)))
live = int(sys.argv[3])

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        assert not self.headers.get("Authorization")
        assert not self.headers.get("Cookie")
        with (root / "trace").open("a", newline="\n") as out:
            out.write(self.path + "\n")
        if self.path == "/health/ready":
            status = next(codes)
        elif self.path == "/health/live":
            status = live
        else:
            status = 404
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"status":"ok","service":"api"}')
    def log_message(self, *args):
        pass

with HTTPServer(("127.0.0.1", 0), Handler) as httpd:
    temp = root / "port.new"
    temp.write_text(str(httpd.server_port))
    temp.replace(root / "port")
    httpd.serve_forever()
PY
  pid=$!
  for _ in {1..50}; do [[ -s $tmp/port ]] && break; sleep 0.1; done
  [[ -s $tmp/port ]]
  READY_SUCCESSES=3 READY_ATTEMPTS=5 PROBE_INTERVAL_SECONDS=0 \
    bash "$here/deploy-api.sh" --check-only "http://127.0.0.1:$(<"$tmp/port")" \
    >"$tmp/$name.log" 2>&1 || actual=$?
  if [[ $actual != "$expected" ]]; then cat "$tmp/$name.log" >&2; return 1; fi
  [[ $(paste -sd ',' "$tmp/trace") == "$trace" ]]
  kill "$pid"
  wait "$pid" 2>/dev/null || true
  pid=
}

r=/health/ready
l=/health/live
run_case recovers '200,503,200,200,200' 200 0 "$r,$r,$r,$r,$r,$l"
run_case intermittent '200,503,200,503,200' 200 1 "$r,$r,$r,$r,$r"
run_case smoke_failed '200,200,200' 503 1 "$r,$r,$r,$l"
printf '%s\n' 'PASS: consecutive readiness, exhausted retry budget, unauthenticated smoke.'
