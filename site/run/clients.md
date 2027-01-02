# How people reach the server

| Who                                                                     | What they use                                                   | Needs                                                                                                       |
| ----------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A reader on Tier D                                                      | Chrome or Edge                                                  | Their certificate in the browser or Windows store, and the RUDRM root CA trusted                            |
| A reader on Tier E                                                      | The agent's protected viewer, opened from the browser extension | The above, plus [rudrm-agent](/install/agent) and the [extension](/install/extension) on an enrolled device |
| A person clipping into Word or PowerPoint, or reading a clip in Outlook | The [add-ins](/install/office-addins)                           | The agent's pipe server, an enrolled device and the person's certificate in `CurrentUser\My`                |
| An administrator                                                        | The web console                                                 | An administrator account. The seed makes the first one                                                      |

The server never serves a file anyone can keep. A reader gets a short lease for each part and renews it while they read. See [How a deployment fits together](/guide/deployment-overview).

## Before the first person signs in

1. Build or supply the [PKI](/install/pki) and give the server its certificate.
2. Run `docker compose run --rm migrate`, then `npm run db:seed` (dev only) in the container.
3. [Add people](/configure/people) and issue their certificates.
4. Install the [Windows pieces](/install/windows-msi) on the PCs that need Tier E or Office.

## Test it

Follow the [manual test plan](/verify/test-plan) for the checks a script cannot do, or run the [automated suite](/verify/automated-tests).
