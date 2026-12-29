#!/usr/bin/env bash
# Puts the working tree's server code into a running stack and checks that it arrived.
# Usage: deploy.sh drm|test [text]   text: a string that only the new build contains
# Called by: the deploy-drm skill.
set -euo pipefail
stack=${1:-}; text=${2:-}
cd "$(dirname "$0")/../../.."

case $stack in
  drm)
    app=drm-nuxt-mtls-1
    [ "$(docker inspect -f '{{.State.Running}}' $app 2>/dev/null)" = true ] || { echo "FAILED: $app isn't running"; exit 1; }
    want=$(grep -c '"idx"' server/drizzle/meta/_journal.json)
    have=$(docker exec drm-postgres-1 psql -U drm -d drm -Atc 'select count(*) from drizzle.__drizzle_migrations')
    if [ "$have" -lt "$want" ]; then
      echo "STOPPED, nothing restarted: $((want - have)) database migration(s) not applied to drm"; exit 1
    fi
    since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    (cd deploy && docker compose restart nuxt-mtls nuxt)
    for ((i = 0; ; i++)); do
      # Not "| grep -q": it can end docker logs early, which pipefail counts as a failure.
      case $(docker logs --since "$since" $app 2>&1) in *"RUDRM listening"*) break ;; esac
      if [ $i -ge 300 ] || [ "$(docker inspect -f '{{.State.Running}}' $app)" != true ]; then
        echo "FAILED: $app didn't start. Its last lines:"; docker logs --tail 30 $app 2>&1; exit 1
      fi
      sleep 2
    done ;;
  test)
    app=rudrm-test-nuxt-mtls-1
    (cd tests && node lib/test-stack.mjs --rebuild) ;;
  *) echo "usage: deploy.sh drm|test [text only the new build contains]"; exit 2 ;;
esac

echo "$app is listening"
if [ -z "$text" ]; then echo "NOT CHECKED: no text given to look for in the build"; exit 0; fi
if docker exec $app grep -rqF -- "$text" .output; then echo "the build contains: $text"
else echo "FAILED: the build doesn't contain: $text"; exit 1; fi
