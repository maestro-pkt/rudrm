# To finish

Written 2026-12-23, 18:27. `main` is pushed up to `cfafa91` (credentials at rest, parts A to D).

## 1. Finish and commit the current changes

Uncommitted in `S:\DRM`:

| File | Change |
|---|---|
| `setup.ps1` | Shows build progress (step n of 6, with a clock) and waits 45 minutes, not 20. Ignores `RUDRM_KEYS_DIR` and `DRM_DATA_DIR` from the shell once the questions are answered. Removes the old `nuxt` container |
| `deploy/docker-compose.yml` | `nuxt-mtls` mounts only the files it needs, read-only. `nuxt` (the development server, which uses the database owner's account) starts only with `--profile dev` |
| `office-addin/Rudrm.PowerPoint/ClipManager.cs` | A clip whose hiding failed still counts as showing, so capture protection stays on and hiding is retried (as Word already does) |
| `CLAUDE.md`, `site/run/day-to-day.md`, `site/install/pki-clients.md` | Match the above |

Already checked:

- First-time install with these changes: worked, 7 minutes, signed in as the administrator.
- The keys went to the folder typed in setup, not to the wrong `RUDRM_KEYS_DIR` set in the shell.
- Progress stages, in PowerShell 7 and 5.1 by replaying a log, and in PowerShell 7 in that install.
- Both Office add-ins compile, 28 Office unit tests pass, the documentation builds.

Still to check (this run was interrupted, so no results):

- [ ] The server can't change its source, `package.json`, the migrations or `.env`, and a file it adds under `/app` doesn't appear in `server/`.
- [ ] Create an item and open it (license, lease, segment).
- [ ] Upgrade: with `nuxt` running from an older version, `docker compose rm -sf nuxt` removes it.
- [ ] `docker compose run --rm -T nuxt npx drizzle-kit generate --name <what>` writes the migration to `server/drizzle`.
- [ ] The server comes back after `docker compose restart nuxt-mtls`.
- [ ] The full API suite (`cd tests`, `npm test`). Last full pass: 259 passed, 15 skipped, before the Compose changes in `cfafa91` and these.
- [ ] The ticking clock in a real PowerShell window. Only the redirected output has been seen.

Then:

- [ ] Update `site/install/production-simulated.md`: its example turns `nuxt` off by hand, which is no longer needed.
- [ ] Commit, leaving out `TODO.md` and `docs/research/An_Implementation_of_a_Trusted_and_Secur.pdf`. Push only when asked.

## 2. Clean up the trial install

- [ ] The `rudrm-try` containers are still running (port 8447). In `try4\deploy`, with `COMPOSE_PROJECT_NAME=rudrm-try`: `docker compose --profile '*' down --rmi local`.
- [ ] Delete `try3`, `try4`, `a1`, `a4`, `act4.mjs`, `s1.log` and `s4.log` in `C:\Users\peste\AppData\Local\Temp\claude\s\128834317885\scratchpad`. `try4` has a copy of `server/.env.keys`, and `s4.log` has a trial certificate password.

## 3. By hand

- [ ] `S:\test\rudrm`: back up `deploy\keys\openbao\unseal\unseal.key` apart from the data. Without it nothing opens. Move `deploy\keys\openbao\recovery\recovery.key` offline.
- [ ] `S:\DRM`: run `setup.ps1` before starting this copy. When last checked, its `deploy/.env` lacked the new passwords, and Compose won't start without them.
- [ ] Build and install a new MSI on the Office PCs. They need it for the AutoRecover changes.
- [ ] PowerPoint: check the AutoRecover warning (test plan P7-94). The PowerPoint changes have only been compiled, not run in PowerPoint.
- [ ] Word: check the AutoRecover change in the installed add-in. It has only run from a test program with a stand-in for rudrm-agent.

## 4. Not tested yet

- `setup.ps1` on Linux.
- A real reboot of the machine with OpenBao. Restarting the containers works.
- The key storage tests (P9-58 to P9-62) against a stack that uses OpenBao.
- Setup's cleanup of the old unseal key after switching away from OpenBao.
- The Eviden KMS with the new passwords.
- Audit log delivery to OpenSearch with the new database account.

## 5. Known gaps, documented and not fixed

- Dragging a clip's text out of PowerPoint, and Word's undo history (`office-addin/README.md`).
- PowerPoint's AutoRecover can only be turned off by policy: `deploy/policy/office-autorecover.reg`.
- A copied `.p12` file with its password is enough to sign in as that person (threat model T-48, accepted).
- A stolen server has both the data and the keys folder (threat model T-47).

## 6. Later

- RUDRM will switch to the PKI in `S:\PKI`, and the classical PKI in `pki/` will be retired.
