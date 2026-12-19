#!/bin/sh
# Turns on what a company CA usually has and the step-ca Docker image does not:
# a CRL, and client-certificate lifetimes of a year. Runs after the image's own
# first-start init (its entrypoint), so ca.json exists. Safe to run again.
set -eu
CFG=/home/step/config/ca.json
tmp="$(mktemp)"
jq '.insecureAddress = ":9001"
  | .crl = {enabled: true, generateOnRevoke: true, cacheDuration: "24h", idpURL: "http://ca:9001/1.0/crl"}
  | .authority.provisioners |= map(
      if .name == "admin"
      then .claims = {maxTLSCertDuration: "8800h", defaultTLSCertDuration: "8760h"}
      else . end)' "$CFG" > "$tmp"
cat "$tmp" > "$CFG"
rm -f "$tmp"
echo "ca.json: CRL on :9001/1.0/crl, admin provisioner certificates up to 8800h"
