# Android and iOS: design note

Status: **proposed 2026-12-25, nothing built.** It rests on reading the code and on web sources.
Nothing has been tried on a phone or tablet.

## Summary

- **Tier D** should work in Chrome on Android and in Safari on iOS. Test both before saying so.
- **Tier E** needs a native app. Android can keep the Tier E promise, a window that screen capture
  can't see. On iOS that part is uncertain.
- **Don't require an app for everything on mobile.** A creator who wants an app marks the item
  Tier E only.

## Tier D in a mobile browser

The viewer uses ordinary web features, so the risks are mostly in signing in.

|                                         | Android (Chrome)                                             | iOS and iPadOS                                                                                                                                            |
| --------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client certificate                      | A `.p12` installed in system settings works, by user reports | Safari works. Chrome and Edge [reportedly can't use installed certificates](https://twocanoes.com/knowledge-base/google-chrome-smart-card-support-on-ios) |
| TLS (`X25519MLKEM768` only)             | Current Chrome supports it                                   | Expected to need iOS 26 or later                                                                                                                          |
| The PKI's `.p12` (AES-256-CBC, SHA-256) | Older Android versions may refuse it                         | Expected to work on iOS 18 or later                                                                                                                       |

Not confirmed: whether Edge on Android can use the certificate. `TLS_ALLOW_CLASSICAL_KEX=1` would
let older devices connect, but it is for debugging only and isn't the answer here.

The protection is weaker than on a desktop:

- A screenshot takes two buttons, and the phone can read the text out of the image, so the
  scrambled font doesn't help.
- The viewer blocks `contextmenu` and keyboard shortcuts, but has nothing specific for the iOS
  long-press menu.
- The viewer has no screen-size rules apart from print, so expect layout problems on narrow screens.

## Tier E in an app

The app does what `rudrm-agent` and its protected viewer do on Windows: it hosts `/viewer/<id>` in a
web view, holds the lease keys, decrypts, and answers the page's bridge messages (`host-info`,
`attest`, `tier-e-lease-key`, `tier-e-unwrap`, `decrypt`, `wipe`).

Work on the server side:

- The page finds its host through `window.chrome.webview`. The app has to provide that object, or
  the page has to accept a second kind of bridge.
- Device enrollment and attestation expect a TPM key beside the ML-DSA key. Android and Apple device
  proofs need their own verification.

### Android

A good fit.

- `FLAG_SECURE` [blocks screenshots and screen recording](https://ptkd.com/journal/android-flag-secure-prevent-screenshots).
- Android Keystore gives hardware-backed keys, and Key Attestation can report the boot state and
  which app holds the key.
- A web view app can use the client certificate from the system KeyChain.

### iOS

Possible, with a gap.

- App Attest and the Secure Enclave
  [cover device proof](https://developer.apple.com/documentation/devicecheck/establishing-your-app-s-integrity).
- The app has to import the `.p12` itself. It can't use one installed in Settings.
- There is no general public API that blocks screenshots. The common workaround depends on
  undocumented behavior of password fields. A
  [public video-layer option](https://github.com/mo5tone/ScreenGuard) might work for rendered
  pages, untested.
- Device management can turn screenshots off on managed devices. App Attest doesn't report that
  policy, so the server would have to trust that it is applied.

On both, a camera still works, and a rooted or jailbroken device that gets past attestation defeats
the protection.

## App only, or mobile browsers too?

| Item allows   | Desktop         | Mobile                           |
| ------------- | --------------- | -------------------------------- |
| D, or E and D | Browser, as now | Browser, or the app if installed |
| E only        | Windows agent   | App only                         |

Requiring an app for Tier D on mobile isn't recommended:

- It can't be enforced. The server knows a browser is mobile only from what the browser says, and
  "Request desktop site" changes that. Only attestation proves the app, which makes the item Tier E.
- It gives up "nothing installed", the main advantage of Tier D.
- It means two more codebases, app store review and keeping up with operating system releases.

Name the mobile browsers that are supported after testing them, and call the rest unsupported rather
than trying to block them. If creators object to D items being read on phones, a per-item "no
phones" choice would be deterrence only and should be described that way. Tier E only is the
enforced choice.

## Next steps

1. Test Tier D on an Android phone and an iPhone: import the `.p12`, sign in, open a text item and
   an image item.
2. If Tier E on phones is needed, build Android first.
3. Before promising Tier E on iOS, prototype capture blocking. If it isn't reliable, require managed
   devices or give iOS a label of its own.
