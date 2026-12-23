#!/bin/sh
# Creates the content bucket and the server's own access key, at every start, so a changed
# S3_SECRET_KEY in deploy/.env takes effect with `docker compose up -d`. The key can read, write and
# delete objects in that bucket and nothing else; only this job uses the root account.
set -eu
export HOME=/tmp

cat > /tmp/policy.json <<'E2'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":["arn:aws:s3:::drm-content/*"]}]}
E2

rc alias set store http://rustfs:9000 "$RUSTFS_ROOT_USER" "$RUSTFS_ROOT_PASSWORD"
rc mb --ignore-existing store/drm-content
rc admin policy create store rudrm-content /tmp/policy.json
rc admin user add store "$S3_ACCESS_KEY" "$S3_SECRET_KEY"
rc admin policy attach store rudrm-content --user "$S3_ACCESS_KEY"
