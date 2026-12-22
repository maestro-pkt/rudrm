#!/bin/sh
# One-shot (compose service proxy-cert, alpine/openssl): a TLS certificate for the admin host
# names the proxy terminates (logs.localhost), issued by the dev classical
# intermediate CA so browsers that trust the test root accept it. Kept in the proxy_certs
# volume; reissued only when missing, expiring within 30 days, or issued by a different CA
# (make-pki.sh rebuilds the CA). Not recorded in the CA's index, so it can't be revoked
# through the CRL: dev only. In production use your own certificate (deploy/README.md).
# No arguments or environment: fixed container paths (/pki read-only dev PKI,
# /certs the proxy_certs volume). The app's own mTLS listener is untouched -
# only the host names nginx terminates TLS for need this certificate.
set -eu
CA=/pki/classical/intermediate
OUT=/certs
if [ -f "$OUT/admin.crt" ] && openssl x509 -in "$OUT/admin.crt" -noout -checkend 2592000 >/dev/null \
   && openssl verify -CAfile /pki/classical/ca-bundle.pem "$OUT/admin.crt" >/dev/null 2>&1; then
  echo "proxy-cert: existing certificate still good"; exit 0
fi
umask 077
cat > /tmp/admin.ext <<EXT
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:logs.localhost
EXT
openssl ecparam -name prime256v1 -genkey -noout -out /tmp/admin.key
openssl req -new -key /tmp/admin.key -subj "/CN=RUDRM admin tools (dev)" -out /tmp/admin.csr
# Plain x509 -req (not openssl ca): unrecorded in the CA index by design -
# see header. Random serial for the same reason make-kms-certs.sh does it.
openssl x509 -req -in /tmp/admin.csr -CA "$CA/intermediate.crt" -CAkey "$CA/intermediate.key" \
  -set_serial "0x$(openssl rand -hex 16)" -days 90 -sha384 -extfile /tmp/admin.ext -out /tmp/admin.crt
cat /tmp/admin.crt "$CA/intermediate.crt" > "$OUT/admin.crt"
mv /tmp/admin.key "$OUT/admin.key"
chmod 644 "$OUT/admin.crt"; chmod 600 "$OUT/admin.key"
# nginx runs its workers as uid 101; the master (root) reads the key, so 600 root is enough.
echo "proxy-cert: issued $(openssl x509 -in "$OUT/admin.crt" -noout -enddate)"
