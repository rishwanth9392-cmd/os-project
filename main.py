"""Local read-only viewer for the procmon26 scheduler probes."""
import asyncio
import csv
import io
import os
import re
import time
import sys
from collections import Counter, deque
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, WebSocket
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

ROOT = Path(__file__).resolve().parent
MODE = os.getenv("PROCMON_MODE", "demo")
if MODE not in ("live", "demo", "replay"):
    raise ValueError("Expected live, demo or replay")
CREATE = re.compile(r'CREATE child_pid=(\d+) parent_pid=(\d+) parent_comm="([^"]*)" child_comm="([^"]*)"')
EXIT = re.compile(r'EXIT pid=(\d+) comm="([^"]*)"')


def parse(line):
    prefix, mark, body = line.strip().partition("procmon26: ")
    if not mark or (prefix and not prefix.endswith(" ")):
        return
    if m := CREATE.fullmatch(body):
        pid, parent, pname, name = m.groups()
        return "CREATE", int(pid), int(parent), pname, name
    if m := EXIT.fullmatch(body):
        return "EXIT", int(m[1]), None, None, m[2]


class Monitor:
    def __init__(self):
        self.started = time.monotonic()
        self.history = deque(maxlen=500)
        self.pending = {}
        self.counts = Counter()
        self.state = "Starting"

    def add(self, line):
        if line.strip().endswith(("procmon26: loaded", "procmon26: unloaded")):
            self.pending.clear()
        event = parse(line)
        if not event:
            return
        kind, pid, parent, pname, name = event
        if kind == "EXIT":
            parent, pname = self.pending.pop(pid, (None, None))
        else:
            self.pending[pid] = parent, pname
            if len(self.pending) > 10000:
                del self.pending[next(iter(self.pending))]
        self.counts[kind] += 1
        self.history.append(dict(id=sum(self.counts.values()), event=kind, pid=pid,
            ppid=parent, parent_name=pname, name=name, raw=line.strip(),
            received=datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            second=int(time.monotonic()-self.started)))

    def status(self):
        return dict(mode=MODE, source=self.state,
            loaded=Path("/sys/module/procmon26").is_dir() if MODE == "live" else None,
            uptime=int(time.monotonic()-self.started), created=self.counts["CREATE"],
            exited=self.counts["EXIT"], unmatched=len(self.pending))


monitor = Monitor()


async def collect():
    try:
        if MODE != "live":
            path = ROOT / "sample.log" if MODE == "demo" else Path(os.environ["PROCMON_LOG"])
            while True:
                monitor.state = "Sample loop" if MODE == "demo" else "Replaying file"
                with path.open(errors="replace") as stream:
                    for line in stream:
                        if "procmon26: " in line:
                            monitor.add(line)
                            await asyncio.sleep(1)
                if MODE == "replay":
                    monitor.state = "Replay complete"
                    return
                await asyncio.sleep(1)
        if os.getenv("PROCMON_STDIN") == "1":
            reader = asyncio.StreamReader()
            transport, _ = await asyncio.get_running_loop().connect_read_pipe(
                lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
            monitor.state = "Reading kernel pipe"
            try:
                while line := await reader.readline():
                    monitor.add(line.decode(errors="replace"))
                monitor.state = "Pipe closed — check log reader"
            finally:
                transport.close()
            return
        proc = await asyncio.create_subprocess_exec("dmesg", "--follow-new", "--color=never",
                                                    stdout=asyncio.subprocess.PIPE)
        try:
            monitor.state = "Reading dmesg"
            while line := await proc.stdout.readline():
                monitor.add(line.decode(errors="replace"))
                await asyncio.sleep(0)
            monitor.state = f"Reader stopped ({await proc.wait()}) — check terminal"
        finally:
            if proc.returncode is None:
                proc.terminate()
                await proc.wait()
    except (OSError, KeyError, ValueError) as exc:
        monitor.state = f"Source unavailable — {exc}"


@asynccontextmanager
async def lifespan(app):
    global monitor
    monitor = Monitor()
    task = asyncio.create_task(collect())
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "os-project-0a21.onrender.com"])


@app.get("/api/status")
@app.get("/api/statistics")
@app.get("/api/health")
async def status():
    return monitor.status()


@app.get("/api/processes")
async def processes():
    return [{"pid": k, "ppid": v[0], "parent_name": v[1]} for k,v in monitor.pending.items()]


@app.get("/api/events")
async def events():
    return list(monitor.history)


@app.get("/api/export")
async def export(format: str = "json"):
    if format != "csv":
        return await events()
    buf = io.StringIO()
    writer = csv.writer(buf)
    keys = "id received event pid ppid name parent_name".split()
    writer.writerow(keys)
    for row in monitor.history:
        writer.writerow(["'" + v if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@"))
                         else v for v in (row[k] for k in keys)])
    return Response(buf.getvalue(), media_type="text/csv")


@app.websocket("/ws/events")
async def stream(ws: WebSocket):
    host = ws.headers["host"]
    if ws.headers.get("origin") not in {f"http://{host}", f"https://{host}"}:
        return await ws.close(code=1008)
    await ws.accept()
    while True:
        await ws.send_json(dict(status=monitor.status(), events=list(monitor.history)))
        try:
            if (await asyncio.wait_for(ws.receive(), timeout=1))["type"] == "websocket.disconnect":
                return
        except asyncio.TimeoutError:
            pass


app.mount("/", StaticFiles(directory=ROOT / "web", html=True))
