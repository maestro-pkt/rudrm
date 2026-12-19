# Day to day

| Task                                                              | Command (from `deploy/`)                                                                                                                                                                            |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start / stop                                                      | `docker compose --profile pki up -d` / `docker compose --profile pki down`                                                                                                                          |
| Pick up server code changes on :8443                              | `docker compose --profile pki restart nuxt-mtls` (rebuilds)                                                                                                                                         |
| UI work with hot reload                                           | http://localhost:3000 (no mTLS, so API calls that need a cert fail)                                                                                                                                 |
| New migration after editing `schema.ts`                           | `docker compose exec -T nuxt-mtls npx drizzle-kit generate --name <what>`, then `npm run db:migrate` the same way                                                                                   |
| Install an npm package                                            | `docker compose exec -T nuxt-mtls npm install <pkg>` (`node_modules` is a container volume)                                                                                                         |
| Add or remove a person                                            | `.\pki\user-pki.ps1 add\|remove <email>`, then enrollthe `.crt` under Admin → People                                                                                                                |
| Tests                                                             | `cd tests; npm test` (about 10 s, stack must be up and seeded)                                                                                                                                      |
| Reset the database                                                | `docker compose down`, `docker volume rm drm_postgres_data`, `up`, migrate, seed                                                                                                                    |
| Reach Postgres, RustFS, OCSP, metrics or OpenSearch from the host | Not published by default. Add `-f docker-compose.yml -f docker-compose.debug.yml` to the compose command; it publishes them on 127.0.0.1 (`$env:POSTGRES_HOST_PORT=15432` if Windows reserves 5432) |
| Monitoring                                                        | `docker compose --profile pki --profile opensearch up -d`, then http://127.0.0.1:5601 ([Monitoring](#monitoring))                                                                                   |

After rebuilding the PKI, re-run `db:seed` and restart `nuxt-mtls`, because every certificate
fingerprint has changed.

**Dev is not secure, by design:**

- The KEK is `server/.kms/kek.bin`.
- Every CA key is on disk unencrypted.
- Postgres (`drm`/`drm`) and RustFS (`drm-rustfs`/`drm-rustfs-secret`) use fixed passwords.
  They aren't published to the host, but anything on the compose network can reach them.
- Device keys are PEM files.

Use dev on a trusted machine only.

---
