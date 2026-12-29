# Sample files for a public demo

Each person who signs in to a demo for the first time is given the sample owner's files under
**Shared with me**. People who signed in earlier don't get them.

1. Get a demo certificate from the PKI portal, named `Acme Safety HR`, and save its `.p12` and
   password. Note the address it shows.
2. In `deploy/.env` set `DEMO_SAMPLE_OWNER=<that address>` (beside `DEMO_ENROLL_DOMAIN`), then
   `docker compose up -d` from `deploy/`.
3. From the repository's root, post the files. The first request also adds the owner as a person:

   ```sh
   read -rs PFX_PASSPHRASE && export PFX_PASSPHRASE
   docker run --rm -e PFX_PASSPHRASE -v "$PWD:/repo:ro" -v /path/to/hr.p12:/hr.p12:ro node:24 \
     node /repo/deploy/demo/seed-samples.mjs --server https://example.rudrm.org --pfx /hr.p12
   ```

If Node can't read the `.p12`, give `--cert` and `--key` PEM files instead. If the server's
certificate comes from a CA that Node doesn't know, add `--ca <file>`.

Running it again adds only what is missing. To change a sample, delete it under **My content** (as
the owner) and run the script again. The items last five years; the certificate is only needed
while the script runs, so a new owner is needed only to add files after it expires.
