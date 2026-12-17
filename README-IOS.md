# My TV Cast - phone app (Android + iPhone)

Standalone phone version (no PC needed). One React Native codebase.

- **Android (recommended):** cloud build produces an `.apk` you install directly. No expiry, automatic TV scan.
- **iPhone:** cloud build produces an unsigned `.ipa` that Sideloadly signs with a free Apple ID (expires every
  7 days). No automatic scan (needs an Apple multicast entitlement): enter the TV address.

## Milestones
1. **Hello phone** - done.
2. **TV connection** - done: scan (SSDP, fallback network scan), remember the TV, re-find it when its IP/port changes, cast, Play/Pause/Stop.
3. **Route video through the phone** (this build, Android) - a Kotlin relay inside the app: https, header-protected and HLS
   videos. The TV downloads from the phone, the phone fetches the real video with the browser's Referer/Cookie/User-Agent.
   A foreground service (notification) keeps it alive with the screen off. Setting: "Route video through this phone".
4. **In-app browser** (this build) - browse, the app finds videos (video tags, player requests, playlists) and casts them.

## Layout
- `src/core/*` - all protocol logic in plain TypeScript (UPnP/SOAP, DIDL, cast flow, discovery). Unit-tested in
  Node against a fake LG renderer (`test/`). Ported from the PC companion, which was verified on the real TV.
- `modules/tvnet` - Kotlin Expo module: SSDP multicast, fast TCP probes, the relay server (`relay/Relay.kt`, `relay/Hls.kt`, pure Kotlin)
  and `RelayService` (foreground service + wake/Wi-Fi locks).
- `src/ui/BrowserScreen.tsx`, `src/browserScript.ts` - the in-app browser and the JavaScript injected into pages.
- `tools/relay-jvm` - end-to-end test of the real relay sources over HTTP on the JVM.
- `src/useTvCast.ts` - app logic hook; `App.tsx` - UI.
- `.github/workflows` - `android.yml` (APK), `ios.yml` (unsigned IPA).

## Known limits
- The TV decides what it can play; unsupported codecs are reported as "did not start playing".
- HLS on this LG: it plays, but reports "transitioning" the whole time, so the app infers "playing" from the segments the TV
  downloads; there is no progress bar and the TV refuses Pause (Stop works).
- DRM streams (Netflix etc.) cannot be cast. DASH (.mpd) is not supported yet.
- The browser can only read cookies JavaScript can see (not HttpOnly ones) and only sends them for same-site videos, so some
  protected videos still fail with "refused".
- The relay needs the phone and TV on the same normal Wi-Fi (no guest network / client isolation / VPN).
- iPhone: no relay (needs a native iOS server, not built): only plain http links.

## Develop
    npm install
    npm test            # core logic + injected browser script in Node (46 tests)
    ./android/gradlew -p tools/relay-jvm run --no-daemon -q   # relay over real HTTP (after expo prebuild)
    npm run typecheck
    npm run bundle      # proves the JS bundle compiles
The native projects are generated on the build machine (`expo prebuild`); never edit `ios/` or `android/` by hand.
Local Windows builds of the APK fail in the C++ step (260-character path limit); use the GitHub workflow.
