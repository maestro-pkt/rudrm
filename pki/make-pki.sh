#!/bin/sh
# Builds the post-quantum half of the RUDRM test PKI (plan.md §9): the ML-DSA hierarchy for devices
# and licenses. Certificates for browsers, the web server and people are not made here: they come
# from the RUDRM PKI, which for testing is its testkit, written to <out>/web
# (deploy/docker-compose.pki.yml, site/install/pki.md). This script makes no classical CA.
#
# Run by: a person, setup.ps1 (step 5), tests/lib/test-stack.mjs and the test-pki job in
# .forgejo/workflows/ci.yml. Exits 0 when done; any other code means an openssl call failed.
#
# Terms: a CA (certificate authority) is a key that signs certificates. The root CA signs the
# intermediate CA, and that signs everything else, so the root key is rarely needed. A CSR is a
# request holding a public key and a name; a CRL is the CA's signed list of revoked certificates;
# OCSP is a service that answers "is this certificate revoked?" for one certificate at a time.
# ML-DSA is the post-quantum signature algorithm; 87 is stronger, and slower, than 65.
#
# Files written, under out/:
#   pq/ca/            root.key, root.crt
#   pq/intermediate/  the intermediate CA, its CRL, and the OCSP responder's certificate
#   pq/ca-bundle.pem  both CA certificates
#   pq/server/ pq/license/ pq/devices/   the certificates issued below
#   ek-ca/            TPM makers' certificates
#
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
# "set -e" stops the script at the first command that fails, "set -u" at the first variable that
# has no value (a typo, usually).
# Failure modes: set -eu aborts at the first failed openssl call, leaving a partial directory -
# delete it and re-run. Rebuilding invalidates device certificates and license signatures.

# HERE is this script's own folder, wherever it is called from. ${NAME:-value} means: the variable
# NAME, or this value when it is unset or empty.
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

# init_ca_db: make the files in which `openssl ca` keeps a CA's records.
# Empty index (the list of issued certificates), serial/CRL number starting at 1000 (so
# real serials never collide with the low numbers openssl checks elsewhere).
# Called by: this script, once for the root and once for the intermediate.
# Arguments: $1 = the CA's directory.
init_ca_db() {
  dir="$1"
  mkdir -p "$dir/newcerts"
  # ":" does nothing, so this line only creates the file, or empties it.
  : > "$dir/index.txt"
  echo 1000 > "$dir/serial"
  echo 1000 > "$dir/crlnumber"
}

# sign_with_ca <signer_dir> <signer_key> <signer_cert> <md> <csr> <out_cert> <extensions> <days> <extfile|->
#
# Signs a request with a CA. An extension is an extra field in a certificate, such as what its key
# may be used for. <md> is the hash name the config file wants (ML-DSA itself uses none);
# <extensions> names a section of openssl-ca.cnf; <extfile> gives them in a file instead.
# -batch answers yes to openssl's questions.
# Called by: this script, for every certificate below except the root.
# Outputs: writes <out_cert>, and a record in <signer_dir>.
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

# revoke_with_ca <signer_dir> <signer_key> <signer_cert> <md> <cert>
#
# Marks a certificate as revoked in the CA's records. It counts only once a new CRL is made.
# Not called at present.
revoke_with_ca() {
  signer_dir="$1"; signer_key="$2"; signer_cert="$3"; md="$4"; cert="$5"
  CA_DIR="$signer_dir" CA_KEY="$signer_key" CA_CERT="$signer_cert" DEFAULT_MD="$md" \
    openssl ca -config "$CNF" -revoke "$cert"
}

# gencrl_with_ca <signer_dir> <signer_key> <signer_cert> <md> <out_crl>
#
# Writes the CA's CRL from its records.
# Called by: this script, for the intermediate CA.
gencrl_with_ca() {
  signer_dir="$1"; signer_key="$2"; signer_cert="$3"; md="$4"; out_crl="$5"
  CA_DIR="$signer_dir" CA_KEY="$signer_key" CA_CERT="$signer_cert" DEFAULT_MD="$md" \
    openssl ca -config "$CNF" -gencrl -out "$out_crl"
}

# These are needed because the CA config's $ENV:: vars are evaluated for the whole
# file at load time, even by `openssl req` calls that never touch [ca].
export CA_DIR="$OUT" CA_KEY="$OUT" CA_CERT="$OUT" DEFAULT_MD="sha384"

echo "== PQ hierarchy (ML-DSA) =="

PQ="$OUT/pq"
mkdir -p "$PQ/ca" "$PQ/intermediate" "$PQ/server" "$PQ/devices" "$PQ/license"
init_ca_db "$PQ/ca"
init_ca_db "$PQ/intermediate"

# Root CA: a new key, and a certificate signed by that same key (-x509 makes a certificate at once
# instead of a request). 7300 days is 20 years. "critical" means that software which doesn't
# understand the field must refuse the certificate; CA:true lets it sign other certificates.
openssl genpkey -algorithm ML-DSA-87 -out "$PQ/ca/root.key"
openssl req -x509 -new -key "$PQ/ca/root.key" -days 7300 \
  -subj "/O=$ORG/CN=$CA PQ Root CA" \
  -addext "basicConstraints=critical,CA:true" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out "$PQ/ca/root.crt"

# Intermediate CA, signed by root: a key, a request, then the root's signature. The same three
# steps repeat for every certificate below. "-" as the last argument: no extension file.
openssl genpkey -algorithm ML-DSA-65 -out "$PQ/intermediate/intermediate.key"
openssl req -new -key "$PQ/intermediate/intermediate.key" \
  -subj "/O=$ORG/CN=$CA PQ Intermediate CA" \
  -out "$PQ/intermediate/intermediate.csr"
sign_with_ca "$PQ/ca" "$PQ/ca/root.key" "$PQ/ca/root.crt" sha384 \
  "$PQ/intermediate/intermediate.csr" "$PQ/intermediate/intermediate.crt" \
  v3_intermediate_ca 5475 -

# What a program needs to check any certificate issued here: both CA certificates in one file.
cat "$PQ/intermediate/intermediate.crt" "$PQ/ca/root.crt" > "$PQ/ca-bundle.pem"

# PQ service/server cert - reserved for a future PQ-only listener (e.g. the
# rudrm-agent-facing endpoint, if split from the browser-facing one). The
# Nuxt https entry itself presents a classical certificate from the RUDRM PKI, since
# browsers validate TLS leaf signatures classically even over hybrid-PQ KEX.
#
# The .ext file: not a CA, for server use only, where to ask about revocation, and the
# names and address it is valid for (subjectAltName). <<EOF ... EOF writes the lines between.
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

# One sample enrolled device identity (stands in for a rudrm-agent install).
if [ "$SAMPLES" = 1 ]; then
openssl genpkey -algorithm ML-DSA-65 -out "$PQ/devices/device-01.key"
openssl req -new -key "$PQ/devices/device-01.key" \
  -subj "/O=$ORG/CN=device-01.$UDOM" \
  -out "$PQ/devices/device-01.csr"
sign_with_ca "$PQ/intermediate" "$PQ/intermediate/intermediate.key" \
  "$PQ/intermediate/intermediate.crt" sha384 \
  "$PQ/devices/device-01.csr" "$PQ/devices/device-01.crt" device_cert 825 -
fi

# CRL (empty - nothing revoked on this hierarchy yet, but the server and the OCSP
# responder expect one to exist).
gencrl_with_ca "$PQ/intermediate" "$PQ/intermediate/intermediate.key" \
  "$PQ/intermediate/intermediate.crt" sha384 "$PQ/intermediate/intermediate.crl"

# OCSP responder cert for the PQ intermediate. extendedKeyUsage = OCSPSigning is what lets the
# responder answer for the CA without holding the CA's own key.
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

# "\$" below prints a dollar sign, so that the reader's shell fills in the value, not this one.
# Only for the test PKI: a real one, or one built elsewhere, has no use for testkit.
if [ "${PKI_OUT_DIR:-out}" = out ] && [ "$SAMPLES" = 1 ]; then
  cat <<MSG

NEXT, for the web server's certificate and the sample people: testkit. If you are following a guide
or setup.ps1, carry on with it, which does this; don't run it twice. Otherwise, from pki/:

  Linux, WSL, macOS and Git Bash:
    mkdir -p out/web && cd ../deploy
    PKI_UID=\$(id -u) PKI_GID=\$(id -g) docker compose -f docker-compose.pki.yml run --rm --build testkit

  PowerShell:
    New-Item -ItemType Directory -Force out/web; cd ../deploy
    docker compose -f docker-compose.pki.yml run --rm --build testkit

If mkdir says "Permission denied", out/ belongs to root. On Linux: sudo chown \$(id -u):\$(id -g) out
On a Windows drive under WSL, where chown does nothing, make out\\web in Windows instead.
MSG
fi
