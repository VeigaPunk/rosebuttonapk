# Rosebutton for iPhone

`ios/` builds the Android app's own Kotlin for iPhone: the bridge, its server on `127.0.0.1:5190`, OpenDesign, the media
rules and the settings are the files under `app/src/main/java`, and the pages are those under `app/src/main/assets`.

| Folder | What it is |
| --- | --- |
| `compat/` | The parts of Java and Android that this code uses, for Kotlin/Native. |
| `kit/` | The Gradle module that takes the Android sources. `src/` is what stands where Android's activity and USB were. |
| `kit/overrides/` | Files that take the place of the Android file with the same path. |
| `tools/port.py` | Copies the Android sources into `build/ported`, with the few changes listed in it. A change that no longer fits stops the build. |
| `App/`, `Tests/`, `UITests/`, `project.yml` | The app around it in Swift, for XcodeGen: the tabs, WebKit, AVFoundation, the controller, the Keychain. |

On a Mac with Xcode 26 and JDK 21:

    bash tools/build-kit.sh     # build/RosebuttonKit.xcframework and build/assets
    xcodegen generate           # Rosebutton.xcodeproj

`.github/workflows/ios.yml` does all of it and leaves the IPA as an artifact. It has no entitlements and an ad-hoc
signature; AltStore, SideStore or Sideloadly signs it with your own Apple ID.

On Linux, `../gradlew -p . :kit:linuxX64Test` runs the Android app's own tests against `compat/`, and
`:kit:compileKotlinIosArm64` checks that everything still compiles.

## What differs from Android

- iOS gives no app raw USB. A DualSense connects as a controller (Bluetooth or cable) through GameController, and the app
  writes the input reports from what iOS tells: sticks, buttons, triggers, touchpad, motion, battery. Rumble, light,
  player number and trigger effects go back the same way. What iOS doesn't tell, such as raw calibration, isn't there.
- The infrared sender is missing, because no iPhone has one. The page says so.
- Pages live under `rosebutton://` instead of `https://`, because WebKit lets no app answer for `https`.
- Secrets are sealed with HMAC-SHA256 under a key in the Keychain, not with AES in the Android Keystore.
- Exports go to the app's folder in the Files app, where Android has its media collections, and to the share sheet.
- The server sleeps with the app and starts again when you come back.
