# Dev image: installs deps and runs the Nuxt dev server with hot reload.
# Source is bind-mounted by docker-compose, so this stays minimal.
FROM node:24-bookworm-slim

# node:crypto ML-KEM/ML-DSA support needs the bundled OpenSSL 3.5+ build that
# ships with Node >=24.7 — do not downgrade this base image.
WORKDIR /app

# the openssl CLI (not just Node's bundled libssl) is used at runtime to
# parse CRLs in server/server/utils/crl.ts - node:crypto has no CRL parser.
# Debian's apt openssl build is unrelated to the PKI's own openssl:3.5
# requirement (that's about ML-DSA/ML-KEM support when *generating* certs,
# not about reading a CRL file), so no version pin is needed here.
# fonts-dejavu-core supplies the base glyph shapes server/utils/glyphfont.ts
# remaps onto per-session PUA code points (plan.md §5's scrambled font) -
# Bitstream Vera/DejaVu licensed, so nothing needs to be vendored into
# this repo as a binary asset.
RUN apt-get update && apt-get install -y --no-install-recommends \
    openssl \
    fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

EXPOSE 3000

CMD ["npm", "run", "dev"]
