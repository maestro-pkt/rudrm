# Builds the image of the RUDRM server (Nuxt on Node.js). One file, three build stages; each
# `FROM ... AS <name>` starts one, and `docker build --target <name>` picks which to end with:
#   base  Node.js, the system packages, the npm packages and the source. Not run by itself.
#   prod  base plus a finished build; runs the real mTLS server. deploy/release.ps1 and the
#         test stack (deploy/docker-compose.test.yml) use it.
#   dev   base, running the Nuxt dev server with hot reload. deploy/docker-compose.yml uses it
#         for its `nuxt` and `nuxt-mtls` services (the latter replaces the command to build and
#         run the mTLS server), and mounts the source from the host over /app.
# server/.dockerignore lists what is never copied into the image, such as .env.keys.

# "slim" is a smaller Debian ("bookworm" is Debian 12), without compilers or manuals.
FROM node:24-bookworm-slim AS base

# node:crypto ML-KEM/ML-DSA support needs the bundled OpenSSL 3.5+ build that
# ships with Node >=24.7 — do not downgrade this base image.
# WORKDIR creates the directory and makes it the current one for everything below.
WORKDIR /app

# the openssl CLI (not just Node's bundled libssl) is used at runtime to verify
# machine certificates (server/server/utils/machine-cert.ts), and CRLs signed with
# an algorithm that server/server/utils/crl-parse.ts doesn't know, such as RSA-PSS.
# Debian's apt openssl build is unrelated to the PKI's own openssl:3.5
# requirement (that's about ML-DSA/ML-KEM support when *generating* certs,
# not about reading a CRL file), so no version pin is needed here.
# fonts-dejavu-core supplies the base glyph shapes server/utils/glyphfont.ts
# remaps onto per-session PUA code points (plan.md §5's scrambled font) -
# Bitstream Vera/DejaVu licensed, so nothing needs to be vendored into
# this repo as a binary asset.
# --no-install-recommends leaves out optional extras. The package lists are deleted in the same
# RUN because each RUN is stored as a layer: deleting them in a later one would save no space.
RUN apt-get update && apt-get install -y --no-install-recommends \
    openssl \
    fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*

# Only the two package files first: Docker reuses the result of a step while its inputs are
# unchanged, so editing source code doesn't reinstall every package. `npm ci` installs exactly
# the versions in package-lock.json.
COPY package.json package-lock.json ./
RUN npm ci

# The rest of the source.
COPY . .

# Release image (deploy/release.ps1 builds `--target prod`): the app built in, the mTLS
# entry as the command. Same tree and node_modules as dev, so `npm run db:migrate` and
# `db:seed` still work with `docker exec`. Secrets come in at run time (DOTENV_PRIVATE_KEY);
# .env.keys is in .dockerignore, and .env is the encrypted file.
FROM base AS prod
# Libraries read NODE_ENV to turn off development checks.
ENV NODE_ENV=production
# Source maps of the browser's scripts, for coverage: only the test stack asks for them.
ARG CLIENT_SOURCEMAP=
# Writes the finished server to .output/, which server.mjs loads.
RUN npm run build
# EXPOSE only documents the port; publishing it is up to whoever runs the container.
EXPOSE 8443
CMD ["npm", "run", "start"]

# Last stage = what compose builds without a target.
FROM base AS dev
EXPOSE 3000
CMD ["npm", "run", "dev"]
