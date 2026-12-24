#!/bin/sh
# Builds the post-quantum half of the RUDRM test PKI (plan.md §9): the ML-DSA hierarchy for devices
# and licenses. Certificates for browsers, the web server and people are not made here: they come
# from the RUDRM PKI, which for testing is its testkit, written to <out>/web
# (deploy/docker-compose.pki.yml, site/install/pki.md). This script makes no classical CA.
# Run inside the openssl:3.5+ Alpine image (alpine/openssl):
#
#   docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
#     alpine/openssl:latest /pki/make-pki.sh
#
# POSIX /bin/sh only. Everything lands in out/ (gitignored); pq/ and ek-ca/ are wiped first.
#
# Defaults build the RUDRM test PKI. To build a different one set these with `-e NAME=value`:
#   PKI_OUT_DIR      directory name under pki/ to write (default out)
#   PKI_ORG          O= of every certificate            (default "RUDRM Test")
#   PKI_CA_NAME      first words of every CA's CN       (default RUDRM)
#   PKI_USER_DOMAIN  domain of the sample device        (default rudrm.test)
#   PKI_SERVER_NAME  name in the CRL and OCSP addresses (default drm.local)
#   PKI_SAMPLES      1 (default) builds the sample device-01; 0 doesn't
set -eu
# Failure modes: set -eu aborts at the first failed openssl call, leaving a partial directory -
# delete it and re-run. Rebuilding invalidates device certificates and license signatures.

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/${PKI_OUT_DIR:-out}"
CNF="$HERE/openssl-ca.cnf"
ORG="${PKI_ORG:-RUDRM Test}"
CA="${PKI_CA_NAME:-RUDRM}"
UDOM="${PKI_USER_DOMAIN:-rudrm.test}"
SRV="${PKI_SERVER_NAME:-drm.local}"
SAMPLES="${PKI_SAMPLES:-1}"

# Destructive by design: a fresh PKI is only clean if the old one is gone (stale serial and index
# state would misstate what is revoked). <out>/web is testkit's and is left alone.
rm -rf "$OUT/pq" "$OUT/ek-ca"
mkdir -p "$OUT"

# TPM maker certificates (the server's DEVICE_EK_CA_DIR): seed the committed
# snapshot beside this script, so a fresh PKI can verify TPMs at once and a
# rebuild puts the bundled list back (extra *.pem/*.crt files are wiped with
# $OUT, as before). Refresh the snapshot with pki/tpm-makers.ps1, which
# downloads Microsoft's TrustedTpm.cab. No snapshot file = no ek-ca, as before.
if [ -f "$HERE/tpm-makers.pem" ]; then
  mkdir -p "$OUT/ek-ca"
  cp "$HERE/tpm-makers.pem" "$OUT/ek-ca/tpm-makers.pem"
fi

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

# Seed a CA database: empty index, serial/CRL number starting at 1000 (so
# real serials never collide with the low numbers openssl checks elsewhere).
init_ca_db() {
  dir="$1"
  mkdir -p "$dir/newcerts"
  : > "$dir/index.txt"
  echo 1000 > "$dir/serial"
  echo 1000 > "$dir/crlnumber"
}

# sign_with_ca <signer_dir> <signer_key> <signer_cert> <md> <csr> <out_cert> <extensions> <days> <extfile|->
#
# `-extensions NAME` and `-extfile FILE` are mutually exclusive in how
# openssl ca resolves them: with -extfile, NAME would be looked up as a
# *section inside extfile*, not in the main -config file. So when an
# extfile is given it must be fully self-contained (own
# basicConstraints/keyUsage/etc, not just subjectAltName) and -extensions
# is omitted entirely.
sign_with_ca() {
  signer_dir="$1"; signer_key="$2"; signer_cert="$3"; md="$4"
  csr="$5"; out_cert="$6"; ext="$7"; days="$8"; extfile="$9"
  if [ "$extfile" = "-" ]; then
    CA_DIR="$signer_dir" CA_KEY="$signer_key" CA_CERT="$signer_cert" DEFAULT_MD="$md" \
      openssl ca -batch -config "$CNF" -extensions "$ext" -days "$days" \
        -in "$csr" -out "$out_cert"
  else
    CA_DIR="$signer_dir" CA_KEY="$signer_key" CA_CERT="$signer_cert" DEFAULT_MD="$md" \
      openssl ca -batch -config "$CNF" -days "$days" \
        -extfile "$extfile" -in "$csr" -out "$out_cert"
  fi
}

revoke_with_ca() {
  signer_dir="$1"; signer_key="$2"; signer_cert="$3"; md="$4"; cert="$5"
  CA_DIR="$signer_dir" CA_KEY="$signer_key" CA_CERT="$signer_cert" DEFAULT_MD="$md" \
    openssl ca -config "$CNF" -revoke "$cert"
}

gencrl_with_ca() {
  signer_dir="$1"; signer_key="$2"; signer_cert="$3"; md="$4"; out_crl="$5"
  CA_DIR="$signer_dir" CA_KEY="$signer_key" CA_CERT="$signer_cert" DEFAULT_MD="$md" \
    openssl ca -config "$CNF" -gencrl -out "$out_crl"
}

# needed because the CA config's $ENV:: vars are evaluated for the whole
# file at load time, even by `openssl req` calls that never touch [ca].
export CA_DIR="$OUT" CA_KEY="$OUT" CA_CERT="$OUT" DEFAULT_MD="sha384"

echo "== PQ hierarchy (ML-DSA) =="

PQ="$OUT/pq"
mkdir -p "$PQ/ca" "$PQ/intermediate" "$PQ/server" "$PQ/devices" "$PQ/license"
init_ca_db "$PQ/ca"
init_ca_db "$PQ/intermediate"

# root CA
openssl genpkey -algorithm ML-DSA-87 -out "$PQ/ca/root.key"
openssl req -x509 -new -key "$PQ/ca/root.key" -days 7300 \
  -subj "/O=$ORG/CN=$CA PQ Root CA" \
  -addext "basicConstraints=critical,CA:true" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out "$PQ/ca/root.crt"

# intermediate CA, signed by root
openssl genpkey -algorithm ML-DSA-65 -out "$PQ/intermediate/intermediate.key"
openssl req -new -key "$PQ/intermediate/intermediate.key" \
  -subj "/O=$ORG/CN=$CA PQ Intermediate CA" \
  -out "$PQ/intermediate/intermediate.csr"
sign_with_ca "$PQ/ca" "$PQ/ca/root.key" "$PQ/ca/root.crt" sha384 \
  "$PQ/intermediate/intermediate.csr" "$PQ/intermediate/intermediate.crt" \
  v3_intermediate_ca 5475 -

cat "$PQ/intermediate/intermediate.crt" "$PQ/ca/root.crt" > "$PQ/ca-bundle.pem"

# PQ service/server cert - reserved for a future PQ-only listener (e.g. the
# rudrm-agent-facing endpoint, if split from the browser-facing one). The
# Nuxt https entry itself presents the classical server cert above, since
# browsers validate TLS leaf signatures classically even over hybrid-PQ KEX.
openssl genpkey -algorithm ML-DSA-65 -out "$PQ/server/server.key"
openssl req -new -key "$PQ/server/server.key" \
  -subj "/O=$ORG/CN=rudrm-agent-svc.local" \
  -out "$PQ/server/server.csr"
cat > "$PQ/server/server.ext" <<EOF
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
crlDistributionPoints = URI:http://$SRV/crl/intermediate.crl
authorityInfoAccess = OCSP;URI:http://$SRV:8889
subjectAltName = DNS:rudrm-agent-svc.local,DNS:localhost,IP:127.0.0.1
EOF
sign_with_ca "$PQ/intermediate" "$PQ/intermediate/intermediate.key" \
  "$PQ/intermediate/intermediate.crt" sha384 \
  "$PQ/server/server.csr" "$PQ/server/server.crt" \
  server_cert 825 "$PQ/server/server.ext"

# license-signing cert (server/utils/pqc.ts signs ML-DSA-65 licenses with this)
openssl genpkey -algorithm ML-DSA-65 -out "$PQ/license/license-signing.key"
openssl req -new -key "$PQ/license/license-signing.key" \
  -subj "/O=$ORG/CN=$CA License Signer" \
  -out "$PQ/license/license-signing.csr"
sign_with_ca "$PQ/intermediate" "$PQ/intermediate/intermediate.key" \
  "$PQ/intermediate/intermediate.crt" sha384 \
  "$PQ/license/license-signing.csr" "$PQ/license/license-signing.crt" \
  signing_cert 1825 -

# one sample enrolled device identity (stands in for a rudrm-agent install)
if [ "$SAMPLES" = 1 ]; then
openssl genpkey -algorithm ML-DSA-65 -out "$PQ/devices/device-01.key"
openssl req -new -key "$PQ/devices/device-01.key" \
  -subj "/O=$ORG/CN=device-01.$UDOM" \
  -out "$PQ/devices/device-01.csr"
sign_with_ca "$PQ/intermediate" "$PQ/intermediate/intermediate.key" \
  "$PQ/intermediate/intermediate.crt" sha384 \
  "$PQ/devices/device-01.csr" "$PQ/devices/device-01.crt" device_cert 825 -
fi

# CRL (empty - nothing revoked on this hierarchy yet, but the responder/
# middleware code path should exercise both hierarchies identically)
gencrl_with_ca "$PQ/intermediate" "$PQ/intermediate/intermediate.key" \
  "$PQ/intermediate/intermediate.crt" sha384 "$PQ/intermediate/intermediate.crl"

# OCSP responder cert for the PQ intermediate
openssl genpkey -algorithm ML-DSA-65 -out "$PQ/intermediate/ocsp.key"
openssl req -new -key "$PQ/intermediate/ocsp.key" \
  -subj "/O=$ORG/CN=$CA PQ OCSP Responder" \
  -out "$PQ/intermediate/ocsp.csr"
cat > "$PQ/intermediate/ocsp.ext" <<'EOF'
extendedKeyUsage = OCSPSigning
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
EOF
sign_with_ca "$PQ/intermediate" "$PQ/intermediate/intermediate.key" \
  "$PQ/intermediate/intermediate.crt" sha384 \
  "$PQ/intermediate/ocsp.csr" "$PQ/intermediate/ocsp.crt" \
  signing_cert 825 "$PQ/intermediate/ocsp.ext"

# Dev-only convenience: making the whole tree readable lets the host-side
# tools (curl, tests) read back what the container wrote. That includes the
# private keys - never point this PKI at anything real.
chmod -R a+r "$OUT"
echo "== done: $OUT =="

P="pki/${PKI_OUT_DIR:-out}"
cat <<MSG

NEXT STEP, for testing: the web server's certificate and the sample people, from the repository root:
  Linux:    mkdir -p $P/web && PKI_UID=\$(id -u) PKI_GID=\$(id -g) TESTKIT_DIR=../$P/web docker compose -f deploy/docker-compose.pki.yml run --rm --build testkit
  Windows:  New-Item -ItemType Directory -Force $P/web; \$env:TESTKIT_DIR="../$P/web"; docker compose -f deploy/docker-compose.pki.yml run --rm --build testkit
For real use, certificates come from a running RUDRM PKI (site/install/pki.md).
MSG
