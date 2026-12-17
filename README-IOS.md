# My TV Cast - phone app (Android + iPhone)

Standalone phone version (no PC needed). One React Native codebase.

- **Android (recommended):** cloud build produces an `.apk` you install directly. No expiry, multicast SSDP is
  allowed, and a foreground service can keep the relay alive in the background (later milestone).
- **iPhone:** cloud build produces an unsigned `.ipa` that Sideloadly signs with a free Apple ID (expires every
  7 days; relay only works while the app is open).

## Roadmap
1. **Hello phone** (this build): app + cloud build + install; reads the TV and sends one real DLNA command.
2. TV connection: remembered TV, automatic discovery (SSDP on Android; port search on iPhone), Stop/status, plain http videos.
3. In-app relay for https / header-protected / HLS videos.
4. In-app browser that finds videos and casts them.

## Workflows (.github/workflows)
- `android.yml` -> artifact **MyTVCast-apk** (Ubuntu runner, free for public repos).
- `ios.yml` -> artifact **MyTVCast-ipa** (macOS runner).

## Known limits
- iPhone: no automatic SSDP with a free Apple ID (needs an Apple multicast entitlement); relay stops when iOS suspends the app.
- Android: release APK is signed with the Expo debug key (fine for your own phone, not for a store).

## Develop
    npm install
    npm test            # core logic, runs in Node
    npm run typecheck
    npm run bundle      # proves the JS bundle compiles
The native projects are generated on the build machine (`expo prebuild`); never edit `ios/` or `android/` by hand.
