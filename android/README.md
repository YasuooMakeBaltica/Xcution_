# XCUTION Android app

A small app that shows the site full screen in its own web view. It always loads the live site,
so site updates never need a new app. It handles picking photos and videos, opens other sites
(like Discord) in the browser, shows a loading screen while the server wakes up, and asks for the
camera and microphone only when the site needs them (for calls). If it ever crashes, the next
launch shows the error so it can be fixed.

The built app is `public/download/xcution.apk`. The site's **Install app** button downloads it on Android.

## Rebuilding (only needed to change the app itself, e.g. the icon or the site address)

1. Install the Android SDK (platform 36, build tools 35) and JDK 17 or newer. No other libraries are needed.
2. Put the signing key `xcution-release.jks` and `keystore.properties` in this folder.
   Keep both private: never commit them or share them. Phones only accept an update signed with the same key.
3. Raise `versionCode` in `app/build.gradle`, then run `gradle assembleRelease` here.
4. Copy `app/build/outputs/apk/release/app-release.apk` to `public/download/xcution.apk`.

If the site address changes, update `siteHost` in `app/build.gradle` and the shortcut links in
`app/src/main/res/xml/shortcuts.xml`. If the signing key changes, update `androidApp` in `src/config.js`
(the site publishes its fingerprint at `/.well-known/assetlinks.json`, so links to the site open in the app).
