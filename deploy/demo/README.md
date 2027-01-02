# Sample files for a public demo

Each person who signs in to a demo for the first time is given the sample owner's files under
**Shared with me**. People who signed in earlier don't get them, unless
`SAMPLE_CONTENT_BUTTON=1` gives them an **Add sample content** button there. (`setup.ps1` asks about it and sets both.) The files themselves
are in `docs/examples/`.

1. Get a demo certificate from the PKI portal, named `Acme Safety HR`, and save its `.p12` and
   password. Note the address it shows.
2. In `deploy/.env` set `DEMO_SAMPLE_OWNER=<that address>` (beside `DEMO_ENROLL_DOMAIN`), then
   `docker compose up -d` from `deploy/`.
3. Node can't read the portal's `.p12`, so turn it into PEM files (OpenSSL 3.5 or later), then post
   the files from the repository's root (Node 24.7 or later). The first request also adds the owner
   as a person:

   ```sh
   read -rs PFX_PASSPHRASE && export PFX_PASSPHRASE
   openssl pkcs12 -in hr.p12 -passin env:PFX_PASSPHRASE -nokeys -clcerts -out hr.crt
   openssl pkcs12 -in hr.p12 -passin env:PFX_PASSPHRASE -nocerts -nodes -out hr.key
   node deploy/demo/seed-samples.mjs --server https://example.rudrm.org --cert hr.crt --key hr.key
   ```

   `hr.key` is not encrypted: delete it when the script has finished. If the server's certificate
   comes from a CA that Node doesn't know, add `--ca <file>`.

Running it again adds only what is missing. To change a sample, delete it under **My content** (as
the owner) and run the script again. The items last five years; the certificate is only needed
while the script runs, so a new owner is needed only to add files after it expires.
