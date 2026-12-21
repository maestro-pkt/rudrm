# CI runner provisioning (Forgejo `act_runner`)

CI lives in `.forgejo/workflows/ci.yml`. Jobs run on **your VMs** — no hosted
runners, no Docker-in-Docker. Each runner talks to its own `rudrm-test` stack
(`tests/lib/test-stack.mjs` provisions PKI + Compose + migrate + seed itself),
so a runner needs only: git, Docker, Node ≥ 24.7, and (Windows) Rust + .NET.

## Runner model

| Label | VM | Runs |
|---|---|---|
| `ubuntu-latest` | Ubuntu 24.04 VM (to create) | unit + coverage, API, e2e |
| `windows-latest` | Windows 11 VM (`tests/vm/windows-base-vm.ps1` pattern) | `cargo test`, Office tests/smoke |

Create the Linux guests the same way as the Windows base VM (NAT + shared
repo folder + Guest Additions); install Docker Engine, Node 24.7+ (nvm or
NodeSource), and `act_runner`. The Windows guest additionally needs Rust
(MSVC linker) and .NET Framework 4.8 targeting pack / VS Build Tools.

## Register a runner

On the Forgejo instance: **Site administration → Actions → Runners → Create
new runner** (or per-repo equivalent), copy the registration token, then on
each VM:

```sh
# Ubuntu (as root or via sudo)
deploy/ci/setup-runner.sh --instance https://git.thegoobs.com --token <TOKEN> --labels ubuntu-latest
```

```powershell
# Windows (elevated)
.\deploy\ci\setup-runner.ps1 -Instance https://git.thegoobs.com -Token <TOKEN> -Labels windows-latest
```

Both scripts are idempotent, pin `act_runner`, and install it as a service.
The only secret is the runner token; tests build their own test PKI
(`pki/out-test`) per run. Re-running a script rotates nothing unless you
pass a new token.

## Secret

Add an Actions secret `DOTENV_PRIVATE_KEY` to the repo (**Settings → Actions → Secrets**): the value
from `server/.env.keys`. That file isn't in git, and the test stack can't read `server/.env` without it.

## Notes

- The Ubuntu job's `npm ci` must not use `--ignore-scripts` blindly: sharp
  and rolldown ship platform binaries. Plain `npm ci` is correct.
- `cargo llvm-cov` (approved 2026-12-21) runs in the Windows job once the
  runner image has it: `cargo install cargo-llvm-cov` then
  `cargo llvm-cov --workspace`. Left out of the workflow until the Windows
  runner exists, so the workflow stays runnable on day one.
- Slow suites (`test:slow`, `test:e2e:slow`, ~4 min of timed waits) are
  manual via `workflow_dispatch` — add a job when you want them gated.
