# Contributing

Issues and pull requests are welcome. Describe the user-facing problem, steps to reproduce, expected behavior, actual behavior, and browser/OS version when reporting a bug. Do not include personal canvas content or sensitive files.

## Development

Install Node.js 24, npm, and Docker Desktop with Docker Compose. Create a separate working checkout when testing changes so an existing local data directory is not affected.

```sh
npm ci
npm test
npm run build
npx playwright install --with-deps chromium webkit
npm run test:e2e
```

On macOS or Linux, launch a second Docker Compose project from the separate checkout using an explicit project name and port:

```sh
FRONYCANVAS_PORT=5001 docker compose -p fronycanvas-dev up --build --wait
FRONYCANVAS_PORT=5001 docker compose -p fronycanvas-dev logs
FRONYCANVAS_PORT=5001 docker compose -p fronycanvas-dev down
```

On PowerShell, use `$env:FRONYCANVAS_PORT = '5001'` before the same Docker Compose commands. The separate checkout's `data/` is mounted into the container and should contain only test data. Never point a test container at another user's existing data directory. Do not add `-v` to `docker compose down` when preserving volumes.

## Changes

Keep changes focused and include meaningful tests for data safety, navigation, and browser interactions. Exercise both Chromium and WebKit for visible editing, save/restore, and export changes when possible. Do not check in application data, test exports, screenshots with private content, credentials, or generated build output.

See [the release-readiness plan](docs/release-readiness.md) for the beta's boundaries and outstanding verification. Respect the existing upstream and font licenses described in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
