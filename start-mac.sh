#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ "$#" -gt 1 ]; then
  echo "Usage: $0 [start|stop|status|logs]" >&2
  exit 2
fi

case "${1:-start}" in
  start)
    docker compose up --build --wait
    echo "FronyCanvas: http://$(docker compose port fronycanvas 5001)"
    ;;
  stop)
    docker compose stop
    ;;
  status)
    docker compose ps
    ;;
  logs)
    docker compose logs --tail 100
    ;;
  *)
    echo "Usage: $0 [start|stop|status|logs]" >&2
    exit 2
    ;;
esac
