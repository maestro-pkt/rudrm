#!/bin/sh
# Writes what RUDRM needs for people's and browsers' certificates into /out/web/, in the layout of a
# trust directory, by asking the company CA for it:
#   root.crt                    the root alone (what a person imports to trust the server)
#   ca-bundle.pem               intermediate + root: who may sign a client cert
#   generations.json            which CA issues people's certificates, and its CRL
#   issuers/company.crt         the CA that issues the people's certificates
#   issuers/company.crl         its CRL (the server rereads this file)
#   server/server.{crt,key}     the web server's TLS certificate
#   server/admin.{crt,key}      the admin tools' certificate
#   users/<name>.{crt,key,p12}  sample people (p12 password: drm-dev)
# A real deployment does the same steps once, with the company's own tooling.
#
# Environment: SERVER_NAME / USER_DOMAIN come from the compose environment
# (the script runs inside the step-ca example container, with /out and the
# CA's own certs/secrets mounted at the fixed paths below; there are no
# arguments). Side effects: writes the whole tree under /out/web and
# revokes mallory at the CA (a real revocation, mirrored in the CRL fetched
# last). Failure modes: set -eu - a failed step/jq call stops the export
# part-way; re-running issues everything anew, and revokes the new mallory
# certificate.
#
# Run by: the export service in this folder's docker-compose.yml
# (`docker compose run --rm export`).

# -e: stop at the first command that fails. -u: an unset variable is an error.
set -eu

CA=https://ca:9000
ROOT=/home/step/certs/root_ca.crt
# Options naming the provisioner (the account that may request certificates) and its password file.
# Used below without quotes on purpose, so that the shell splits it into separate options.
PROV="--provisioner admin --provisioner-password-file /home/step/secrets/password"
OUT=/out/web
LIFE=8760h
W=/tmp/work
mkdir -p "$W" "$OUT/issuers" "$OUT/server" "$OUT/users"

# Runs a `step ca` command against this CA, trusting only its root certificate.
# Called by: the steps below.
# Arguments: the subcommand and its options. Returns: step's exit code.
step_ca() { step ca "$@" --ca-url "$CA" --root "$ROOT"; }

echo "== trust"
cat /home/step/certs/intermediate_ca.crt "$ROOT" > "$OUT/ca-bundle.pem"
cp "$ROOT" "$OUT/root.crt"
cp /home/step/certs/intermediate_ca.crt "$OUT/issuers/company.crt"
# What the server trusts to issue people's certificates (server/utils/trust.ts).
cat > "$OUT/generations.json" <<'EOF'
{"root": "root.crt", "generations": [{"id": "company", "role": "users", "state": "issuing",
  "certificate": "issuers/company.crt", "crl": "issuers/company.crl"}]}
EOF

echo "== server certificate for $SERVER_NAME"
# --san adds a name the certificate is valid for; --force overwrites files without asking.
step_ca certificate "$SERVER_NAME" "$OUT/server/server.crt" "$OUT/server/server.key" $PROV \
  --san localhost --san 127.0.0.1 --not-after "$LIFE" --force

step_ca certificate logs.localhost "$OUT/server/admin.crt" "$OUT/server/admin.key" $PROV \
  --san logs.localhost --san logs.rudrm.internal --not-after "$LIFE" --force

# mallory is the example of someone who leaves: she gets a certificate here and loses it below.
echo "== people"
for u in alice bob carol mallory; do
  step_ca certificate "$u@$USER_DOMAIN" "$OUT/users/$u.crt" "$OUT/users/$u.key" $PROV \
    --not-after "$LIFE" --force
  # step writes the leaf and then the CA chain; Admin -> People wants the leaf alone.
  awk '/BEGIN CERTIFICATE/ { n++ } n == 1' "$OUT/users/$u.crt" > "$W/leaf" && cat "$W/leaf" > "$OUT/users/$u.crt"
  # A .p12 file holds a person's certificate and key together, protected by a password, in the form
  # browsers import.
  echo drm-dev > "$W/pw"
  step certificate p12 "$OUT/users/$u.p12" "$OUT/users/$u.crt" "$OUT/users/$u.key" \
    --ca "$OUT/ca-bundle.pem" --password-file "$W/pw" --force
done

# A token is needed to revoke: step ca token mints a one-purpose JWT for
# this serial, then revoke presents it - the serial alone is not authority.
echo "== mallory leaves the company: revoke at the CA"
serial="$(step certificate inspect "$OUT/users/mallory.crt" --format json | jq -r .serial_number)"
token="$(step ca token --revoke --provisioner admin --provisioner-password-file /home/step/secrets/password \
  --ca-url "$CA" --root "$ROOT" "$serial" 2>/dev/null)"
step_ca revoke --token "$token" --reason "left the company" "$serial"

echo "== CRL"
sh /fetch-crl.sh "http://ca:9001/1.0/crl?pem" "$OUT/issuers/company.crl"
# X adds execute only to folders (and files that have it), so RUDRM can read everything here.
chmod -R a+rX /out
echo done
