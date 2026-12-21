# ProcMon 26

Open this folder in Antigravity. FastAPI serves the dashboard and WebSocket from one port. Use Python 3.10+ and a single worker. No Node setup is needed.

## Mac or Ubuntu demo

Run inside ProcMon26.

    python3 -m venv .venv
    source .venv/bin/activate
    python -m pip install -r requirements.txt
    python -m unittest
    python -m uvicorn main:app --host 127.0.0.1 --port 8000

Visit http://127.0.0.1:8000 and search for 4211. The sample repeats two creates followed by two exits. The child inherits fork_demo at fork and becomes sleep after exec. Pause to explain the pair. Stop with Ctrl+C.

For a one-pass replay of your own filtered text log, replace the last command with

    PROCMON_MODE=replay PROCMON_LOG=recorded.log python -m uvicorn main:app

## Live Ubuntu demonstration

Use a dedicated authorized Ubuntu VM with matching kernel headers, build tools, Python venv, permission to load modules and dmesg --follow-new support. A browser-only lab may restrict these. See Kernel.md for build checks and the original two-speaker notes. The supplied C files were reconstructed from the project report.

Copy the project to Ubuntu and repeat the Python setup there. Stop any demo server. In terminal A run

    sudo dmesg --follow-new --color=never | grep --line-buffered -F 'procmon26: ' | PROCMON_MODE=live PROCMON_STDIN=1 python -m uvicorn main:app --host 127.0.0.1 --port 8000

Only the log reader needs elevated access. If your account already has log access, use PROCMON_MODE=live python -m uvicorn main:app instead. Check the source status. Connected refers to the WebSocket only.

In Ubuntu terminal B, inside this folder, build and verify the module as described in Kernel.md. Skip insertion if already loaded.

    make
    modinfo -F vermagic ./procmon26.ko
    uname -r

After confirming matching releases, run

    sudo insmod ./procmon26.ko
    ./fork_demo

On a Mac with SSH access to Ubuntu, forward the port in another terminal. Replace user and host with your login and server address.

    ssh -N -L 8000:127.0.0.1:8000 user@host

Open the same local URL. Search for the printed CHILD_PID. If needed run ./fork_demo again while watching. Unload the module you inserted when done, even if the demo fails.

    sudo rmmod procmon26
    make clean

Stop the reader and tunnel with Ctrl+C. Keep the service private on loopback. There is no login. On a shared host other local users may also access the service.

## Code map and limits

- procmon26.c and Makefile implement the Linux probes. fork_demo.c exercises fork, exec and wait.
- main.py parses events and sends the last 500 as a snapshot each second. web/app.js replaces the view on each snapshot, including reconnects. web/index.html contains the interface and styles.
- /docs lists HTTP routes. /ws/events serves same-origin local WebSockets. /api/processes lists unmatched creates only, capped at 10,000. Session totals reset on server restart.
- PID pairing is best effort. Missing events, PID reuse and namespace differences can affect results. EXIT refers to the thread group leader. Parent means creator at fork. The graph uses receipt time, not original kernel time. The log tab preserves raw timestamps when available.
- If live access fails, inspect stderr and permissions. The server never switches modes automatically.
