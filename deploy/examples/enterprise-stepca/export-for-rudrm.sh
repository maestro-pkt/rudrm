#!/bin/sh
# Writes what RUDRM's server needs from a classical CA into /out/classical/,
# in the layout make-pki.sh uses, by asking the company CA for it:
#   ca-bundle.pem               intermediate + root: who may sign a client cert
#   ca/root.crt                 the root alone (what a person imports to trust the server)
#   intermediate/intermediate.crt  the CA that issues the people's certificates
#   intermediate/intermediate.crl  its CRL (the server rereads this file)
#   server/server.{crt,key}     the web server's TLS certificate
#   users/<name>.{crt,key,p12}  sample people (p12 password: drm-dev)
# A real deployment does the same steps once, with the company's own tooling.
set -eu

CA=https://ca:9000
ROOT=/home/step/certs/root_ca.crt
PROV="--provisioner admin --provisioner-password-file /home/step/secrets/password"
OUT=/out/classical
LIFE=8760h
W=/tmp/work
mkdir -p "$W" "$OUT/ca" "$OUT/intermediate" "$OUT/server" "$OUT/users"

step_ca() { step ca "$@" --ca-url "$CA" --root "$ROOT"; }

echo "== trust"
cat /home/step/certs/intermediate_ca.crt "$ROOT" > "$OUT/ca-bundle.pem"
cp "$ROOT" "$OUT/ca/root.crt"
cp /home/step/certs/intermediate_ca.crt "$OUT/intermediate/intermediate.crt"

echo "== server certificate for $SERVER_NAME"
step_ca certificate "$SERVER_NAME" "$OUT/server/server.crt" "$OUT/server/server.key" $PROV \
  --san localhost --san 127.0.0.1 --not-after "$LIFE" --force

echo "== people"
for u in alice bob carol mallory; do
  step_ca certificate "$u@$USER_DOMAIN" "$OUT/users/$u.crt" "$OUT/users/$u.key" $PROV \
    --not-after "$LIFE" --force
  # step writes the leaf and then the CA chain; Admin -> People wants the leaf alone.
  awk '/BEGIN CERTIFICATE/ { n++ } n == 1' "$OUT/users/$u.crt" > "$W/leaf" && cat "$W/leaf" > "$OUT/users/$u.crt"
  echo drm-dev > "$W/pw"
  step certificate p12 "$OUT/users/$u.p12" "$OUT/users/$u.crt" "$OUT/users/$u.key" \
    --ca "$OUT/ca-bundle.pem" --password-file "$W/pw" --force
done

echo "== mallory leaves the company: revoke at the CA"
serial="$(step certificate inspect "$OUT/users/mallory.crt" --format json | jq -r .serial_number)"
token="$(step ca token --revoke --provisioner admin --provisioner-password-file /home/step/secrets/password \
  --ca-url "$CA" --root "$ROOT" "$serial" 2>/dev/null)"
step_ca revoke --token "$token" --reason "left the company" "$serial"

echo "== CRL"
sh /fetch-crl.sh "http://ca:9001/1.0/crl?pem" "$OUT/intermediate/intermediate.crl"
chmod -R a+rX /out
echo done
