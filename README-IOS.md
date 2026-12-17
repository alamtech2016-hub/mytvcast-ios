# My TV Cast - phone app (Android + iPhone)

Standalone phone version (no PC needed). One React Native codebase.

- **Android (recommended):** cloud build produces an `.apk` you install directly. No expiry, automatic TV scan.
- **iPhone:** cloud build produces an unsigned `.ipa` that Sideloadly signs with a free Apple ID (expires every
  7 days). No automatic scan (needs an Apple multicast entitlement): enter the TV address.

## Milestones
1. **Hello phone** - done: read the TV, one real DLNA command.
2. **TV connection** (this build) - scan for the TV (SSDP; fallback network scan), remember it, re-find it
   automatically when its IP/port changes, cast direct `http://` videos, Play/Pause/Stop + progress.
3. **Relay** - https, header-protected and HLS videos (phone serves them to the TV). Not built yet.
4. **In-app browser** that finds videos. Not built yet.

## Layout
- `src/core/*` - all protocol logic in plain TypeScript (UPnP/SOAP, DIDL, cast flow, discovery). Unit-tested in
  Node against a fake LG renderer (`test/`). Ported from the PC companion, which was verified on the real TV.
- `modules/tvnet` - small Kotlin Expo module: SSDP multicast (with a Wi-Fi MulticastLock) and fast TCP probes.
- `src/useTvCast.ts` - app logic hook; `App.tsx` - UI.
- `.github/workflows` - `android.yml` (APK), `ios.yml` (unsigned IPA).

## Known limits
- The TV decides what it can play; unsupported codecs are reported as "did not start playing".
- Sources needing the relay (https, HLS, browser headers) are refused with an explanation until milestone 3.

## Develop
    npm install
    npm test            # core logic in Node (22 tests)
    npm run typecheck
    npm run bundle      # proves the JS bundle compiles
The native projects are generated on the build machine (`expo prebuild`); never edit `ios/` or `android/` by hand.
Local Windows builds of the APK fail in the C++ step (260-character path limit); use the GitHub workflow.
