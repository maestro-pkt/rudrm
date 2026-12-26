#!/usr/bin/env bash
# Provision an act_runner service on Ubuntu/Fedora (idempotent).
# Usage: deploy/ci/setup-runner.sh --instance https://git.thegoobs.com --token <TOKEN> --label ubuntu-latest
#
# Arguments (all optional except --instance and --token):
#   --instance <url>   Forgejo base URL; --token <t> runner registration token
#                      (Site administration -> Actions -> Runners)
#   --label <label>    runner label jobs schedule on (default ubuntu-latest)
#   --name <name>      runner name (default "<hostname>-rudrm")
# Environment:
#   ACT_RUNNER_VERSION pinned download version (default 0.2.13) - pinned so a
#                      runner VM cannot silently pick up a new release.
# Side effects: downloads /usr/local/bin/act_runner (only if absent, so a
# re-run keeps the installed binary), writes /etc/act_runner, installs and
# starts the act_runner systemd unit as root (the test suites need Docker).
# Failure modes: unknown arg / missing instance-or-token / unsupported arch
# exit 2 before touching the system; missing docker or Node < 24.7 exit 1.
# Run by: an administrator, as root, on a new runner machine (deploy/ci/README.md). Not run in CI.

# -e: stop at the first command that fails. -u: an unset variable is an error.
# -o pipefail: a pipeline fails if any command in it fails, not only the last.
set -euo pipefail

# Read the options. "$1" is the option and "$2" its value; `shift 2` drops both and moves on.
INSTANCE="" TOKEN="" LABEL="ubuntu-latest" NAME="$(hostname)-rudrm"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --instance) INSTANCE="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
[[ -n "$INSTANCE" && -n "$TOKEN" ]] || { echo "--instance and --token are required" >&2; exit 2; }

# ${NAME:-value} means: NAME if it is set and not empty, else value.
ACT_RUNNER_VERSION="${ACT_RUNNER_VERSION:-0.2.13}"
ARCH="$(uname -m)"
# The downloads name processors differently from uname.
case "$ARCH" in
  x86_64) RUNNER_ARCH="amd64" ;;
  aarch64|arm64) RUNNER_ARCH="arm64" ;;
  *) echo "unsupported arch: $ARCH" >&2; exit 2 ;;
esac

# `command -v` finds a program on the PATH. curl -f fails on an HTTP error instead of saving the
# error page, -sS hides progress but not errors, and -L follows redirects.
if ! command -v act_runner >/dev/null 2>&1; then
  echo "downloading act_runner v${ACT_RUNNER_VERSION} (${RUNNER_ARCH})…"
  curl -fsSL -o /usr/local/bin/act_runner \
    "https://codeberg.org/forgejo/runner/releases/download/v${ACT_RUNNER_VERSION}/act_runner-${ACT_RUNNER_VERSION}-linux-${RUNNER_ARCH}"
  chmod +x /usr/local/bin/act_runner
fi

# Prerequisites the suites need (Docker for the test stack, Node >= 24.7).
command -v docker >/dev/null || { echo "docker is required on this runner (see deploy/ci/README.md)" >&2; exit 1; }
node -e "const [a,b]=process.versions.node.split('.').map(Number); if(!(a>24||(a===24&&b>=7))){console.error('Node >= 24.7 required');process.exit(1)}" \
  || { echo "install Node >= 24.7 (nvm/NodeSource) and re-run" >&2; exit 1; }

# Register only once: .runner holds the credentials act_runner generated;
# re-registering would mint a second runner under the same name.
mkdir -p /etc/act_runner
# register writes .runner where it is run from, and the service reads it from here.
cd /etc/act_runner
# The service is started with this file, so it has to exist. An edited one is left alone.
[[ -f config.yaml ]] || act_runner generate-config > config.yaml
if [[ ! -f .runner ]]; then
  act_runner register --no-interactive \
    --instance "$INSTANCE" --token "$TOKEN" --name "$NAME" --labels "$LABEL"
fi

# Written wholesale (not edited in place) so a re-run converges the unit to
# this exact content; Restart=always + WantedBy make it survive reboots.
cat > /etc/systemd/system/act_runner.service <<EOF
[Unit]
Description=Forgejo act_runner (RUDRM CI)
After=network.target docker.service
Requires=docker.service

[Service]
ExecStart=/usr/local/bin/act_runner daemon --config /etc/act_runner/config.yaml
WorkingDirectory=/etc/act_runner
Restart=always
User=root

[Install]
WantedBy=multi-user.target
EOF

# Have systemd read the new unit, then start it now (--now) and at every boot (enable).
systemctl daemon-reload
systemctl enable --now act_runner
echo "act_runner '$NAME' registered for label '$LABEL' and running."
