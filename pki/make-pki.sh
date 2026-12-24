#!/bin/sh
# Builds the RUDRM test PKI (plan.md §9): a classical ECDSA P-384 hierarchy
# for browsers, and a PQ ML-DSA hierarchy for devices/licenses. Run inside
# the openssl:3.5+ Alpine image (alpine/openssl - the plain "openssl"
# Docker Hub repo does not exist):
#
#   docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
#     alpine/openssl:latest /pki/make-pki.sh
#
# POSIX /bin/sh only (busybox ash in the container has no bash). Everything
# lands in out/ (gitignored) - delete it and re-run to start clean; this
# script always wipes out/ first.
#
# Defaults build the RUDRM test PKI. To build a different one
# (site/install/example-separate-pki.md) set these with `-e NAME=value`:
#   PKI_OUT_DIR      directory name under pki/ to write (default out)
#   PKI_ORG          O= of every certificate            (default "RUDRM Test")
#   PKI_CA_NAME      first words of every CA's CN       (default RUDRM)
#   PKI_USER_DOMAIN  the sample people are alice@<it>   (default rudrm.test)
#   PKI_SERVER_NAME  TLS name of the web server         (default drm.local)
#   PKI_SAMPLES      1 (default) builds the sample people alice, bob, carol, mallory and the
#                    sample device-01; 0 builds none of them. Then issue people with
#                    user-pki.sh and make the first administrator with SEED_ADMIN_CERT
#                    (site/install/quick-start.md)
#   PKI_ONLY         classical | pq: build only that hierarchy and leave the
#                    other in PKI_OUT_DIR alone, for a classical CA you already
#                    run (site/install/example-enterprise-pki.md)
set -eu
# Inputs: openssl-ca.cnf beside this script (its $ENV::-parameterized sections
# read the exports below), and a working openssl with ML-DSA support (Node/OpenSSL
# 3.5+ in the container). Outputs: key/cert/CSR/.p12/.crl files under $OUT
# (gitignored out/), plus the ca-bundle.pem chains a client or agent trusts.
# Failure modes: set -eu aborts at the first failed openssl call, possibly
# mid-hierarchy, leaving a partial $OUT - delete it and re-run. Rebuilding
# the PKI invalidates every enrolled fingerprint, so the server must be
# re-seeded (npm run db:seed) afterwards, or every request 401s.

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/${PKI_OUT_DIR:-out}"
CNF="$HERE/openssl-ca.cnf"
ORG="${PKI_ORG:-RUDRM Test}"
CA="${PKI_CA_NAME:-RUDRM}"
UDOM="${PKI_USER_DOMAIN:-rudrm.test}"
SRV="${PKI_SERVER_NAME:-drm.local}"
SAMPLES="${PKI_SAMPLES:-1}"
ONLY="${PKI_ONLY:-}"
case "$ONLY" in ""|classical|pq) ;; *) echo "PKI_ONLY must be classical or pq" >&2; exit 1 ;; esac

# Destructive by design: a fresh PKI is only clean if the old one is gone
# (stale serial/index state would misstate what is revoked). With PKI_ONLY
# set, only that hierarchy is wiped so the other can be an existing CA.
if [ -z "$ONLY" ]; then rm -rf "$OUT"; else rm -rf "$OUT/$ONLY"; fi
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

if [ "$ONLY" != pq ]; then
echo "== classical hierarchy (ECDSA P-384) =="

CLASSICAL="$OUT/classical"
mkdir -p "$CLASSICAL/ca" "$CLASSICAL/intermediate" "$CLASSICAL/server" "$CLASSICAL/users"
init_ca_db "$CLASSICAL/ca"
init_ca_db "$CLASSICAL/intermediate"

# root CA
openssl ecparam -name secp384r1 -genkey -noout -out "$CLASSICAL/ca/root.key"
openssl req -x509 -new -key "$CLASSICAL/ca/root.key" -sha384 -days 7300 \
  -subj "/O=$ORG/CN=$CA Classical Root CA" \
  -addext "basicConstraints=critical,CA:true" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out "$CLASSICAL/ca/root.crt"

# intermediate CA, signed by root
openssl ecparam -name secp384r1 -genkey -noout -out "$CLASSICAL/intermediate/intermediate.key"
openssl req -new -key "$CLASSICAL/intermediate/intermediate.key" -sha384 \
  -subj "/O=$ORG/CN=$CA Classical Intermediate CA" \
  -out "$CLASSICAL/intermediate/intermediate.csr"
sign_with_ca "$CLASSICAL/ca" "$CLASSICAL/ca/root.key" "$CLASSICAL/ca/root.crt" sha384 \
  "$CLASSICAL/intermediate/intermediate.csr" "$CLASSICAL/intermediate/intermediate.crt" \
  v3_intermediate_ca 5475 -

cat "$CLASSICAL/intermediate/intermediate.crt" "$CLASSICAL/ca/root.crt" > "$CLASSICAL/ca-bundle.pem"
# The admin tools behind the proxy (PROXY_TLS_DIR).
printf 'basicConstraints = critical, CA:FALSE\nkeyUsage = critical, digitalSignature\nextendedKeyUsage = serverAuth\nsubjectAltName = DNS:logs.localhost, DNS:logs.rudrm.internal\n' >/tmp/admin.ext
openssl ecparam -name prime256v1 -genkey -noout -out "$CLASSICAL/server/admin.key"
openssl req -new -key "$CLASSICAL/server/admin.key" -subj "/CN=RUDRM admin tools (dev)" -out /tmp/admin.csr
openssl x509 -req -in /tmp/admin.csr -CA "$CLASSICAL/intermediate/intermediate.crt" -CAkey "$CLASSICAL/intermediate/intermediate.key" \
  -set_serial "0x$(openssl rand -hex 16)" -days 825 -sha384 -extfile /tmp/admin.ext -out /tmp/admin.crt
cat /tmp/admin.crt "$CLASSICAL/intermediate/intermediate.crt" >"$CLASSICAL/server/admin.crt"
chmod 644 "$CLASSICAL/server/admin.crt" "$CLASSICAL/server/admin.key"
# What the server trusts to issue people's certificates (server/utils/trust.ts).
cat > "$CLASSICAL/generations.json" <<'EOF'
{"root": "ca/root.crt", "generations": [{"id": "classical", "role": "users", "state": "issuing",
  "certificate": "intermediate/intermediate.crt", "crl": "intermediate/intermediate.crl"}]}
EOF

# server TLS leaf (drm.local, localhost) - the one Nuxt's https entry presents
openssl ecparam -name secp384r1 -genkey -noout -out "$CLASSICAL/server/server.key"
openssl req -new -key "$CLASSICAL/server/server.key" -sha384 \
  -subj "/O=$ORG/CN=$SRV" \
  -out "$CLASSICAL/server/server.csr"
# The .ext file is self-contained (see sign_with_ca) because -extfile
# replaces the config's extensions. subjectAltName carries the names
# browsers actually check (CN is ignored; localhost/127.0.0.1 are the dev
# ways in), and the CRL/OCSP URLs are baked in now: renaming the server
# (PKI_SERVER_NAME) after issuance needs a reissue, not a config edit.
cat > "$CLASSICAL/server/server.ext" <<EOF
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
crlDistributionPoints = URI:http://$SRV/crl/intermediate.crl
authorityInfoAccess = OCSP;URI:http://$SRV:8888
subjectAltName = DNS:$SRV,DNS:localhost,IP:127.0.0.1
EOF
sign_with_ca "$CLASSICAL/intermediate" "$CLASSICAL/intermediate/intermediate.key" \
  "$CLASSICAL/intermediate/intermediate.crt" sha384 \
  "$CLASSICAL/server/server.csr" "$CLASSICAL/server/server.crt" \
  server_cert 825 "$CLASSICAL/server/server.ext"

# sample user identities (plan.md §9): alice (creator), bob (recipient),
# carol (unauthorized - valid cert, just never granted anything by policy),
# mallory (revoked below)
if [ "$SAMPLES" = 1 ]; then
for user in alice bob carol mallory; do
  udir="$CLASSICAL/users"
  openssl ecparam -name secp384r1 -genkey -noout -out "$udir/$user.key"
  openssl req -new -key "$udir/$user.key" -sha384 \
    -subj "/O=$ORG/CN=$user@$UDOM" \
    -out "$udir/$user.csr"
  sign_with_ca "$CLASSICAL/intermediate" "$CLASSICAL/intermediate/intermediate.key" \
    "$CLASSICAL/intermediate/intermediate.crt" sha384 \
    "$udir/$user.csr" "$udir/$user.crt" usr_cert 825 -
  openssl pkcs12 -export \
    -inkey "$udir/$user.key" -in "$udir/$user.crt" -certfile "$CLASSICAL/ca-bundle.pem" \
    -name "$user@$UDOM" -passout pass:drm-dev \
    -out "$udir/$user.p12"
done

# revoke mallory
revoke_with_ca "$CLASSICAL/intermediate" "$CLASSICAL/intermediate/intermediate.key" \
  "$CLASSICAL/intermediate/intermediate.crt" sha384 "$CLASSICAL/users/mallory.crt"
fi

# issue the CRL (empty when there are no samples)
gencrl_with_ca "$CLASSICAL/intermediate" "$CLASSICAL/intermediate/intermediate.key" \
  "$CLASSICAL/intermediate/intermediate.crt" sha384 "$CLASSICAL/intermediate/intermediate.crl"

# OCSP responder cert for the classical intermediate
openssl ecparam -name secp384r1 -genkey -noout -out "$CLASSICAL/intermediate/ocsp.key"
openssl req -new -key "$CLASSICAL/intermediate/ocsp.key" -sha384 \
  -subj "/O=$ORG/CN=$CA Classical OCSP Responder" \
  -out "$CLASSICAL/intermediate/ocsp.csr"
cat > "$CLASSICAL/intermediate/ocsp.ext" <<'EOF'
extendedKeyUsage = OCSPSigning
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
EOF
sign_with_ca "$CLASSICAL/intermediate" "$CLASSICAL/intermediate/intermediate.key" \
  "$CLASSICAL/intermediate/intermediate.crt" sha384 \
  "$CLASSICAL/intermediate/ocsp.csr" "$CLASSICAL/intermediate/ocsp.crt" \
  signing_cert 825 "$CLASSICAL/intermediate/ocsp.ext"

fi

if [ "$ONLY" != classical ]; then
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

fi

# Dev-only convenience: making the whole tree readable lets the host-side
# tools (curl, tests) read back what the container wrote. That includes the
# private keys - never point this PKI at anything real.
chmod -R a+r "$OUT"
echo "== done: $OUT =="

# Paths as the person at the host sees them (this script runs in a container that mounts pki/).
P="pki/${PKI_OUT_DIR:-out}"
cat <<MSG

NEXT STEPS

1. Trust the CA on every machine whose browser or agent will connect.
   Root certificate for browsers and the OS (people's machines):
     $P/classical/ca/root.crt
   Chain for rudrm-agent and scripts (MSI property CABUNDLE, "ca" in test clients):
     $P/classical/ca-bundle.pem
   Windows:  Import-Certificate -FilePath $P\classical\ca\root.crt -CertStoreLocation Cert:\CurrentUser\Root
   Linux:    sudo cp $P/classical/ca/root.crt /usr/local/share/ca-certificates/rudrm-root.crt && sudo update-ca-certificates
   Browsers on Linux keep their own store (certutil, or Settings > Certificates).
   The server's certificate is for the name: $SRV (also localhost, 127.0.0.1).
   Details: site/install/pki-clients.md. The PQ root ($P/pq/ca/root.crt) is not for browsers.

2. Make a certificate for each person (the server keeps no CA key). From the repo root:
     Windows:  .\pki\user-pki.ps1 add person@$UDOM
     Linux:    docker run --rm -v "\$(pwd)/pki:/pki" -e HOME=/tmp --entrypoint sh alpine/openssl:latest /pki/user-pki.sh add person@$UDOM
   It writes the key, .crt and a .p12 under $P/classical/users/ and prints the .p12 password once.
   Give the .p12 to the person, then enroll the .crt in the console (Admin > People).
   Details: site/configure/people.md.
MSG
if [ "$SAMPLES" = 1 ]; then
  echo
  echo "Sample people alice, bob, carol, mallory (revoked) and device-01 were built; .p12 password drm-dev."
  echo "They are for testing. Build with PKI_SAMPLES=0 for a real deployment."
else
  echo
  echo "No sample identities (PKI_SAMPLES=0). Make the first administrator's certificate as in step 2,"
  echo "then run db:seed with SEED_ADMIN_CERT set to it (site/install/quick-start.md)."
fi
