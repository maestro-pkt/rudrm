TODO:

p: Run /ultrareview for a cloud-based multi-agent review that finds and verifies bugs in your branch — 3 free reviews left

- [ ] Ask for reviews from openrouter models looking for problems, weaknesses, accuracy of diagrams, documentation and suggestions

- [x] In guide/deployment-overview, it has an incorrect statement: "Run exactly one server process (threat model T-12). Revocation push (/api/events) and attestation nonces are held in memory. If you run a second replica, revocations won't reach viewers connected to the other replica. A shared broker such as Redis would fix this, but it isn't built."

- [x] In the /try page:
  - [x] explain that steps 1 and 2 are just getting you a key and not something that users would go through in an enterprise
  - [x] the screenshots show old editor without the ribbon and the rules screen is old too

- [ ] /content/new?step=people - didn't issue a warning when the content wasn't shared with anyone.

- [ ] in the viewer when trying to load Tier-E but the machine isn't authorized yet, the system should fall back to Tier-D.

- [x] in powerpoint the text clip has "shown to ######" above and below the text. Can the content have a forced border of the user's id similar to what was in the protected viewer?

- [x] in powerpoint the selection box is only one line tall instead of the size of the protected content. It makes grabbing the handles very difficult.

- [x] in the rudrm clips add-in, the text describing the shared text isn't clear. It should be the first x characters of the copied text. It doesn't need to say "lease renewing".

- [x] in both office addins, when trying to save the docx or pptx, the regular save dialog pops up; but after clicking save on that one a save as dialog pops up. If you choose the same filename, it asks to replace the existing file.

- [x] What is the purpose of the "Protected regions in this presentation" panel in the rudrm clips addins?

- [ ] when trying to click on a piece of protected content on a slide, it is really hard to select it. It highlights for a moment as if it was selected and then deactivates.

- [x] in the powerpoint presentation, don't save where it is still weak. rephrase it to sound more transparent. Also use the rudrm logo and adopt the rudrm color scheme.

- [x] In both the browser viewer and the protected viewer, the toolbar that has the copy to, share with, etc menu needs to be pinned to the top of the window instead of scrolling off the top. It only needs to be pinned when it would scroll off the top.

- [ ] In the viewer, how does the viewer know to should the contents and my part options? The lines that it highlights sometimes run over to either the previous or the next character's part.

- [x] in the admin menu, each sub-tab (people, devices, revocations, trace a leak, audit log) should update the url. In the audit log, the button "check the chain" should be renamed to "Verify audit log integrity"

- [ ] in word when inserting a piece of protected content, it puts shown to ##### in the header and footer which can be easily removed.

```
What I checked
- Browser tests: the 30 I ran pass. The leak-trace one fails in the headless-only browser and passes in full Chromium.
- Toolbar and admin tabs: checked directly in a browser.
- Builds: the agent compiles for Windows, and the Office core, its tests and the main add-in code compile. I didn't run the agent's or add-ins' tests.

Test these carefully
- Double save dialog: I now intercept Save and Save As so only our dialog shows. This rests on my reading of why you saw two.
- PowerPoint: check the number around all four sides, the box size, and that a clicked box stays selected.
- Word: "Shown to" is back in the locked text, as well as in the header and footer.
- My part: I think the overrun was the cue line (the line before yours), shaded a paler yellow. It now has a grey bar instead. If you still see overruns, send me a screenshot.
- Authorized clips pane: clips already in the file now show their first 60 characters. New, not yet inserted ones still show only title and range, because the add-in doesn't have their text yet.
- Deck: rebuilt with the logo and colors, but I couldn't view it here.

Your questions
- "Protected regions" panel: it lists the clips already in the file, says whether each is shown or why it's hidden, and clicking one jumps to it. It's now titled "Protected content in this … (click to go to it)".
- Contents and My part: they come from paragraph styles. Contents appears if a document has a heading (levels 1 to 3), Scene or Song. My part appears if it has a Character line.
- Extension: yes, upload 0.1.1 to the Edge store for review. Until it's approved, a PC not yet approved for Tier E still gets Tier D in the browser tab with an agent that has the `open-viewer` check (build a new MSI), after a few seconds' wait.

When you build
- Upgrade the server first, then the agent and add-ins together.
- The new Try page screenshots and video come from the local test system with a made-up user name, so look them over before publishing.
- Your uncommitted pronunciation edits ("roo dee-ar-em") are in their own commit, c3c8e92.
```

- [ ] in the office addins, why doesn't the morse code and forensic watermark come through?

```
They never reach Office because both are made by the browser viewer's way of drawing text, and the add-ins don't use it.

┌─────────────────────────┬──────────────────────────────────────────────────────────────────────────┬─────────────────────────────────────────────────────────┐
│          Mark           │                              How it's made                               │                 In Word and PowerPoint                  │
├─────────────────────────┼──────────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────────────────┤
│ Morse under each line   │ The viewer draws it behind the text, spaced to match its own line height │ Not drawn. Office lays out its own lines                │
├─────────────────────────┼──────────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────────────────┤
│ Hidden mark in text     │ Tiny letter shifts built into the viewer's one-off font                  │ Lost. Office gets plain text and uses normal fonts      │
├─────────────────────────┼──────────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────────────────┤
│ Hidden mark in pictures │ The server writes it into the picture itself                             │ Comes through, along with the visible picture watermark │
└─────────────────────────┴──────────────────────────────────────────────────────────────────────────┴─────────────────────────────────────────────────────────┘

So for text in Office, all you have is the visible user number: "Shown to" in Word, and the number around the box in PowerPoint. Anyone can crop or retype it away. The threat model already lists text in Office as an open gap.

Don't count on Trace a leak for a screenshot of Office text either. It has no hidden mark to find, and the number in Office lacks the per-opening code the viewer adds. You can still read the number yourself and look up the person, but it's only as trustworthy as any visible text.

Could it be added?
- Morse: possible but fragile. The add-in would have to follow each line as Office re-wraps it, on every edit, resize or zoom.

- Hidden mark: more promising. Word and PowerPoint can adjust the spacing of individual letters, which could carry the same kind of mark without shipping a font. It needs a new reader in Trace a leak, and I haven't tested whether it survives a screenshot.

I'd skip Morse and try the hidden mark, starting with a small Word test to see whether it can be read back from a screenshot. That needs your Windows machine to run.

```

- [ ] Why is the test coverage so low across the components? These numbers come from the report on the forgejo's repository.

Server Unit Coverage 37%
Server Integration Coverage 91%
Agent Coverage 51%
Office Core Coverage 55%

- [ ] we could start offering a container build on the ghcr.io github container registry. Which containers would we need to build/offer?

- [ ] slide 4 of the pptx presentation shows the users connecting to port 8443 and connecting directly to the rudrm server. that isn't correct any more. review all of the diagrams, flow charts and claims in the pptx for accuracy.

- [x] instead of pronouncing rudrm as roo-drum, what are some other options following the roo? I don't like the drum.

```
My pick is "roo dee-ar-em". People already say DRM letter by letter, so it sounds natural and tells them what the product is.

If you want something shorter that reads as one word:

┌───────────┬─────────────────────────────────────────┬────────────────────────────────────────────┐
│ Say it │ Feel │ Watch out for │
├───────────┼─────────────────────────────────────────┼────────────────────────────────────────────┤
│ roo-derm │ Smooth, and closest to the spelling │ "derm" suggests skin care │
├───────────┼─────────────────────────────────────────┼────────────────────────────────────────────┤
│ roo-dorm │ Solid, easy to hear over the phone │ Dormitory │
├───────────┼─────────────────────────────────────────┼────────────────────────────────────────────┤
│ roo-darm │ Open and crisp, a bit like a place name │ People may spell it "Rudarm" │
├───────────┼─────────────────────────────────────────┼────────────────────────────────────────────┤
│ roo-dram │ Punchy │ A dram of whisky │
├───────────┼─────────────────────────────────────────┼────────────────────────────────────────────┤
│ roo-dream │ Friendly and memorable │ Sounds more like a sleep app than security │
├───────────┼─────────────────────────────────────────┼────────────────────────────────────────────┤
│ roo-dim │ Short and light │ Drops the R, and "dim" isn't flattering │
└───────────┴─────────────────────────────────────────┴────────────────────────────────────────────┘

Of the one-word forms, I'd go with roo-derm.
```

- [ ] update that rudrm doesn't use device certificates, so we don't need a complete service list for the pki and when seeding the database we do not need alice's machine's certificate.
- [ ] update the screenshots for the rudrm.org landing page (site/index.md)

- [x] Add to the rudrm docs "here's a powerpoint that summarizes rudrm for your leadership"

- [x] make git.thegoobs.com auto-build and run tests
  - [x] can be done for the node backend pieces
  - [x] how would it work for the windows pieces?
  - [x] On linux and mac systems could an equivilent agent be created to safely manage Tier E access to content?
    - [ ] What about on Android and iOs?
  - [x] how would test failures be visible?

- [x] store linux vms on D:

- [x] clean up leaked forgejo token
- [x] set up push from forgejo to github
- ~~[ ] make github create the static landing page/docs site.~~

- [x] study the research papers in the research directory and brainstorm if there are concepts that would benefit rudrm

- [ ] would rudrm still protect the sensitive content from companys that "middle" TLS connections looking for malware?
- [x] add user metrics and replay to all rudrm domains
- [x] docker2 swap umami out and add matemo in. because we want to log IP addresses.
- [ ]

- [x] update/refresh the powerpoint presentation, and include how it is monitored with screenshots

- Grafana: http://127.0.0.1:13300
- OpenSearch Dashboards: http://127.0.0.1:15601

- [x] When users click the try rudrm button on rudrm.org, we want them to understand that we have set up a sample instance of rudrm for them to try out. So step 1 is them getting their own pki certificate and loading it into their browser. Step 2 is verifying that certifcate was loaded correctly pki-login.rudrm.org/me
      Step 3 is going to example.rudrm.org verifing that you are logged in

Step 4 viewing sample content (When users go to example.rudrm.com/inbox, we want them to have some sample files to view.)

- [x] unicorn musicial
- [x] promotion document from Acme Safety Inc. with your new title and compensation package (make it huge) with stocks (cite current value)
- [x] research paper about reasonable digital rights management (basically describing rudrm)
- [x] draft legal document

And step 5

- [x] creating their own protected document

Step 6 - viewing my own content Or can the steps be a tour walkthrough or something like a split screen (left side is the training doc) and right side is an iframe into the real site and the user does the steps live?

- [x] try.rudrm.com does more to explain than to say how actually try.
- [x] the pki and pki-login should provide links and 1. 2. 3. for people.

https://github.com/maestro-pkt/rudrm

- [x] Use the images in S:/images-for-script, create a script and music for a children's musical about how animals all want to be a unicorn and an older grandma thinks it is silly because "everyone knows that unicorns aren't real". The script should be ~20 pages with at least two songs. The script should be modeled stylistically after https://irp.cdn-website.com/5a3b9b8d/files/uploaded/FrozenJRDigitalShowKit_Actor-sScriptpdf.pdf This script will be entered into rudrm as an example so it is ok if the script must be entered into the rudrm editor in pieces. The important part is that the content is provide in a manner that can be entered into the rudrm content editor.

┌───────────────────┬────────────────────────────────────────────────────────────────────────────────────────────────────────┬─────────────────────────────────────────────────────────────────────┐
│ Item │ What it does │ Tested │
├───────────────────┼────────────────────────────────────────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────────────────────────────┤
│ File protection │ Stops my edit tools changing server/.env, .env.keys, package-lock.json, Cargo.lock and committed │ 12 test cases passed, and it blocked a real edit in this session │
│ hook │ migrations │ │
├───────────────────┼────────────────────────────────────────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────────────────────────────┤
│ /deploy-drm │ Restarts drm, waits until it's listening, then checks that the new code is in the build. It stops │ Worked on the test stack; not run on drm, because that takes the │
│ │ first if database migrations are pending. │ app down for about 5 minutes │
├───────────────────┼────────────────────────────────────────────────────────────────────────────────────────────────────────┼─────────────────────────────────────────────────────────────────────┤
│ /build-msi │ Runs the C# tests and the Word layout check, then builds and checks an MSI with the next version │ Refused a version that was too low; full run in progress │
│ │ number │ │
└───────────────────┴────────────────────────────────────────────────────────────────────────────────────────────────────────┴─────────────────────────────────────────────────────────────────────┘

- Starting the skills: only you can start them, by typing the command. Use /deploy-drm test for the test stack. If they aren't listed yet, restart Claude Code.
- Hook limits: it doesn't see changes made by shell commands, so it prevents accidents rather than guaranteeing protection.
- Extra change: I added a --rebuild option to tests/lib/test-stack.mjs, with a line in tests/README.md. /deploy-drm test needs it because a plain restart keeps running the old code.
- Possible cleanup: an empty file, server/.env.key, is committed in Git. It holds no secrets and looks like a typo for .env.keys. I left it alone.

The MSI run will produce version 1.1.4 with the same program code as 1.1.3, so you don't need to install it.

---

- [x] we own rudrm.org, so set it up behind traefik and add a cloudflare tunnel for it.

We now own the domain rudrm.org through cloudflare.

Develop a plan that:

- [x] adds it to our cloudflare tunnel
- [x] configures traefik in /home/me/docker2 to send \*.rudrm.org to the right places
- [x] we need pki.rudrm.org configured to point to the containers from /home/me/dev/PKI
- [x] we need pki-docs.rudrm.org configured to point to the compiled vitepress from /home/me/dev/PKI/docs. This is probably an nginx container.
- [x] we need example.rudrm.org pointed to the docker image from here. This will be the full setup.ps1
- [x] we need rudrm.org set up to point to a compiled/built vitepress from ./site. This is probably an nginx container.
- [x] configure up pki.rudrm.org for people to experiment with that offers 1 week keys
  - [x] the pki certificates should only last one week

- [x] add a "try RUDRM" link to the main page on rudrm.org. that link should take the user to a page that explains our demo setup, it explains why mTLS is necessary, explains that we have set up a sample pki infrastructure to let people try RUDRM out. Show them diagrams of the infrastructure and give them a guided tour (with screenshots) of what to type in each page.
- [x] make sure the SBOM is available as part of the rudrm.org documentation

---

- [x] Add AI guided caveat to README.md and the rudrm.org and pki-docs.rudrm.org. Explain that I have 30+ years of development experience building large and small software systems. I guided and evaluated what the AI produced; but AI was used in the development of both RUDRM and our local PKI infrastructure.

- [x] check licenses of bundled software
- [x] consider a SBOM (software bill of materials)

- [x] add LICENSE to installer

- [x] I dont love how the marketing plan changed the landing page to focus on the content owner turning content off. The point of RUDRM is to enable some back and forth between the end-user and the content creators. Yes, the content creators can turn content off whenever they want; but they can do that with any other DRM. RUDRM tries to strike a balance between what a user may want/need to do with content and the content creator maintaining awareness and control; but flexible control.

- [x] ASk for the instructions to re-enroll a device manually. It involved disabling rudrm, deleting a seed or flood and re-enabling rudrm

- [ ] What happens when Word or Powerpoint is forwarded to someone other than the recipient?

- [x] Write a setup script that walks a user through the entire setup process: optionally checks out the code or does a pull, asks questions about domain, sets up the pki, uses openbao/evian KMS, builds and starts the server, builds msi installer for that domain, asks about configuration settings along the way. The end result should be a fully functional and running RUDRM instance

- [x] A new use case for rudrm is community theater and the script licensing companies. The major companies (MTI and concord) license works, sell scripts, etc and for the newer big shows like Frozen Broadway they require that the scripts be returned. RUDRM would be a great way to license the work and as cast, crew, stage managers, etc come and go for the theater and the company to manage the back and forth.
  - [x] One thing missing from RUDRM for this to be useful is being able to annotate/markup the protected content.

- [x] The next big feature that we need to design is allowing a viewer user to annotate, draw, document, highlight, callout on top of the protected content or in the margins. The user should also be able to add additional space on the left/right of the content for additional comments (similar to ms word's review; but on both sides); also the user should be able to insert some blank space for annotations/notes above/below lines in the protected content. I like how this library looks: https://neat-annotations.syabro.com/. The user's annotated layer should be able to be saved and viewed over and over again. The annotations should survive a viewing window expiring because the user could request additional time. Keep annotations for 90 days after last access or until the protected content is deleted from rudrm.

- [x] Add an invisible watermark to the protected content.

- [x] would anything from this article (https://blog.openziti.io/effortless-docker-management-with-private-web-access) help improve the security of our pki application?
- [x] evaluate the security of this project. how content is protected and controled.

- [x] are there any fonts or web/javascript techniques that the human eye can understand but a screenshot or a photo from a phone camera wouldn't capture right?

---

## User flow diagrams

We want to create a new section of the "site" page that shows what is happening behind the scenes with RUDRM. Each scenario will show what action a user takes, how they interact with the RUDRM server, how the server works with other RUDRM components and the response to the user. We want the diagrams to be styled like archify and contain architecture, sequence, activity diagrams.

The scenarios are:

- [x] RUDRM is installed on Alice's computer that does not have TPM
  - [ ] RUDRM admin reviews the risk and rejects alice's computer

** this doesnt match functionality**

- [x] Bob sends Alice a piece of content to view
  - [x] Show what Alice can do on a non-TPM computer

- [x] RUDRM is installed on Alice's computer with TPM
  - [x] RUDRM admin approves the computer
- [x] Alice logs in and creates content and sends to Bob
- [x] Bob logs in and views content on Tier-D
- [x] Bob logs in to a computer with TPM and views content on Tier-E
- [x] Bob copies a snippet to word
- [x] Bob copies a snippet to Powerpoint
- [x] Bob requests print
  - [x] Alice approves print
    - [x] Bob prints
  - [x] Alice denies print

- [x] Suggest other scenario workflows that would exercise portions of RUDRM that haven't been shown yet.

---

- [ ] explain that a Tier-E browser/OS inside of a VM didn't detect when a screenshot was done in the host OS. From Windows 11 i was able to screenshot a Tier-E windows 11 instance inside of Virtualbox with TPM 2.0 enabled.
  - [ ] Can the protected viewer detect if it is inside of a VM?

- [x] Add license to repo and installs

```
• Use Apache 2.0 for the installer and write the LICENSE file so contributors and users deal with a single legal framework.
• Include required files in the output directory. Per the Apache License 2.0 application guidelines, the installer must drop a copy of the LICENSE file and any upstream NOTICE file into the top-level installation folder on the user's machine.
```

## names

RUDRM
Reasonable Use Digital Rights Management (RUDRM)
Reasonable Use Rights Management (RURM)
Fair Use Digital Rights Management (FUDRM)
Fair Use Rights Management (FURM)

## infrastructure

- [ ] postgres encryption? Can the KMS manage it?
- [ ] does rustfs have encryption? Can the KMS manage it?
- [x] reinsert grafana and prometheus metrics for more robust metrics collection/visualization; opensearch needs 2.5G of ram
- [x] move pki out of regular docker-compose.yml and put it in a "supporting" compose that is optional. This will force the RUDRM infrastructure to be configured to use either an enterprise or local.
- [x] revisit monitoring in @docs\monitoring.md
- [x] once testing is complete, we should have different scripts that spins up different configurations for evaluation:
  - [x] drm.local with all software
  - [x] drm.local with opentao
  - [x] drm.local with eviden kms
  - [x] drm.local with eviden kms and openhsm2
  - [x] the scenario could go through the entire starting from nothing; pki embededded in docker to fully safe, etc. that walks the user through everything. generating root certs, then what to do with it, then how to keep it safe, etc. Show best practices along the way.
  - [x] Is there anywhere in here that zero-trust principles could be added/improved?
        — [x] audited 2026-12-21: edges are already mTLS + per-request re-verification; gaps are internal (flat compose network/ambient creds, agent config override, standing admin, unauthenticated object store, partial continuous verification, root containers/Docker socket). Recorded as T-37..T-42 in site/security/threat-model.md.
  - [ ] with eventually the pki is all outside of the RUDRM configuration and the RUDRM configuration just interfaces with "existing" enterprise PKI.
  - [x] check the test coverage percentages

## App

- [x] how to delete content from my list?
- [ ] why is there a lag after approving a machine before the viewer can be used to open protected content?
- [ ] Here is the info from a protected document from /inbox: solar system
      from Alice (creator, admin) (alice@rudrm.test), on Managed device (Tier E) or Any browser (Tier D). However, when I click open this message is displayed in the browser: "This item opens in the protected viewer
      It's allowed only on a managed device, in the RUDRM protected viewer, where screenshots and recording are blocked. It isn't shown in the browser.

Opened in the RUDRM protected viewer. Look for its window." That message isn't true because the document supports Tier D and Tier E. The message should be more up front and say something about this device supporting Tier E which is more secure and allows more functionality. However click here to view the document with Tier D.

1. In the main app toolbar, make new item first, then my content, etc...
2. notifications are not bubbling up to the top toolbar. In the /admin menu, the url doesnt change when people, devices, revocations, audit log tabs are selected and none of those tabs or the main admin tab in the main toolbar show how many new items there are.

## Content editor

In /content/new, switch the editor to use TipTap.

- Is it possible to mimic the docx editor in the "See what you can build." section on tiptap.dev using only the features/components that are free?
  -- page layouts (like the docx editor)
  -- collab editing (https://www.google.com/search?q=tiptap+collaborative+editing+self-host+tutorial&sca_esv=e1affd90b3af16bf&sxsrf=AKL5yDhPJfgrhBjJDXYs7RldZ8so719LnQ%3A1798393302287&ei=1k0xa62SEYL_ptQPztmtgQg&biw=1546&bih=1981&uact=5&oq=tiptap+collaborative+editing+self-host+tutorial&gs_lp=Egxnd3Mtd2l6LXNlcnAiL3RpcHRhcCBjb2xsYWJvcmF0aXZlIGVkaXRpbmcgc2VsZi1ob3N0IHR1dG9yaWFsMgUQIRigATIFECEYoAEyBRAhGKABMgUQIRigATIFECEYoAFIqxVQjgdYnRNwAXgBkAEAmAGSAaABrgaqAQM3LjK4AQPIAQD4AQGYAgqgAtsGwgIKEAAYRxjWBBiwA8ICFxAuGNwGGLgGGNoGGNgCGMgDGLAD2AEBwgIFECEYqwLCAgUQIRifBZgDAIgGAZAGCboGBAgBGBmSBwM4LjKgB7AqsgcDNy4yuAfRBsIHBzAuOC4xLjHIBxqACAE&sclient=gws-wiz-serp)
  -- collab review (https://www.google.com/search?q=creating+the+tiptap+review+functionality+in+free+version+and+my+server&sca_esv=e1affd90b3af16bf&sxsrf=AKL5yDgJ7F4kDYeEv9dC92Z10fV4d0-AoQ%3A1798393585206&ei=8U4xa52ZDI6V5OMP4b22oQQ&biw=1546&bih=1981&uact=5&oq=creating+the+tiptap+review+functionality+in+free+version+and+my+server&gs_lp=Egxnd3Mtd2l6LXNlcnAiRmNyZWF0aW5nIHRoZSB0aXB0YXAgcmV2aWV3IGZ1bmN0aW9uYWxpdHkgaW4gZnJlZSB2ZXJzaW9uIGFuZCBteSBzZXJ2ZXJI_eUBULcNWOniAXAFeAGQAQCYAWqgAaIgqgEENTAuMrgBA8gBAPgBAZgCLaAC5xvCAgoQABhHGNYEGLADwgIOEAAY5AIY1gQYsAPYAQHCAhcQLhjcBhi4BhjaBhjYAhjIAxiwA9gBAcICBRAAGO8FwgIIEAAYiQUYogTCAggQABiABBiiBMICChAhGAoYoAEYwwTCAggQIRigARjDBMICBRAhGKABwgIFECEYnwXCAgUQIRirApgDAIgGAZAGDboGBggBEAEYCZIHBDM5LjagB4i2AbIHBDM0Lja4B9MbwgcHNy4yNS4xM8gHZ4AIAQ&sclient=gws-wiz-serp)

@docs.plus/extension-hyperlink
@docs.plus/extension-indent
@docs.plus/extension-inline-code
@docs.plus/extension-mermaid
https://github.com/radans/tiptap-drawio-extension

Look at the design at https://docen.office-open.com/document from https://github.com/DemoMacro/docen. The look that I want is the "ribbon" menu. docen is based on tiptap as well and MIT licensed so there can be significant reuse.

request screen reader transcript

?? -- collab annotations (adapt our annotations to support multiple users?)

- [x] in the /content/new each step of the document creation should update the url (content, rules, people, check and create)
- [x] in /content/new in the rules phase, switch the axises of the what people can do by device. The Tier-D and Tier-E should be column headers and each feature should be rows.
  - [x] with a select all button for each column
- [x] when creating new content, if the user doesn't share the content with anyone in the people phase, add a warning to confirm that was their intention.
- [x] nofity when new content has been shared with me and if there is content that I haven't looked at.

- [x] notifications of devices waiting for approval isn't bubbling up like requests do.
- [ ] excalidraw - excaliself.com

- [ ] benchmarks for common actions.

## viewer

- [x] wrap the viewing area in the browser with some kind of border, in light mode a thin strip of yellow all the way around and on dark mode a thin strip of black

- ~~[ ] in viewer, a citation function (tier D and E) always available by snippet or entire document~~ - annotations instead

- [x] The image watermark isn't legible.

- [x] In Tier D, the "Open in protected viewer" button is shown AND sthe RUDRM extension isn't installed message is shown. If the extension isn't installed, then the protected viewer will not work, so the button shouldn't be shown.

- [x] Why is there a limit on 30 images? The error of too many images wasn't obvious.

- [x] In the printout there is the watermark, the userid on the sides; but the morse code is missing
- [x] After selecting something from one of the menu buttons (like copy to word), the message is put right beside the button which shifts all of the other buttons to the right. The viewer should use the line below the menu (where it says "Protected viewer, capture blocked" in the protected viewer) and put the button action feedback on the left side of that line.
- [x] the protected viewer shouldn't show all of the app's options (my content, new item, shared with me, requests, admin) because those belong in the browser. Move the other buttons up to the top row of the toolbar.

- [ ] Copy failed: a clip can carry at most 10 pictures; this has X
- [x] Add the userid "watermark" to the top/bottom of the page so the userid forms a ring around the content.
- [x] move the annotation menu below the metadata and the browser extension warning.
- [x] start reading again where we left off before.
- [x] make the viewer loading a better splashscreen modal/waiting page - [ ] when the unicorn musical is loading in the protected viewer, the left margin userid scrolls down and off the page as the viewer loads more content. the left margin userid never returns, so it isn't actually protecting our content. this started when we made the change to stream the document from the server in chunks.

## agent

- [x] use RUDRM logo for agent in the taskbar
- [x] The dialog message that is displayed when the device hasn't been approved is not clear. It says "The protected viewer couldn't open. device service: this device isn't enrolled; not enrolled yet; the service is asking the server to enroll this machine (or set DeviceKey)"

## documentation

- [ ] use the information from @.agents/product-marketing.md and the landing page to better describe what RUDRM is.

- [ ] where we say the RUDRM CA, we should caveat that it is only required if you're using your own trust chain. If you certificates are "decended" from a known trusted root CA, then you dont need to install the RUDRM CA.

- [ ] on /install/windows-msi, this doesn't make sense: "Office needs TierD, and TierE needs Office: the protected viewer is the agent, and Tier E needs the enrolled device."

## PKI

## landing page

- [x] use the information from @.agents/product-marketing.md in landing and in the vitepress.
- [x] can vitepress use the landing page as well?

## Office addins

- [ ] BUG: successfully copied "test" from Alice into word; but powerpoint is saying "unknown - rudrm-agent isn't answering" "the process serving the RUDRM pipe is not rudrm-agent"
- [ ] how does office-addin work for word/ppt online?

- [ ] Offline grace - Reserved for offline Office use; not enforced yet.
- [ ] in the agent, there should be a third window that shows the lease information of whatever clip is highlighted in authorized and protected listboxes. this allows the user to know how long they can use the content
- [ ] unknown - rudrm-agent isn't answering (from powerpoint) also says rudrm-agent is not running (no pipe rudrm-agent.peste), start rudrm-agent pipe-server
- [ ] need better error messages in RUDRM office add-on when a user isn't logged in. Explain to them what to do. Do not limit the message to the existing user box in the add-in. Show a notice message
- [x] In the office add-in, when clicking on a list item in "protected regions in this document", the document should scroll to that protected item and highlight it.
- [x] Would the RUDRM approach also work with MS Outlook? Could clips or documents be shared via outlook and still validated by the RUDRM backend before the recipient would be exposed to the content? Or if the recipient wasn't authorized, a message would be displayed in place of the content?
  - [x] Answered: yes for classic desktop Outlook (third VSTO sibling to Word/PowerPoint); the email carries a key-free stub (placeholder + content/range reference, no grant/license/ciphertext) and the server validates the _reader_ (cert + device + current access) at read time — unauthorized readers see the placeholder. New Outlook / web / mobile get stub + viewer link only. Design drafted: `site/history/outlook-clip-design.md` (steps, acceptance, threat-model deltas T-30/T-18/T-43, docs+marketing updates). Not built.

- [ ] If the agent isn't running when word/powerpoint is loaded and the user opens a document with protected content, the protected content doesn't open and shows an error type message saying "[Protected content: requires RUDRM add-in] Unicorn musical - rudrm-agent is not running (no pipe rudrm-agent.admUser). Start `rudrm-agent pipe-server`." The add-in does provide a refresh and it does pick up when the rudrm agent is eventually loaded; but the content never gets updated from the error message to show the protect content.

- [ ] The web versions of office says:

```
Yes, Microsoft 365 (Office) on the web supports modern web add-ins across apps like Word, Excel, PowerPoint, and Outlook. However, it does not support legacy desktop plug-ins (such as COM or VSTO add-ins).

What Is Supported vs. Not Supported

• Web Add-ins (Supported). Built using standard web technologies (HTML, JavaScript), these run directly inside your browser's task pane and work seamlessly across web and desktop versions.

Browser Extensions (Limited/Third-Party). You can use third-party browser extensions (like Grammarly or Zotero) in Chrome or Edge while working in Office on the web, though Microsoft retired its own official "Microsoft 365 browser extension" in early 2024.
```

- [ ] So could we combine what O365 supports with a browser plugin and use its background to communicate with the rudrm-agent? Either over a named pipe or a local socket/local http server to allow the web O365 word/powerpoint/outlook to talk to the agent?

## Misc

- [ ] create a sample "authoring" app that creates protected content remotely
- [ ] LOAD TESTING of different size notezs
- [x] The tests (.\tests npm run test) are hard coded to drm.local, localhost:8443 and rudrm.test. The tests need to preconfigure themselves. It is ok if the tests require their own nuxt-mtls container with a special test configuration that listens on special ports, etc in order to prove the application is working as intended.
-

## installer

- [x] Insert some kind of license (Apache 2.0)

- [ ] The seed script is still trying to use device keys. Is that needed or valid any more?

```
seeded user alice@thegoobs.com (cert 9D6E99BBAF26D50A...)
seeded user bob@thegoobs.com (cert CF064A6005D264CC...)
seeded user carol@thegoobs.com (cert 08EA2232C33C1ADD...)
seeded user mallory@thegoobs.com (cert 6CDB98FC2E9E3EC7...)
seeded device alice-laptop (Tier E, device-01) (cert D8E5EC780AD6D524...)
```

- [x] does the msi installer bundle the msedge approved version of the extension or does it insert a policy that forces edge to download it from the store?
- [ ] How should this work in an isolated air-gapped network?

---

### TPM enhancements

Limit with the install approach: The main limit: a local administrator, which includes anyone installing it themselves, could use their machine certificate to enroll a software key and copy it to another PC. Only TPM attestation would stop that, and it's left for later. Hardware Root Of Trust and Device Identity: TPM 2.0 supports a few options for proving a TPM identity to a third party. There are tradeoffs of privacy and security here. There are ways to prove to a remote system that a key is held by a TPM, without identifying a TPM device ID—this is known as anonymous attestation. You can also do the opposite—attesting a unique device ID—which is useful for, say, an enterprise VPN that requires signing in from a company-controlled device.

- [x] in a previous conversation about creating the installer, claude said the following two topics were not covered by the existing installer. By covering the two topics, how does that improve RUDRM?
  - **TPM key attestation and PCR quote** (`NCryptCreateClaim`, AIK, EK certificate chain to the TPM vendor). Phase A proves the key is non-exportable on _some_ TPM only by trusting enrollment. This needs its own plan.
  - **Authenticode-signing rudrm-agent and the MSI.** The add-in checks the install path instead.

Your response:

```

Both close the same gap. Tier E currently trusts the enrolled device and the installed agent on the strength of enrollment and an install path. These two features would let the server and the add-ins check those claims.

TPM key attestation and PCR quote

What changes today:

- The device service makes a TPM key and the server checks its signatures. Nothing proves the key lives in a real TPM, so software that sends a self-made ECDSA key is accepted.
- DEVICE_REQUIRE_TPM=1 therefore only proves that a key was presented.
- Enrollment (admin approval, or a valid company machine certificate) is the only thing standing behind the claim that the key is non-exportable.

Key attestation (EK chain to the vendor, AIK, NCryptCreateClaim):

- The server can verify that the device key is non-exportable and held by a genuine TPM from a known vendor.
- An emulated or software-only "device" can no longer enroll or auto-admit.
- A leaked machine certificate alone would no longer be enough to enroll a fake device.
- The check happens at enrollment and can be repeated at the 90-day re-verification.

PCR quote:

- It proves the machine's boot state at lease time, using a fresh nonce.
- The server could refuse Tier E leases when Secure Boot is off, test-signing or kernel debugging is on, or the boot chain differs from policy.
- That targets the kernel-level capture tools and tampered OS that the docs name as a limit of Tier E.

What it doesn't change:

- It is a boot-time measurement, not runtime protection. Malware that loads after boot isn't caught.
- The recipient's own root certificate and proxy can still tamper with the page in the viewer (T-20).
- A phone camera still works.

Authenticode-signing the agent and the MSI

What changes today: The add-ins and the device service identify the agent by its install location (HKLM\...\InstallDir). That depends on Program Files staying write-protected. It says where the file is, not who built it or whether it was altered.

With signing:

- The device service and the add-ins can check publisher and integrity before they trust a peer. The pipe server already does this in the other direction for Word and PowerPoint, so the two sides would match.
- A replaced or patched rudrm-agent.exe is detected, and the device service can refuse to sign for it.
- A signed binary can be allow-listed through WDAC or AppLocker, and unsigned lookalikes can be blocked.
- The MSI installs without "unknown publisher" warnings, so Intune or GPO deployment is realistic.

What it doesn't change: A local admin recipient can still tamper with the machine. Signing only holds up when paired with measured boot and WDAC, which is where the two features meet.

Net effect

Together they turn "the device and agent are probably genuine" into something the server can verify. That makes Tier E's claims narrower and more honest, and it matters most for an enterprise buyer comparing RUDRM with vendors that have hardware-backed attestation. Neither feature adds new content protection by itself.

Signing is the cheaper one: it needs a certificate and a few verification calls. TPM attestation is a larger piece of work, because it needs vendor EK chain handling and a quote verifier on the server.

```

# Free code signing for Open Source projects

```
https://signpath.org/
```

- [ ] need a privacy policy which should be pretty easy.

---

### Extension enrollment info

Microsoft assigned the extension ID haladcckmbghcakifkgfmkkldpfpjbei. I built a customer installer that uses it as the Edge extension ID: deploy/msi/out/rudrm-1.0.0.msi. I haven't installed it, and I haven't committed anything since the last commit. It passed check-msi.ps1.

What the 1.0.0 installer does:

- Native host: com.rudrm.agent.json allows only chrome-extension://haladcckmbghcakifkgfmkkldpfpjbei/.
- Policy: with Tier E and browser-policy writing on, it writes the Edge server policy under that ID and adds it to ExtensionInstallForcelist.
- Dev extension: it doesn't include the unpacked extension or the dev ID. Your dev copy, with jhkem…, won't work with this installer.
- Chrome: there's no Chrome ID yet, so it writes no Chrome extension policy.

The force-install only works once the listing is published. Until then Edge can't fetch the extension from the store URL. The installer's -EdgeExtensionId option writes that entry, so installs made before publication will pick the extension up automatically once the listing goes live. Policy refreshes about every 90 minutes, or you can use Reload policies on edge://policy.

To test the store copy before it's public: you can't load it unpacked. The ID's public key is for the store build, and a force-install entry also blocks loading an unpacked copy. Use the dev installer (0.9.7) for testing until publication.

Run the 1.0.0 installer with SERVER=https://drm.local:8443. The server policy value has to match the page's origin exactly, port included.

Extension status
RUDRM Tier E Helper Version 0.1.0
Live

Update

Unpublish
RUDRM Tier E Helper Extension logo
Category Productivity
Visibility Hidden
Languages English (United States)
Extension identity
You can share the direct link and Store ID to help customers find your app in the Store:

URL
https://microsoftedge.microsoft.com/addons/detail/haladcckmbghcakifkgfmkkldpfpjbei
Store ID
0RDCKBQGJWH7
CRX ID
haladcckmbghcakifkgfmkkldpfpjbei
Public key
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAzBaTF+HrKorZsktbldSU JUbFQNbuFcfYlNcODwJtB4q5MY9bCMUh0OeIUSSb0FTa263IEeDjuBwD5JsBJNrA iVZ9PYty8x3EbslF3tKlRF68TgGK6vObGzv6NtS/EE2DMm28BXP7pF8WWZyV6hlU lrLjsVfnYvIEr5+LESWLeUiSxDkG2XcVRz6BSjID4f+xH31b2bL+rfizoW99sFs2 /qe7abV10Fjgn3OXNSZyjniwCfU1S7/Qakx7EkkdP+JlNqYh0he77vSxXvYQMzxa 1UilmqpITe+e0gq5eeNUwIUyAIpDS6UWR0h4gOyQo8drbERjswrshC6a1dyEmLDC OQIDAQAB
Product ID
73eda842-69a4-4657-9cd9-2a2a06841add

---

which skill generated the @docs\threat-model.md?
Read docs\threat-model.md (180 lines)

I can't tell from the file. docs/threat-model.md has no skill header, no generator note and no "generated by" line. It describes itself as the "Milestone 9 review, started 2026-12-08".

CLAUDE.md calls it the milestone 9 review and doesn't mention a skill either. The findings are numbered T-01 to T-28, each with a fix and a regression test in tests/api/p9-hardening.test.ts. That looks like hand-written work, updated across many sessions, not the output of one skill run.

The two security skills available here (security-auditor and security-review) don't fit. security-auditor persists its results to SECURITY_FINDINGS.md, which isn't this file.

brand-voice:brand-voice-enforcement
✔ brand-voice:discover-brand locked
✔ brand-voice:guideline-generation tokens

✔ design:accessibility-review
✔ design:design-critique
✔ design:design-handoff
✔ design:design-system
✔ design:research-synthesis
✔ design:user-research
✔ design:ux-copy

claude-md-management:claude-md-improver

[x] competitor-profiling
✔ competitors project
✔ content-strategy
product-marketing

[x] security-auditor
[ ] system-analysis

`/security-auditor`

Not covered:

- The rest of agent/src, the Office add-ins, deploy/policy and the PKI scripts were not reviewed.
- trivy's vulnerability scanner crashed on site/.vitepress/cache, so only its secret and misconfiguration scanners ran, and site/ was skipped.
- The previous audit's full read of server/server/\*\* was not repeated.

I haven't changed any code. Do you want me to make the Dockerfile non-root and upgrade drizzle-orm?

---

❯ /security-audit

I'll run the skill's read-only planner first, so you can see the cost and the questions before I start any agents.

Ran 1 shell command

A full audit of RUDRM is large, so I haven't started any agents. The planner is read-only and found 77 units across 514 files. It used the threat model at site/security/threat-model.md.

Plan, in order

1. Unit review plus second check: 84 agents, about 1.5 h.
2. Cross-unit pass, round 1: 5 agents, plus 1 for checking its new findings.
3. Dependency check: 10 agents, plus 1 for checking.
4. Cross-unit pass, round 2 with context: 5 agents, plus 1 for checking.
5. Lifecycle pass (sessions, tokens, grants, leases): 18 agents, plus 1 for checking.
6. Dependency parsers (sharp, parse5): 2 agents, plus 1 for checking.
7. Variant search: up to 10 agents, plus 1 for checking.
8. Chain step: 1 agent if two or more primitives turn up.
9. Final report.

Total: about 141 agents, 4 at a time, for about 2.6 h at medium effort.

Caveats

- Source only: no code runs, so nothing is confirmed by reproduction.
- No container detected: the skill recommends a disposable container or VM, because the agents read the repo and can run commands as you. You can continue on the host if you choose.
- Skipped files: the planner skipped 14 generated files and 27 large data files, so those aren't reviewed.
- No history lens: no commit is named as a security fix, so the history lens won't run.
- Uncommitted changes: SECURITY_FINDINGS.md is already modified in your working tree. The audit writes to a separate output directory, so I won't touch it.

Questions for you

1. Scope: do you want the full audit (about 141 agents), or a cheaper subset?
   - Unit review plus second check only: 84 agents.
   - Plus the lifecycle pass: adds 19 agents. It fits RUDRM best, because it covers licenses, leases and attestation nonces.
2. Network: may the dependency check send public package names and versions to OSV and the public registries?
3. Dependency source: may round 2 fetch the source of up to 5 recommended dependencies, such as iron-webcrypto and dompurify, and the parser step up to 3 (sharp, parse5)? These are registry archives with no install scripts.
4. Trusted systems: do any other repositories issue tokens or headers this code trusts? The proxy and OpenBao/KMS configs are already in this repo.
5. Second pass: do you want a second unit pass (about 26 more agents)? I'd skip it unless you want maximum coverage.

My recommendation is the unit review plus second check, round 1 of the cross-unit pass, and the lifecycle pass. Add the dependency steps if you approve the network access. Which option do you want?

```

```

- [x] Before the public launch: replace the placeholder source link https://example.com/rudrm-source in site/index.md and site/.vitepress/config.ts with the public repository URL
