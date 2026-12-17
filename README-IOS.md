# My TV Cast - iPhone app

Standalone iPhone version (no PC needed). Built in the cloud (GitHub Actions) and installed with Sideloadly.

## Roadmap
1. **Hello iPhone** (this build): app + cloud build + install; reads the TV and sends one real DLNA command.
2. TV connection: remembered TV, TCP port search for the UPnP port, Stop/status, plain http videos.
3. In-app relay for https / header-protected / HLS videos (works only while the app is open and the screen is on).
4. In-app browser that finds videos and casts them.

## Known iOS limits
- No automatic SSDP discovery with a free Apple ID (needs an Apple multicast entitlement) -> TV address + port search.
- The relay stops when iOS suspends the app (screen locked / app in background).
- Free Apple ID certificates expire after 7 days: re-install with Sideloadly weekly.

## Develop
    npm install
    npm test            # core logic, runs in Node
    npm run typecheck
    npm run bundle      # proves the iOS JS bundle compiles (no Mac needed)
The native iOS project is generated on the build machine (`expo prebuild`); never edit `ios/` by hand.
