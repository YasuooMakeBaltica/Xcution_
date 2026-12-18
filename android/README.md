# XCUTION Android app

A small app that opens the site full screen in the phone's Chrome (a "Trusted Web Activity").
It always shows the live site, so site updates never need a new app. It shares Chrome's login,
camera, microphone and notifications.

The built app is `public/download/xcution.apk`. The site's **Install app** button downloads it on Android.

## Rebuilding (only needed to change the app itself, e.g. the icon or the site address)

1. Install the Android SDK (platform 36, build tools 35) and JDK 17 or newer.
2. Put the signing key `xcution-release.jks` and `keystore.properties` in this folder.
   Keep both private: never commit them or share them. Phones only accept an update signed with the same key.
3. Raise `versionCode` in `app/build.gradle`, then run `gradle assembleRelease` here.
4. Copy `app/build/outputs/apk/release/app-release.apk` to `public/download/xcution.apk`.

If the site address changes, update `siteHost` in `app/build.gradle` and the shortcut links in
`app/src/main/res/xml/shortcuts.xml`. If the signing key changes, update `androidApp` in `src/config.js`
(the site publishes its fingerprint at `/.well-known/assetlinks.json` so the app opens without an address bar).
