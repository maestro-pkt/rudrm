#!/bin/sh
# fetch-crl.sh <url> <file>: download a CRL as PEM (step-ca's /1.0/crl?pem),
# which is what RUDRM's server reads (utils/crl.ts). The new file replaces the
# old in one rename, so the server never sees half a CRL. It does not check the
# signature: the server does (server/utils/crl.ts) and refuses an unsigned swap.
set -eu
url="$1"; out="$2"; tmp="$out.new"
if command -v curl >/dev/null; then curl -fsS "$url" -o "$tmp"; else wget -qO "$tmp" "$url"; fi
grep -q "BEGIN X509 CRL" "$tmp" || { echo "not a CRL: $url" >&2; rm -f "$tmp"; exit 1; }
mv "$tmp" "$out"
