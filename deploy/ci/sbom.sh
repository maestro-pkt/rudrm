#!/usr/bin/env bash
# Makes the two software bills of materials (CycloneDX JSON) with Trivy, run from its container:
#   rudrm-source.cdx.json        the lockfiles of the commit checked out, development packages too
#   rudrm-server-image.cdx.json  the server's release image (server/Dockerfile, target prod)
#
#   deploy/ci/sbom.sh [output directory]
#
# The default output directory is site/public/sbom, the copies the documentation site offers for
# download (site/security/sbom.md). CI writes them elsewhere and uploads them with the run.
# Uncommitted changes are left out of the source file. Needs git and Docker.
set -euo pipefail

# Pinned by digest: a tag can be moved to another image. This one is 0.67.2.
TRIVY="${TRIVY_IMAGE:-aquasec/trivy@sha256:e2b22eac59c02003d8749f5b8d9bd073b62e30fefaef5b7c8371204e0a4b0c08}"

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
out="${1:-$repo/site/public/sbom}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/rudrm-sbom.XXXXXX")"
image="rudrm-server:sbom-$$"
trap 'rm -rf "$work"; docker image rm "$image" >/dev/null 2>&1 || true' EXIT

# Nothing leaves this computer: Trivy gets no network, no Docker socket and only what it scans.
trivy() { # <directory to mount as the working directory> <trivy arguments...>
  local src="$1"
  shift
  docker run --rm --network none -u "$(id -u):$(id -g)" -v "$src:/scan:ro" -v "$work/out:/out" -w /scan "$TRIVY" \
    "$@" --cache-dir /tmp/trivy --offline-scan --skip-version-check --disable-telemetry --format cyclonedx
}

# Trivy names each file's subject after what it is given to scan.
mkdir -p "$work/source/rudrm-source" "$work/image" "$work/out"

# A clean copy of the commit, so that installed packages, keys and test output are not scanned.
git -C "$repo" archive HEAD | tar -x -C "$work/source/rudrm-source"
trivy "$work/source" fs --include-dev-deps --output /out/rudrm-source.cdx.json rudrm-source

docker build --quiet --target prod -t "$image" "$repo/server"
docker save -o "$work/image/rudrm-server-image" "$image"
trivy "$work/image" image --input rudrm-server-image --output /out/rudrm-server-image.cdx.json

cp "$work/out/rudrm-source.cdx.json" "$work/out/rudrm-server-image.cdx.json" "$out/"
ls -l "$out"/rudrm-*.cdx.json
