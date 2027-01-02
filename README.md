# RUDRM

[![Server Unit Coverage](https://git.thegoobs.com/pest/rudrm/raw/branch/badges/server-unit.svg)](https://github.com/maestro-pkt/rudrm) [![Server Integration Coverage](https://git.thegoobs.com/pest/rudrm/raw/branch/badges/server-integration.svg)](https://github.com/maestro-pkt/rudrm) [![Server Coverage](https://git.thegoobs.com/pest/rudrm/raw/branch/badges/server-combined.svg)](https://github.com/maestro-pkt/rudrm) [![Browser App Coverage](https://git.thegoobs.com/pest/rudrm/raw/branch/badges/browser-app.svg)](https://github.com/maestro-pkt/rudrm) [![Agent Coverage](https://git.thegoobs.com/pest/rudrm/raw/branch/badges/agent.svg)](https://github.com/maestro-pkt/rudrm) [![Office Core Coverage](https://git.thegoobs.com/pest/rudrm/raw/branch/badges/office-core.svg)](https://github.com/maestro-pkt/rudrm) [![Office Add-ins Coverage](https://git.thegoobs.com/pest/rudrm/raw/branch/badges/office-addins.svg)](https://github.com/maestro-pkt/rudrm) [![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

The source is kept at <https://github.com/maestro-pkt/rudrm>.

**RUDRM** (_roo dee-ar-em_: say RU as "roo"): **R**easonable **U**se **D**igital **R**ights **M**anagement.

RUDRM lets the person who writes something decide who may read it, for how long, and whether they may
share, copy or print it, and lets readers ask for more time, share a part, clip, or ask to print
within those rules, with the creator deciding each ask. It protects text, images and documents (no audio
or video) with post-quantum cryptography. People sign in with certificates, not passwords.

It also handles long documents such as a musical theatre script: scores imported from MusicXML or
MEI (engraved with [Verovio](https://www.verovio.org/), LGPL-3.0), script styles, a contents list, and
a **My part** view that shades one character's lines and cues. A long item opens before it has all
loaded, and opens again where you left it.

Readers can keep private notes and drawings on an item. Each viewer's copy carries visible and hidden
marks, so an administrator can [trace a leaked screenshot](site/maintain/trace-a-leak.md) to the
person who viewed it.

Readers use Chrome or Edge, and can clip into Word or PowerPoint where an add-in keeps protecting
the content. An Outlook add-in for reading protected clips is built, but not yet run in real Outlook.

## CNSA 2.0 algorithms

RUDRM's own encryption uses the algorithms NSA recommends in
[CNSA 2.0](https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0_FAQ_.PDF) (ML-KEM-1024, ML-DSA-87, AES-256). Where browsers
don't offer those yet, content keys are wrapped a second time inside the browser's connection. [What is and isn't covered](site/guide/crypto.md#cnsa-2-0).

## How this was built

AI wrote much of RUDRM and the RUDRM PKI. The judgment about what to build, and
what to accept, was mine.

I have been building software systems, large and small, for more than 30 years.
I brought that experience to these two: I directed the work, questioned the
results and decided what stayed. For the PKI, each phase started from a plan I
approved, with an exit test to meet. The PKI documentation records the
[threats and accepted risks](https://pki-docs.rudrm.org/threat-model.html) and
[what was tested, including the caveats](https://pki-docs.rudrm.org/proofs.html), so
you don't have to take my word for it.

Neither project has had an independent security review. Weigh that before you
trust either one with anything that matters. If you can review them, I'd welcome
it.

What RUDRM is built from: the [software bill of materials](site/security/sbom.md).

## Two levels of protection

|              | Tier D (deterrence)                       | Tier E (enforced)                                      |
| ------------ | ----------------------------------------- | ------------------------------------------------------ |
| Reader needs | Chrome or Edge, nothing installed         | A Windows machine with the RUDRM agent                 |
| Protection   | Watermarks, copy blocking, scrambled text | The same, plus a window that screen capture cannot see |
| Limit        | Cannot stop a screenshot                  | Cannot stop a camera                                   |

## Quick start

This starts the server on one machine with a test certificate authority. The full guide, with the
choices explained, is [site/install/quick-start.md](site/install/quick-start.md).

There are two ways to do this. Pick one:

- **Option 1: `setup.ps1`**, the quick way. It does most of the work for you.
- **Option 2: manual commands**, if you want to run each step yourself.

### Option 1: `setup.ps1` (the quick way)

It asks for your server name and settings, then builds the certificates, key server, server and
Windows installer, and checks that sign-in works.

```sh
# on Linux: pwsh ./setup.ps1
.\setup.ps1
```

### Option 2: manual commands

The same by hand, with sample people.

You need Git and Docker with Compose 2.20 or newer. Running tests from the host also needs Node 24.7
or newer.

**1. Build the test certificates** (PowerShell shown; on Linux use `"$(pwd):/pki"`):

```powershell
cd pki
docker run --rm -v "${PWD}:/pki" -e HOME=/tmp --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
cd ../deploy
New-Item -ItemType Directory -Force ../pki/out/web
docker compose -f docker-compose.pki.yml run --rm --build testkit
cd ..
```

The first command makes the post-quantum hierarchy. The second is the RUDRM PKI's `testkit`: the
web server's certificate and the sample people. On Linux, prefix it with
`PKI_UID=$(id -u) PKI_GID=$(id -g)` after `mkdir -p ../pki/out/web`.

**2. Make your own settings files.** The `server/.env` in git is encrypted with the maintainers'
key, so replace it with a plain one:

```powershell
cd server
Copy-Item .env.example .env
# Compose needs the file; empty is fine
New-Item .env.keys -ItemType File
cd ../deploy
# picks the test PKI
Copy-Item local.env .env
```

**Never commit your plain `server/.env`** (it replaced the encrypted one in git): from the
repo root run `git update-index --skip-worktree server/.env` first. `setup.ps1` does this
for you.

**3. Start it** (still in `deploy/`):

```powershell
# rustfs runs as its own user, which must own its folders.
docker compose run --rm --no-deps --user 0 --entrypoint chown rustfs -R 10001:10001 /data /logs
docker compose up -d --build
# wait for "RUDRM listening" (1-3 minutes), then Ctrl+C
docker compose logs -f nuxt-mtls
docker compose run --rm migrate
# sample people: alice, bob, carol, mallory
docker compose exec -T nuxt-mtls npm run db:seed
```

**4. Sign in.** Add the server name to your `hosts` file, trust `pki/out/web/root.crt`,
import `pki/out/web/users/alice.p12` (password `drm-dev`), and open the server at its
certificate name. [Use the test certificates](site/install/pki-clients.md) has the steps.

> Rebuilding the PKI changes every certificate. Run `db:seed` again or every request answers 401.

The test PKI's keys are readable by anyone. Use it on this computer only; for real use, RUDRM takes
its certificates from a running RUDRM PKI (`setup.ps1` asks for its address and root fingerprint). See
[what each setup still needs](site/install/production-gaps.md).

### Other setups

| Setup                                       | Guide                          |
| ------------------------------------------- | ------------------------------ |
| Developing RUDRM and the RUDRM PKI together | [setup-dev.md](setup-dev.md)   |
| A public demo with one-week certificates    | [setup-demo.md](setup-demo.md) |
| Production with your organization's own PKI | [setup-prod.md](setup-prod.md) |

## Documentation

| I want to                       | Read                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| Understand how it fits together | [Architecture](site/guide/architecture.md)                                                   |
| See each exchange step by step  | [Message flows](site/guide/message-flows.md)                                                 |
| Call the API                    | [HTTP API reference](site/reference/api.md)                                                  |
| Install it                      | [Quick start](site/install/quick-start.md), [Windows installer](site/install/windows-msi.md) |
| Change settings, add people     | [Settings](site/configure/settings.md), [People](site/configure/people.md)                   |
| Run and fix it                  | [Day to day](site/run/day-to-day.md), [Troubleshooting](site/maintain/troubleshooting.md)    |
| Judge its security              | [Threat model](site/security/threat-model.md), [Honest limits](site/guide/limits.md)         |
| Test it                         | [Automated tests](site/verify/automated-tests.md), [Test plan](site/verify/test-plan.md)     |

To browse these as a website:

```sh
cd site
npm install
npm run docs:dev
```

## Repository layout

```text
server/         Web app and API (Nuxt 4)
  app/            pages, components, the decryption worker
  server/         api/, middleware/, utils/, db/
agent/          rudrm-agent and device service (Rust)
extension/      Browser extension (Manifest V3)
office-addin/   Word, PowerPoint and Outlook add-ins (C#)
pki/            Test certificate authorities
deploy/         Docker Compose, logging, policy templates, Windows installer
tests/          Unit, API and browser tests
site/           Documentation site
```

Component guides: [agent](agent/README.md), [extension](extension/README.md),
[Office add-ins](office-addin/README.md), [tests](tests/README.md), [PKI](pki/README.md).

## Contributing

[`CLAUDE.md`](CLAUDE.md) records the live design decisions and what was actually built, where it
differs from the original plan and what is missing: read it before changing a subsystem.
(`plan.md` is the historical founding plan, bannered as superseded.)

```sh
# some tests load the server's own packages
cd server
npm ci
cd ../tests
npm install
# no server needed
npm run test:unit
# API tests against their own test stack (needs Docker)
npm test
```

A server change needs a test, and a changed flow needs its diagram updated.

## License

Free and open source under the [Apache License 2.0](LICENSE).
