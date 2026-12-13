# MyCanvas

## Running locally

Start Docker Desktop and wait for it to be ready. These scripts use Docker Compose, resolve the project directory from their own location, and serve MyCanvas at http://127.0.0.1:5000.

On macOS, run from the repository directory:

```bash
./start-mac.sh           # build and start
./start-mac.sh stop      # stop
./start-mac.sh status    # inspect containers
./start-mac.sh logs      # show recent logs
```

On Windows, run from Command Prompt or PowerShell in the repository directory:

```bat
start-windows.bat
start-windows.bat stop
start-windows.bat status
start-windows.bat logs
```

In PowerShell, prefix each command with `.\` (for example, `.\start-windows.bat`). Start with no argument or `start`. The scripts return a nonzero exit code if a Docker command fails.

Project folders, Markdown notes, and canvases live in `data/`, which Docker Compose mounts at `/data`. Treat this directory as personal user data. Do not commit or publish it. Stopping the containers must preserve it.

## Separate preview

To test changes alongside an existing instance, use a separate checkout and data directory. From the preview checkout on macOS:

```bash
MYCANVAS_PORT=5001 docker compose -p mycanvas-preview up --build --wait
MYCANVAS_PORT=5001 docker compose -p mycanvas-preview ps
MYCANVAS_PORT=5001 docker compose -p mycanvas-preview down
```

In PowerShell set `$env:MYCANVAS_PORT = '5001'`, then run the same `docker compose -p mycanvas-preview` commands. The default Compose bind mount is the current checkout's `data/`. Do not point a preview or test container at an existing user's personal data. An optional `MYCANVAS_DATA_DIR` override can point the mount at a separate directory.
