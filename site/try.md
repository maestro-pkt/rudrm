# Try RUDRM

You can use a running RUDRM in a few minutes, with your own browser and a certificate you make on
the spot. There is nothing to sign up for.

::: warning It is a public demo
Don't type anything real or private. Use a made-up name: other visitors see it when they pick whom
to share with. Certificates last one week, and everything may be wiped at any time.
:::

## What you need

- A current version of Chrome, Edge or Firefox on a computer. The server only accepts a post-quantum
  key exchange (X25519MLKEM768), which older browsers don't offer.
- Permission to install a certificate on that computer. Work computers often block it.

## Why a certificate, and not a password

Most sites check who the server is, and then ask you to type a secret. RUDRM uses **mutual TLS**
(mTLS): while the connection is being set up, the server proves who it is with its certificate, and
your browser proves who you are with yours.

- **Nothing to type, reuse or phish.** Your private key never travels to the server. A look-alike
  site can't collect it.
- **No session to steal.** RUDRM ties each licence to the certificate that asked for it. A copied
  licence is useless without your private key.
- **Refused before the application acts.** A request without a current, enrolled certificate gets no
  content, and a revoked certificate stops working when the revocation list updates.

That matters for rights management: a creator decides who may read something, so the server must be
sure who is asking. The price is that everyone needs a certificate, and something has to issue,
renew and revoke them. That is the job of a PKI (public key infrastructure).

## The demo's infrastructure

We set up a sample PKI just so that people can try RUDRM. It is a real
[RUDRM PKI](https://pki-docs.rudrm.org) in demo mode: it gives a short-lived certificate for a
made-up address to anyone who asks. A real deployment never does that.

```mermaid
flowchart LR
  you["Your browser"]

  subgraph pki["Demo PKI"]
    root["Root CA"] --> users["Users CA"]
    root --> services["Services CA"]
    portal["Portal<br/>pki.rudrm.org<br/>pki-login.rudrm.org"]
    crl["Public files:<br/>CA certificates and<br/>revocation lists"]
  end

  app["RUDRM<br/>example.rudrm.org"]

  you -- "1. ask for a certificate" --> portal
  portal --> users
  you -- "2. sign in with it (mTLS)" --> app
  services -. "server certificate" .-> app
  users -. "who was revoked" .-> crl
  app -- "fetches every minute" --> crl
```

| Name | What it is | How you reach it |
|---|---|---|
| `rudrm.org`, `pki-docs.rudrm.org` | These pages and the PKI's | Through Cloudflare |
| `pki.rudrm.org` | Where you get a certificate | Through Cloudflare |
| `pki-login.rudrm.org` | The same portal, for signing in | Directly |
| `example.rudrm.org` | The RUDRM server | Directly |

The two "directly" names matter. A service such as Cloudflare that ends the TLS connection in the
middle can't pass your certificate on, so anything that needs it has to reach the server itself.

```mermaid
sequenceDiagram
  participant B as Your browser
  participant P as PKI portal
  participant R as RUDRM
  B->>P: A name you pick
  P->>B: Invitation for a made-up address
  B->>B: Makes the private key
  B->>P: Certificate request (no private key)
  P->>B: Certificate
  B->>B: You install the .p12 file
  B->>R: TLS handshake with your certificate
  R->>R: Checks the issuer and the revocation list
  R->>B: Signed in. A new demo visitor is added
```

## Guided tour

### 1. Ask for a certificate

Open [pki.rudrm.org](https://pki.rudrm.org). In **Your name**, type a made-up name, such as `Ada`,
and press **Get a certificate**.

![The demo portal asking for a name](/try/portal-start.jpg)

### 2. Make your key

The next page shows your made-up address, such as `ada-1f2e3d4c@demo.rudrm.org`. Press
**Make my certificate**. Your browser makes the private key itself.

![The button that makes the certificate](/try/portal-make.jpg)

### 3. Save and install it

Press **Save the file** and copy the password shown (hidden in this picture). You won't see either
again.

- **Windows, for Chrome and Edge:** open the file, choose **Current User**, type the password, and
  keep the suggested store.
- **macOS:** open the file to add it to Keychain, and type the password.
- **Firefox:** Settings → Privacy & Security → View Certificates → Your Certificates → Import.

Then **close every browser window and open the browser again**, and delete the file.

![The saved certificate with install instructions](/try/portal-save.jpg)

### 4. Check that it works

Open [pki-login.rudrm.org/me](https://pki-login.rudrm.org/me). Your browser asks which certificate
to use: pick the one with your made-up address.

![The portal showing your certificate](/try/portal-me.jpg)

### 5. Sign in to RUDRM

Open [example.rudrm.org](https://example.rudrm.org).

The demo server's own certificate comes from the demo root, which your computer doesn't know, so
**the browser warns you first**. Choose to continue (in Chrome and Edge: **Advanced**, then
**Continue**). We suggest that over installing a demo root on your computer. Then pick your
certificate. The page says who you are signed in as.

![RUDRM showing who is signed in](/try/rudrm-signed-in.jpg)

### 6. Get a second person

Sharing needs someone to share with. Repeat steps 1 to 3 with another name, such as `Ben`. Then use
each certificate in its own browser (Firefox keeps its own store), or close all windows between the
two and pick the other certificate. Ben must sign in once before Ada can choose Ben.

### 7. Protect something (as Ada)

Press **New item**. Under **Title** type `Rehearsal notes, act two`, then write a sentence or two
in **Content**, and press **Next: rules**.

![Writing the content](/try/rudrm-content.jpg)

The rules say on which devices and between which dates it can be opened, and what people can do with
it. Leave them as they are and press **Next: people**.

![Setting the rules](/try/rudrm-rules.jpg)

Choose Ben under **Person to send to**, press **Add**, then **Next: check** and
**Encrypt and create**.

![Choosing who gets it](/try/rudrm-people.jpg)

![The item after it is created](/try/rudrm-created.jpg)

### 8. Read it (as Ben)

Sign in as Ben, open **Shared with me**, and press **Open**.

![Ben's list of items](/try/rudrm-inbox.jpg)

The text is watermarked with Ben's user number and copying is blocked. The blue note is expected:
without the RUDRM agent on a managed Windows PC you get Tier D, which deters but can't stop a
screenshot.

![The protected viewer](/try/rudrm-viewer.jpg)

### 9. Take it back

Sign in as Ada again, open the item under **My content**, and remove Ben or revoke the whole item.
The [scenarios](/scenarios/) walk through more: asking for more time, sharing a part, and asking to
print.

## Next

- [What RUDRM is](/guide/) and its [honest limits](/guide/limits)
- [Run your own on one machine](/install/quick-start)
- [The PKI's documentation](https://pki-docs.rudrm.org)
