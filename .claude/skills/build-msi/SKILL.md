---
name: build-msi
description: Run the Office add-in checks, then build and check a new MSI for the test VM with the next version number.
argument-hint: "[version]"
disable-model-invocation: true
---

Version: `$ARGUMENTS` (empty means the last one built, plus one).

1. If `agent/` changed, run `cargo test` there first. Tests that need `pki/out/pq/devices/device-01.key`
   fail where that file is missing: say so, and don't count them as passed.
2. Run in the background (about 3 minutes), adding `-Version <version>` if one was given:

   ```sh
   pwsh -NoProfile -File .claude/skills/build-msi/build.ps1
   ```

   It opens Word for the layout check. If Word is already open, ask the user to close it: never close it
   for them. `-SkipWord` leaves the check out; say so in the report.
3. Report the full path of the MSI and what was and wasn't checked. If the server must be updated first
   (`/deploy-drm`), say that too.

Never install the MSI or the device service on this machine: it is for the test VM. There: close Word,
PowerPoint and Outlook, run the MSI, sign out and back in.

The defaults bake in `https://drm.example.com` and the test PKI's `pki/out/web/ca-bundle.pem`. For another
server give `-Server` and `-CaBundle`.
