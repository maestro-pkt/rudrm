TODO:

- each user should have a unique 7 digit random user number
- Add a ui that create new users, creates their pki, downloads their cert/key. Do not automatically import the certificates into a browser. Also add the new user to the list of users available in step 3 (people) of protect something new. How does Step 3 know which users can receive content?
- can the watermark put the user number on the sides of the text vertically
- can the watermark be morse code of the user number between the text lines in a slightly lighter shade.
- how are the keys separated from the content in the backend? does postgress need any at-rest encryption or cell-level encryption paired with Vault?
- when switching to a different window or tab and viewing a piece of shasred content, the content disappears and never returns. This isn't very usable. Can the content return or automatically be re-requested when focus is restored to the tab?
- Both Tier D and Tier E were able to be screenshotted by Greenshot's capture region functionality
- Add to the pptx documentation screenshots of Alice creating a new shared piece of content, going through the steps to share it with Bob and include diagrams of all of the messages being passed between the various components. Show when things get stored in postgress and rustfs, show when those get queried, etc. Show Bob retreiving the content on a Tier D and a Tier E client and highlight the differences in the slides.

None of the SAST tools (semgrep, gitleaks, cargo-audit and the rest) are installed. So instead of a scan, I read all of server/server/\*\* by hand, plus the compose file, the extension and the agent's pipe and viewer code.

Findings:

- High: the database and object store are open to the network. Postgres (drm/drm) and RustFS (drm-rustfs-secret) listen on every network interface, not just this machine; I confirmed this on the running stack. Anyone who can reach the host can write to the database. Together with any enrolled cert, that means reading any item's plaintext by giving themselves recipient rows. They can also make anyone an admin, swap a device's public key to fake attestation, and rewrite the audit chain. The fix is a few lines: bind those ports to 127.0.0.1 and move the credentials into the encrypted .env.
- Medium: Word's COM interface exposes clip plaintext. A locked content control stops editing, not reading. Your own test, tests/manual/word-phase7.ps1:58, reads the clip's text through Word.Application with PowerShell. Any recipient allowed to clip can dump an unwatermarked copy that survives revocation. The threat model doesn't list this. The best fix is to render clips as pictures instead of text.
- Low:
  - The agent's pipe accepts any program named WINWORD.EXE, wherever it lives.
  - The CSP adds a hash for every inline script on a page, including any an attacker manages to inject.
  - The audit hash chain has no key, so someone with database access can rewrite it, and deleting the newest rows goes unnoticed.
  - When a share is re-checked, only its tier is compared, not its segment range.
  - share.post.ts doesn't validate the shape of the share range before checking rights.
- Dependencies: npm audit flags drizzle-orm (High), tar (High) and quill (Low), plus image-size (High) in the presentation build. None can be reached at runtime here: drizzle's advisory needs dynamic SQL identifiers and this code has none, tar is build-time only, and the image-size issue is in the slide-deck tool.

Ruled out by testing: I suspected the dev server on port 3000 might serve .kms/kek.bin or .env.keys. I requested those paths on the running stack, checking only status codes and sizes. Every path returned 404 or the normal HTML page, never the file. Other suspects I ruled out are listed in the report.

Not covered: the agent's 195 Rust crates and the add-ins' NuGet packages weren't checked for known vulnerabilities, because no scanner for them is installed. I also didn't review the MSI or the policy templates.

I haven't changed any code. Should I make the compose-file fix and add the COM-read issue to the threat model as T-21?
