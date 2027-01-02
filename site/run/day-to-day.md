# Day to day

| Task                                                              | Command (from `deploy/`)                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start / stop                                                      | `docker compose up -d` / `docker compose down`                                                                                                                                                                                                                                                                                                            |
| Pick up server code changes                                       | `docker compose restart nuxt-mtls` (rebuilds)                                                                                                                                                                                                                                                                                                             |
| UI work with hot reload                                           | http://localhost:3000: start the dev server with `docker compose -f docker-compose.yml -f docker-compose.debug.yml --profile dev up -d nuxt` (add your `COMPOSE_FILE` files). It has no mTLS, so API calls that need a cert fail. Don't run it on a real installation: it signs in as the database owner and can change the code the server is built from |
| New migration after editing `schema.ts`                           | `docker compose run --rm --no-deps -T nuxt npx drizzle-kit generate --name <what>`, then `docker compose run --rm migrate`                                                                                                                                                                                                                                |
| Install an npm package                                            | `docker compose run --rm --no-deps -T nuxt npm install <pkg>`, then `docker compose stop nuxt-mtls`, `docker compose run --rm --no-deps -T nuxt-mtls npm ci` and `docker compose start nuxt-mtls` (it can't change `package.json` itself; `node_modules` is the `nuxt_mtls_node_modules` directory under `DRM_DATA_DIR`)                                  |
| Add or remove a person                                            | Invite or disable them in the certificate portal, and enroll the `.crt` or remove them under Admin → People                                                                                                                                                                                                                                               |
| Tests                                                             | `cd tests; npm test`, the suites provision and tear down their own `rudrm-test` stack; no manually started stack needed                                                                                                                                                                                                                                   |
| Reset the database                                                | `docker compose down`, delete the `postgres_data` directory under `DRM_DATA_DIR` (default `deploy/data`), `up`, migrate, seed                                                                                                                                                                                                                             |
| Reach Postgres, RustFS, OCSP, metrics or OpenSearch from the host | Not published by default. Add `-f docker-compose.yml -f docker-compose.debug.yml` to the compose command; it publishes them on 127.0.0.1 (`$env:POSTGRES_HOST_PORT=15432` if Windows reserves 5432)                                                                                                                                                       |
| Monitoring                                                        | `docker compose --profile opensearch up -d`, then http://127.0.0.1:5601 ([Monitoring](/monitor/metrics))                                                                                                                                                                                                                                                  |

After rebuilding the PKI, re-run `db:seed` and restart `nuxt-mtls`, because every certificate
fingerprint has changed.

**Dev is not secure, by design:**

- The KEK is `server/.kms/kek.bin`.
- Every CA key is on disk unencrypted.
- The database and object store passwords in `deploy/local*.env` are published. `setup.ps1` generates
  its own ([Database and object store passwords](/configure/settings#database-and-object-store-passwords)).
  They aren't published to the host, but a container on the same Compose network can use them.
- Device keys are PEM files.

Use dev on a trusted machine only.

---

## Adding music

In a new item, **Insert, Music** takes a score exported from notation software: MusicXML (`.mxl` or
`.musicxml`) or MEI. Choose the parts and bars, check the preview, and **Insert**. Bars are counted
from the start of the file, so a pickup bar is bar 1.

Each line of music becomes a picture, so it is encrypted and watermarked like any other, and a page
can break between lines. The score file isn't stored. To change the parts or bars, delete the
pictures and import again. Readers can't select, search or have the lyrics read aloud.

## Writing a script

The style list has **Scene**, **Song**, **Character**, **Dialogue**, **Stage direction** and **Lyric**.
Pressing Enter after a character's name starts their dialogue, and after a lyric another lyric.

In the viewer, these styles are what make **Contents** and **My part** appear: there is nothing to
switch on. **Contents** is listed when the document has a heading (levels 1 to 3), a scene or a song,
and jumps to it. **My part** is listed when it has a **Character** line. Pick one or more characters
(someone playing several parts picks each of them) and each is shaded in its own colour, with a grey
bar beside the line before each speech, as a cue. A name line such as `ELSA, ANNA:` counts for both.
A speech ends at the next name, heading or plain paragraph; stage directions and music don't end it,
so **Lyric** lines after a name, and the music pictures inside a speech, are shaded too. A song
heading that names its singer (for example `Song: ELSA`) gives the lyrics and music after it to them.
Music inserted with **Insert, Music** is more exact: where the score writes the singer's name above the
staff (`MABEL:`), **My part** shades just the bars that person sings, up to the next name. Music
inserted before this was added has to be inserted again. **ALL** counts as every character; other group
names (`ALL ANIMALS`) are parts of their own.
In Word and PowerPoint clips the styles keep their weight and slant, not their indents.
