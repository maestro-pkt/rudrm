---
name: deploy-drm
description: Deploy the working tree's server code to the drm containers, or rebuild the test stack, and check that the new code is live.
argument-hint: "[drm|test]"
disable-model-invocation: true
---

Stack: `$ARGUMENTS` (empty means `drm`).

1. Run `git status -s` and say which uncommitted server changes will go live. Only `server/` is deployed.
   The agent and the Office add-ins need a new MSI (`/build-msi`).
2. Pick a text that only the new code contains and that survives minifying: a message, a CSS class or an
   API field, not a variable name. Without one the script can't tell old code from new.
3. Run in the background, since `drm` takes about 5 minutes and its app is down meanwhile:

   ```sh
   bash .claude/skills/deploy-drm/deploy.sh drm "<text>"
   ```

   For `test` it takes about a minute. That stack bakes the source into its image: a plain restart keeps
   the old code, so always use the script.
4. Report what it printed. `curl` on Windows can't connect (no X25519MLKEM768), so don't use it as a check.

If the script stops because of migrations, ask before running `docker compose run --rm migrate` from
`deploy/`: it changes the `drm` database. A changed `Dockerfile` or compose file needs
`docker compose up -d --build` from `deploy/` instead of a restart; ask first too.
