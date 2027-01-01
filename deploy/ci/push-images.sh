#!/bin/sh
# CI (the images job, after the tests pass): builds the images setup.ps1 can pull and pushes them to the
# repository's registry. Folders and names as in deploy/images.ps1: change both together.
# Environment: REGISTRY (host/owner/repo), and docker already signed in to it. "--print" only lists.
set -eu
cd "$(dirname "$0")/../.."
registry=$(printf %s "$REGISTRY" | sed 's#^https\{0,1\}://##' | tr '[:upper:]' '[:lower:]')
for image in server:server:Dockerfile audit-shipper:deploy/logging:shipper.Dockerfile openbao-hsm:deploy/openbao/hsm:Dockerfile; do
  name=${image%%:*} file=${image##*:} folder=${image#*:}
  folder=${folder%:*}
  ref=$registry/$name:src-$(git rev-parse "HEAD:$folder" | cut -c1-12)
  if [ "${1:-}" = --print ]; then echo "$ref"; continue; fi
  docker build -t "$ref" -f "$folder/$file" "$folder"
  docker push "$ref"
done
