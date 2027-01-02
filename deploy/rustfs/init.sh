#!/bin/sh
# Creates the content bucket and the server's own access key, at every start, so a changed
# S3_SECRET_KEY in deploy/.env takes effect with `docker compose up -d`. The key can read, write and
# delete objects in that bucket and nothing else; only this job uses the root account.
#
# Run by: the rustfs-init service in deploy/docker-compose.yml, at every `up`. Environment:
# RUSTFS_ROOT_USER, RUSTFS_ROOT_PASSWORD, S3_ACCESS_KEY and S3_SECRET_KEY, all required.
# A bucket is a named container for objects (files) in an S3 store.

# -e: stop at the first command that fails. -u: an unset variable is an error.
set -eu
# Compose names a file for each password (NAME_FILE); it fills NAME.
for name in RUSTFS_ROOT_PASSWORD S3_SECRET_KEY; do
  eval "file=\${${name}_FILE:-}"
  [ -z "$file" ] || export "$name=$(cat "$file")"
done
# rc saves its settings in the home directory, which may not be writable in this image.
export HOME=/tmp

# The policy: three actions, on the objects of this bucket only. Not even listing them is allowed.
cat > /tmp/policy.json <<'E2'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":["arn:aws:s3:::drm-content/*"]}]}
E2

# rc is RustFS's command-line client. Give the server a short name with the root login, then make the
# bucket, the policy and the user, and tie the last two together.
rc alias set --ca-bundle /store-ca/ca.crt store https://rustfs:9000 "$RUSTFS_ROOT_USER" "$RUSTFS_ROOT_PASSWORD"
rc mb --ignore-existing store/drm-content
rc admin policy create store rudrm-content /tmp/policy.json
rc admin user add store "$S3_ACCESS_KEY" "$S3_SECRET_KEY"
rc admin policy attach store rudrm-content --user "$S3_ACCESS_KEY"
