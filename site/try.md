# Try RUDRM

I have set up a sample RUDRM for you to try, with a sample certificate authority to go with it.
Follow the steps: you work in the real thing, with your own browser. There is nothing to sign up
for.

::: warning It is a public demo
Don't type anything real or private. Use a made-up name: other visitors see it when they pick whom
to share with. Certificates last one week, and everything may be wiped at any time.
:::

**Before you start** you need a current Chrome, Edge or Firefox on a computer that lets you install
a certificate (many work computers don't). The demo's links open in a new tab, so you can snap this
page to one side of the screen and the demo to the other. Bookmark this page: step 1 ends with a
browser restart.

Rather watch first? Steps 4 to 6 have short silent videos, recorded on a test copy.

## Step 1: Get your certificate

::: tip Only the demo asks you to do this
Steps 1 and 2 exist to give you a certificate, so that the demo can tell visitors apart. In an
organization, nobody does this by hand: IT issues each person's certificate and installs it on
their computer, and an administrator adds the person to RUDRM. Using RUDRM starts at step 3.
:::

RUDRM signs you in with a certificate instead of a password ([why](#why-a-certificate-and-not-a-password)).

1. Open [pki.rudrm.org](https://pki.rudrm.org), type a made-up name such as `Ada` under
   **Your name**, and press **Get a certificate**.

   ![The demo portal asking for a name](/try/portal-start.jpg)

2. The next page shows your made-up address, such as `ada-1f2e3d4c@demo.rudrm.org`. Press
   **Make my certificate**.

   ![The button that makes the certificate](/try/portal-make.jpg)

3. Press **Save the file** and copy the password shown (hidden in this picture). You won't see
   either again.

   ![The saved certificate with install instructions](/try/portal-save.jpg)

4. Install the file:
   - **Windows, for Chrome and Edge:** open the file, choose **Current User**, type the password,
     and keep the suggested store.
   - **macOS:** open the file to add it to Keychain, and type the password.
   - **Firefox:** Settings → Privacy & Security → View Certificates → Your Certificates → Import.
5. **Close every browser window and open the browser again**, delete the file, and come back here.

## Step 2: Check the certificate

Open [pki-login.rudrm.org/me](https://pki-login.rudrm.org/me). Your browser asks which certificate
to use: pick the one with your made-up address.

**You should see** "Yay, your certificate works!", with the serial number and expiry date. If the browser didn't ask, it isn't installed: go back to
step 1.

![The portal saying the certificate works](/try/certificate-works.jpg)

## Step 3: Sign in to RUDRM

Open [example.rudrm.org](https://example.rudrm.org) and pick the same certificate.

**You should see** who you are signed in as.

![RUDRM showing who is signed in](/try/rudrm-signed-in.jpg)

## Step 4: Open your sample files

Open [Shared with me](https://example.rudrm.org/inbox). Four files are waiting. Press **Open** on
each:

| File                                             | Try this                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| _Everybody Wants to Be a Unicorn_, a musical     | Jump around with **Contents**, choose **My part**, and add a note                              |
| Your promotion at Acme Safety Inc. (made up)     | Try to copy a line. You can read it, and that is all                                           |
| _Reasonable Rights Management_, a research paper | Highlight a paragraph, then **Share with…** → **Selected text** (needs step 7's second person) |
| A draft confidentiality agreement                | Draw on it or add a note. Only you see your notes                                              |

![The four sample files under Shared with me](/try/rudrm-samples.jpg)

::: details Watch: finding and reading the samples
<video controls muted playsinline preload="metadata" src="/try/video/walk-samples.webm" aria-label="Opening Shared with me and seeing the four samples" style="width:100%"></video>

**The musical**, with its contents list:

![The musical's contents list](/try/sample-musical-contents.jpg)

<video controls muted playsinline preload="metadata" src="/try/video/walk-musical.webm" aria-label="Reading the musical" style="width:100%"></video>

**The promotion letter:**

![The promotion letter](/try/sample-promotion.jpg)

<video controls muted playsinline preload="metadata" src="/try/video/walk-promotion.webm" aria-label="Reading the promotion letter" style="width:100%"></video>

**The research paper:**

![The research paper](/try/paper-first-page.jpg)

<video controls muted playsinline preload="metadata" src="/try/video/walk-paper-2.webm" aria-label="Reading the research paper" style="width:100%"></video>

**The draft agreement:**

![The draft agreement](/try/sample-agreement.jpg)

<video controls muted playsinline preload="metadata" src="/try/video/walk-agreement.webm" aria-label="Reading the draft agreement" style="width:100%"></video>
:::

Your user number is drawn across every page: it ties what is on screen to you. Without the RUDRM agent on a managed Windows PC you get Tier D, which deters but can't
stop a screenshot. Copying into Word or PowerPoint also needs the agent and its Office add-in.

## Step 5: Protect a document of your own

Open [Protect something new](https://example.rudrm.org/content/new).

1. Type a **Title**, such as `Rehearsal notes, act two`, write a sentence or two in **Content**, and
   press **Next: rules**.

   ![Writing the content](/try/rudrm-content.jpg)

2. The rules say on which devices and between which dates it can be opened, and what people can do
   with it. Leave them as they are and press **Next: people**.

   ![Setting the rules](/try/rudrm-rules.jpg)

3. You can leave the list of people empty for now. Press **Next: check**. The page warns that
   only you will be able to open the item: press **Continue**, then **Encrypt and create**.

**You should see** the new item.

![The item after it is created](/try/rudrm-created.jpg)

::: details Watch: protecting a document
<video controls muted playsinline preload="metadata" src="/try/video/walk-create.webm" aria-label="Protecting a new document" style="width:100%"></video>
:::

## Step 6: Look at your own content

Open [My content](https://example.rudrm.org/content) and open your item. This is the creator's
side: you can change the rules, add or remove people, and revoke the whole thing.

::: details Watch: your own content
<video controls muted playsinline preload="metadata" src="/try/video/walk-content.webm" aria-label="Opening your own item under My content" style="width:100%"></video>
:::

## Step 7: Add a second person (optional)

1. Repeat step 1 with another name, such as `Ben`. Use the two certificates in two different
   browsers (Firefox keeps its own store), or close all windows between them and pick the other one.
2. Sign in once as Ben, so that Ada can choose him.
3. As Ada, open the item under **My content**. Under **Choose a person** pick Ben, press **Add**,
   then **Save changes**.

   ![Choosing who gets it](/try/rudrm-people.jpg)

4. As Ben, open **Shared with me** and press **Open**.

   ![Ben's list of items](/try/rudrm-inbox.jpg)

   ![The protected viewer](/try/rudrm-viewer.jpg)

5. As Ada, press **Remove** beside Ben and then **Save changes**, or press **Revoke item…**.

**You should see** Ben's open viewer go blank.

The [scenarios](/scenarios/) walk through more: asking for more time, sharing a part, and asking to
print.

## If something goes wrong

When RUDRM can't sign you in, [example.rudrm.org](https://example.rudrm.org) shows the reason.

| What you see                                                                            | What to do                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The browser never asks for a certificate, or RUDRM says **Client certificate required** | Check that the certificate is installed ([step 1](#step-1-get-your-certificate)), then close every browser window and open the browser again. If you pressed Cancel when asked, do the same |
| You are signed in as the wrong person                                                   | The browser remembers your choice. Close every window and pick the other certificate, or use a second browser                                                                               |
| **Client certificate not trusted** or **revoked**                                       | The certificate may be more than a week old, or from somewhere else. Get a new one in step 1                                                                                                |
| Ben isn't in the **Choose a person** list                                               | Sign in once as Ben, then reload Ada's page                                                                                                                                                 |

A new certificate is a new person: it doesn't see what your old one created.

## How it works

### Why a certificate, and not a password

Most sites check who the server is, and then ask you to type a secret. RUDRM uses **mutual TLS**
(mTLS): while the connection is being set up, the server proves who it is with its certificate, and
your browser proves who you are with yours.

- **Nothing to type, reuse or phish.** Your private key never travels to the server. A look-alike
  site can't collect it.
- **No session to steal.** RUDRM ties each license to the certificate that asked for it. A copied
  license is useless without your private key.
- **Refused before the application acts.** A request without a current, enrolled certificate gets no
  content, and a revoked certificate stops working when the revocation list updates.

That matters for rights management: a creator decides who may read something, so the server must be
sure who is asking. The price is that everyone needs a certificate, and something has to issue,
renew and revoke them. That is the job of a PKI (public key infrastructure).

### The demo's infrastructure

I set up a sample PKI just so that people can try RUDRM. It is a real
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

| Name                              | What it is                      | How you reach it   |
| --------------------------------- | ------------------------------- | ------------------ |
| `rudrm.org`, `pki-docs.rudrm.org` | These pages and the PKI's       | Through Cloudflare |
| `pki.rudrm.org`                   | Where you get a certificate     | Through Cloudflare |
| `pki-login.rudrm.org`             | The same portal, for signing in | Directly           |
| `example.rudrm.org`               | The RUDRM server                | Directly           |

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

## Next

- [What RUDRM is](/guide/) and its [honest limits](/guide/limits)
- [Run your own on one machine](/install/quick-start)
- [The PKI's documentation](https://pki-docs.rudrm.org)
