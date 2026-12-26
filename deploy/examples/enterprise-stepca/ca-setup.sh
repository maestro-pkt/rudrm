#!/bin/sh
# Turns on what a company CA usually has and the step-ca Docker image does not:
# a CRL, and client-certificate lifetimes of a year. Runs after the image's own
# first-start init (its entrypoint), so ca.json exists. Safe to run again.
#
# Inputs/outputs: reads and rewrites only ca.json (fixed path, no arguments
# or environment). The jq edit runs into a temp file and is copied back, so
# a failed jq leaves the running CA's config untouched; set -eu stops there.
# generateOnRevoke/cacheDuration matter because RUDRM's server reads the
# CRL file export-for-rudrm.sh fetches - a stale cache would keep a revoked
# person valid for a day. :9001 is the insecure (plain HTTP) listener the
# CRL is served from inside the example network; never expose it outside.
#
# Run by: the ca-setup service in this folder's docker-compose.yml, before the CA itself starts.

# -e: stop at the first command that fails. -u: an unset variable is an error.
set -eu
CFG=/home/step/config/ca.json
tmp="$(mktemp)"
# jq edits JSON: `=` sets a field, `|=` replaces a value with the result of the part after it, and
# `map(if ... else . end)` changes one provisioner (an account that may request certificates) and
# leaves the others as they are.
jq '.insecureAddress = ":9001"
  | .crl = {enabled: true, generateOnRevoke: true, cacheDuration: "24h", idpURL: "http://ca:9001/1.0/crl"}
  | .authority.provisioners |= map(
      if .name == "admin"
      then .claims = {maxTLSCertDuration: "8800h", defaultTLSCertDuration: "8760h"}
      else . end)' "$CFG" > "$tmp"
# Writing into the existing file, instead of moving the new one over it, keeps its owner and mode.
cat "$tmp" > "$CFG"
rm -f "$tmp"
echo "ca.json: CRL on :9001/1.0/crl, admin provisioner certificates up to 8800h"
