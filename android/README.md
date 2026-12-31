# Norsona for Android

Norsona uses the server's web screens and a Kotlin player, described in the [listener plan](../docs/universal-listener.md).

**Google Cast** uses the Android SDK through Connect. Use an APK and server web build with the Cast bridge together. The receiver needs a reachable HTTPS server even during development. See the [Cast walkthrough and device checks](../docs/android-cast.md).

The screens come from the server the listener chooses, so a change to the web app is a change to this app. **The server must be at least the version that has `src/utils/nativeBridge.ts`.** An older one has no way to reach the Kotlin player.

| File | What it does |
| --- | --- |
| `NorsonaPlayer.kt` | The queue and the few things that can be done to it. Knows nothing about screens. |
| `PlaybackService.kt` | Keeps music playing with no screen open. Gives Android its notification and controls. |
| `NativeCast.kt`, `CastPlayback.kt` | Discover receivers, manage the Cast session and route controls to the receiver. |
| `CastControls.kt` | Android's notification, lock screen and volume keys while casting. |
| `CastMedia.kt`, `CastQueue.kt` | Build media requests, match queue entries and update the receiver's queue. |
| `NorsonaMedia.kt` | Finds each track's address when it is loaded, swaps expired tokens, decides what to retry. |
| `NorsonaAudio.kt`, `Pcm.kt` | Loudness and gapless trimming, exact to the sample. All sound goes to Android as 32-bit float, which holds 24 bits exactly. |
| `BitrateRules.kt`, `NorsonaTrackSelection.kt`, `NetworkState.kt`, `EarlySpeed.kt` | How Auto chooses its bitrate, and when it takes the original file. |
| `Credentials.kt`, `NorsonaApi.kt` | Pairing, the encrypted app key and the few API calls the player needs. |
| `MainActivity.kt`, `WebScreen.kt` | The one screen: Norsona's pages, Back, the screen's edges, a page that crashed. |
| `ServerScreen.kt` | Which server to open. |
| `WebBridge.kt` | What the page and the player tell each other. The other end is `src/utils/nativeBridge.ts`. |
| `QueueEdit.kt` | Changes the queue around the track that plays. |
| `OutputName.kt` | Where Android sends the sound, for the Connect card. |

**The player owns the queue, the page shows it.** Music goes on when Android closes or reloads the page, and the page picks the queue up again. Commands carry a number (`seq`), so the page ignores news from before its last command.

**One sign-in.** The listener signs in on the page. The player gets its own key: the app asks the server for a pairing code and the page approves it. Neither the key nor a token crosses the bridge.

## Build

Try it against a development server on a phone connected by USB: install the debug build, run `adb reverse tcp:3001 tcp:3001`, and connect to `http://127.0.0.1:3001`. Every other address must be https.

Needs JDK 21 and the Android SDK (platform 37, build tools 36), with `JAVA_HOME` and `ANDROID_HOME` set.

```
./gradlew :app:assembleDebug :app:testDebugUnitTest
```

### The signed app

```
android/make-key.sh                                   # once: makes the signing key in ~/.config/norsona
cd android && ./gradlew :app:assembleRelease          # app/build/outputs/apk/release/app-release.apk
```

- **Back the key up.** Android takes an update only from the same key, and a lost one can't be made again. The two files stay out of the repository and off GitHub. `NORSONA_ANDROID_KEYS` names another folder.
- **The app has its own version** (semver), `norsona.version` in `gradle.properties`. It isn't the server's: raise it when the app changes, for every build someone installs, previews included, and leave it alone when only the server changes. Android never installs a lower one.
- **Say what changed** in `CHANGELOG.md`, under the version: listeners read it when the app is offered to them. `scripts/release/android-app.cjs` puts it in the release's `norsona-android.json` (docs/releasing.md, "The Android app").
- Without the key the build is `app-release-unsigned.apk`, which no phone installs.
- The debug build is signed with another key: uninstall it before installing the signed one, and the other way round.

## Test harness

`harness/` installs the debug build, signs in to a throwaway Norsona server and plays generated music. It never uses the development database, your library or your login. Needs Podman, ffmpeg, adb and an emulator image (`avdmanager create avd -n norsona -k "system-images;android-36;google_apis;x86_64" -d pixel_7`).

```
harness/emulators.sh                                              # two virtual phones, leave running
node harness/run.mjs --serial emulator-5554,emulator-5556         # every check, about 6 minutes
node harness/run.mjs --only gapless-hls,outage                    # some of them
node harness/server.mjs down                                      # stop the server (reset also deletes its data)
```

- **The network is a proxy** (`proxy.mjs`): speed, delay, outages and refused requests, the same on every device.
- **The screens are touched like a finger would** (`screens.mjs`, `page.mjs`): taps go through Android, and the page is read over the WebView's developer tools. The web app must be built first (`npx vite build`).
- **Sound is measured, not listened to.** The debug build records the exact samples Android accepts. One tone is too quiet for 16 bits to hold, so losing depth shows. The test album is one unbroken tone cut into tracks, so a single missing sample shows.
- **The debug build takes commands over adb only.** The release build has neither the commands nor the recording.
- Details of the last run, with every event and request, are in `harness/.state/last-run.json`.

A physical phone works too: pass its adb serial. It is still needed for Bluetooth, calls, real sleep, mobile signal, battery and how it feels.
