#!/bin/sh
# fetch-crl.sh <url> <file>: download a CRL as PEM (step-ca's /1.0/crl?pem),
# which is what RUDRM's server reads (utils/crl.ts). The new file replaces the
# old in one rename, so the server never sees half a CRL. It does not check the
# signature, CRL number or expiry: the server does (server/utils/crl.ts).
#
# Called by: export-for-rudrm.sh, and the crl-sync service in docker-compose.rudrm.yml every few seconds.
# Exits non-zero, leaving the old file alone, when the download fails or isn't a CRL.

# -e: stop at the first command that fails. -u: an unset variable is an error.
set -eu
url="$1"; out="$2"; tmp="$out.new"
# Two different images run this: one has curl, the other only wget. curl -f fails on an HTTP error.
if command -v curl >/dev/null; then curl -fsS "$url" -o "$tmp"; else wget -qO "$tmp" "$url"; fi
grep -q "BEGIN X509 CRL" "$tmp" || { echo "not a CRL: $url" >&2; rm -f "$tmp"; exit 1; }
# .new is a sibling because rename(2) is atomic only within one filesystem;
# the grep is a cheap shape check so an HTML error page can never replace a
# good CRL (the server's own signature/expiry checks remain authoritative).
mv "$tmp" "$out"
