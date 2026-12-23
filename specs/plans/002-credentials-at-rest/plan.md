# Plan: remaining must-fix items from the 2026-12-23 evaluation

Status: A to D are built (2026-12-23). In PowerPoint an add-in can't turn AutoRecover off, so D is a
warning and an optional policy there.

| Item                                           | Can we fix it?                      | What stays                                                 |
| ---------------------------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| 1. Certificate files can be copied             | No: accepted limitation             | See the end of this plan                                   |
| 2. Office AutoRecover keeps readable copies    | Word: yes. PowerPoint: to be tested | Another program inside Office can still read what is shown |
| 3. Fixed passwords; unseal key beside the data | Yes                                 | Someone who controls the running server                    |

Build order: A, B, C, D. Each is its own commit with tests, and each is useful alone.

## A. Generated passwords (item 3)

Today Postgres is always `drm`/`drm` and RustFS always `drm-rustfs-secret` (`deploy/docker-compose.yml`,
`server/.env.example`). Neither is published outside the Compose network, so this matters once
something else on that network is compromised.

1. Compose reads `POSTGRES_PASSWORD`, `S3_ACCESS_KEY` and `S3_SECRET_KEY` from `deploy/.env`, and has no
   default for the secrets. It passes `DATABASE_URL` and the S3 values to the server; values already in
   the environment win over `server/.env`. `local*.env` and `test.env` set the development values.
2. The audit shipper and the Postgres exporter get their own database roles: read `audit_log`, and
   read statistics.
3. `setup.ps1` generates the values on a new install. On an existing one it changes the Postgres
   password in the running database first, then writes `deploy/.env`, then restarts, and signs in to check.
4. The server gets a RustFS access key that reaches only the content bucket, not the root one. Rerunning
   setup can replace it.
5. The two tests that hard-code the RustFS secret read it from the environment.

Test: a fresh setup, and a rerun over an existing install, on a throwaway copy. Both must open content
made before the change.
Check first: that RustFS takes a new root secret from its environment over existing data.

## B. Keep the unseal key away from the data (item 3)

Today `openbao_init/init.json` (unseal key and root token) is in the same data folder as `openbao_data`,
Postgres and RustFS. A copy of that one folder opens everything.

1. Use OpenBao's `static` seal, which unseals at start from a 32-byte key file. This also ends the
   "sealed after a reboot" step.
2. Keep that file in a new `RUDRM_KEYS_DIR`, outside `DRM_DATA_DIR`. `setup.ps1` asks where, refuses a
   path inside the data folder, and prints it in the summary.
3. After first setup, revoke the root token. The recovery key goes to the administrator to store offline;
   it can make a new root token when one is needed. `openbao-init` must then do its configuration only
   while it has a root token.
4. Existing installs: back up, then migrate with `bao operator unseal -migrate`, check that content opens,
   and only then remove `init.json`.

Limits: the key file is still on the same machine, so this protects a copied data folder or backup, not
a stolen server. Backups made before the change still contain the old key; destroy them.

Test: `p9-kms.test.ts` against a migrated store; content made before the migration opens; a copy of the
data folder alone stays sealed.

## C. OpenBao changes the database password (item 3, OpenBao installs only)

1. OpenBao's database engine owns the password of a limited account (a "static role") and changes it
   daily. The owner account stays separate, for migrations and for OpenBao itself.
2. The server asks OpenBao for the current password when it opens a database connection, with the
   certificate sign-in it already uses. Its OpenBao policy gains that one read.
3. The KMS and key-file options keep the generated password from A.

Needs B first: with a sealed OpenBao the server couldn't open database connections at all. RustFS is not
covered: OpenBao has no engine for it, and the third-party MinIO plugin is unproven with RustFS.

Test: rotate the password while the suite runs; nothing fails. A dumped old password is refused.

## D. Office AutoRecover (item 2)

1. Word: while a document shows protected content, the add-in sets `Options.SaveInterval` to 0, which
   turns AutoRecover off, and restores the person's value afterwards. The old value is kept in the
   registry so a crash doesn't leave AutoRecover off for good.
2. PowerPoint: find out whether an add-in can do the same. If not, use step 4 and say so.
3. Fail closed: if AutoSave or AutoRecover can't be turned off, show the placeholder and the reason.
   Today a failure to turn off AutoSave is ignored.
4. Add AutoRecover settings for Word and PowerPoint to `deploy/policy`, off unless the organization
   chooses them. The registry names must be taken from Microsoft's Office templates, not from memory.
5. Try turning off drag and drop in Word the same way.

Cost to people: the setting covers all of Word, so other open documents have no AutoRecover while a
protected clip is showing. The add-in must say so.

Test: real Word and PowerPoint with a one-minute interval. Insert a clip, wait, and search the
AutoRecover folder for the clip's text. It must be found before the change and not after.

## Out of scope: copied certificate files (item 1)

Decided 2026-12-23: accepted as a limitation. RUDRM signs people in with a certificate and has no second
factor, so whoever holds a person's `.p12` and its password is that person. It is listed in
`site/guide/limits.md`.

## Documentation

Each part updates its pages in the same commit: settings, key backends, backup, people, Office add-ins,
the limits table and the threat model (T-18, T-37, and a new accepted row for item 1).

---

## can openbao manage and rotate the passwords for rustfs and postgresql using its database secrets engine?

Yes for PostgreSQL. Not for RustFS, at least not with that engine. I checked the vendors' documentation and our code, but haven't tried any of this.

PostgreSQL: a good fit

OpenBao can own a database account's password and change it on a schedule (a "static role"). For RUDRM:

- The server signs in to OpenBao with its certificate, as it does now, and asks for the current password when it opens a database connection. No password sits in a file for that account.
- The server uses a limited account. The owner account stays separate, for database upgrades and for OpenBao itself.
- OpenBao can also create a throwaway account per session (a "dynamic role"), but one fixed account is simpler and does the job here.

RustFS: no built-in support

The engine covers databases only: PostgreSQL, MySQL/MariaDB, Cassandra, InfluxDB and Valkey. RustFS is file storage.

- There's a third-party plugin for MinIO, but I found nothing saying it works with RustFS. I wouldn't put unproven code inside the system that guards your master key.
- RustFS has its own access keys, whose secrets can be changed. setup.ps1 could create one limited to the content bucket and replace it when you rerun setup.

Trade-offs

- It only covers OpenBao installs. The Eviden KMS and key-file options still need generated passwords, so part A is needed either way.
- OpenBao becomes essential for everything. Today, if it's sealed, content won't open but the rest of the site works. With this, the server can't open new database connections either. That makes automatic unsealing (part B) a prerequisite.
- The gain is moderate. A leaked password or old backup soon stops working, but someone who controls the server can still ask OpenBao for the current one.

My recommendation (updated 2026-12-23, doc cleanup)

1. Part A: generated passwords for every install — **built** in the working tree when this
   note was written (`deploy/postgres/`, `deploy/rustfs/`, migration 0023 and
   `tests/api/p9-credentials.test.ts` were untracked at that point; check `git status`
   before relying on T-37's "partly fixed"). The RustFS bucket-limited key idea above is
   **not** built.
2. Part B: move the unseal key and unseal automatically — **not built**.
3. Part C: let OpenBao change the server's database password daily (OpenBao installs only)
   — **not built**.
4. Part D: Office AutoRecover — **not built** (no `SaveInterval`/AutoRecover-off code yet;
   see threat model T-18).

B, C and D above remain open work; this plan is not archived.
