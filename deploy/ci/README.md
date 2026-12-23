# CI runners (Forgejo Actions)

CI is `.forgejo/workflows/ci.yml` and runs on every push, on two self-hosted runners:

| Label | Runner | Runs |
|---|---|---|
| `ubuntu-latest` | Container with its own Docker daemon | unit + coverage, API, browser tests; builds the test PKI for the Windows job |
| `windows-latest` | Windows 11 VM | `cargo test`, Office tests and smoke checks |

Their configuration is in the home server's Compose repo (`docker2`), not here: `compose/apps/forgejo-runner.yml`,
`compose/apps/windows-runner.yml`, `config/forgejo-runner/`, `config/windows-runner/` and `scripts/forgejo-runners.sh`.
Its `docs/setup.md` has the install steps.

## What a job needs from its runner

**Ubuntu**

- Node 24.7 or later, git, Docker with Compose, and Chrome.
- Docker must see the checkout at the same path and publish ports on the job's `localhost`: the test stack bind-mounts
  the checkout and the tests connect to `localhost:18443`.
- One job at a time, with containers wiped and a fresh checkout (its `deploy/data-test` included) between jobs. The stack has a fixed name and ports, and each
  checkout makes a new test PKI that an old database wouldn't match.
- Jobs run as root, because the PKI containers write root-owned files.

**Windows**

- Rust (MSVC), Visual Studio Build Tools with the C++ workload and CMake, the .NET SDK, git and Node.
- UAC on, and the runner **not** elevated: three agent tests check that a normal user is refused access.

## Secret

Add an Actions secret `DOTENV_PRIVATE_KEY` to the repo (**Settings → Actions → Secrets**): the value
from `server/.env.keys`. That file isn't in git, and the test stack can't read `server/.env` without it.

## Notes

- Plain `npm ci`, not `--ignore-scripts`: sharp and rolldown need their platform binaries.
- Use `forgejo/upload-artifact` and `forgejo/download-artifact`. GitHub's v4 versions refuse to run on Forgejo.
- In a multi-line PowerShell step only the last command's exit code counts, so check `$LASTEXITCODE` after each one.
- The slow suites (`test:slow`, `test:e2e:slow`, about 4 minutes of timed waits) aren't in CI. Run them by hand.
- `setup-runner.sh` and `setup-runner.ps1` set up a runner on a separate machine. The runners above don't use them, and
  they haven't been tested.
