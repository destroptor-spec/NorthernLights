# Norsona Universal Listener Architecture

**29 December 2026. Direction agreed: a Kotlin app that shows Norsona's web screens. Implementation pending.**

## Why build a native app

The app exists to carry what already makes Norsona different: Rays, moving from a track to its artist, label and Label Radio, Infinity, the Hub and its playlists, Connect and Listen together. A Subsonic client can play the library. It cannot offer these. Native also gives phones reliable locked playback and deliberate downloads.

**Feel is the first requirement.** The app must be as fluent and responsive as Symfonium and Spotify on the same phone. A feature that cannot meet that bar is not ready to ship. When feel conflicts with shared code or delivery speed, feel wins.

**The library stays on the server.** The app does not copy or sync it. The phone holds only what the listener chose to download and a size-limited cache of screens and artwork. The cache fills as the listener browses, drops what was used longest ago and can be cleared at any time.

[PRODUCT.md](../PRODUCT.md) sets the audience, listener scope and playback ownership. This document covers how to build the listeners and how to test the choices.

## What the app must feel like

**No loading screens, skeletons, placeholder cards or page spinners after the first launch.** Content never jumps after it appears. Every tap responds at once.

Measure Symfonium and Spotify first, on the same mid-range Android phone and network. For each row, Norsona must match the slower of the two or meet the starting target, whichever is stricter. Use a release build and a 100,000-track library, with ten runs per row.

| Moment | Starting target |
| --- | --- |
| Cold start to a usable Hub | Median within 1 second, showing the last Hub from the cache |
| Return to the app | Within 300 ms, on the same screen and position |
| Tap to visible response | Within 100 ms |
| Open an album, artist, label or playlist | Title and artwork in the first frame. Main list in place before the transition ends, within 300 ms, on the home network |
| Scroll a long album or artist list | At least 99% of frames on time at the phone's refresh rate, with no blank rows at normal scrolling speed |
| Search as you type | Results within 200 ms of each letter on the home network |
| Next track, already prepared | Audible within 150 ms |
| Start any other track | Audible within 500 ms on the home network and 1.5 seconds on mobile data |
| Weight | Download size, memory after 30 minutes of browsing and battery per locked hour no worse than the heavier reference app |

The numbers are proposals until the reference apps are measured. Finish with a side-by-side test in the hand: if Norsona feels slower, it has not passed, whatever the table says.

### How to get there

1. **Fetch before the tap.** When a screen settles, quietly fetch the main data for the items in view. Start or promote that request the moment a finger touches the card. Limit how much runs at once, and fetch less on mobile data.
2. **Navigation carries what is known.** A tapped card already has its title, artwork and colour. The next screen opens from them at once, and the list joins during the transition.
3. **One request per screen.** Each screen's main content comes in a single small answer. Biographies, similar artists and other slow details follow separately.
4. **Follow the music.** Fetch Rays, artist and label details for the current and next tracks, since those are the likeliest taps.
5. **Reuse what was browsed.** Keep every opened screen and its artwork in the cache, across restarts. Show a cached screen at once and check for a newer version behind it. Changes from the [event stream](API.md#events) mark cached answers as old.
6. **Late details arrive below or not at all.** Add a late section below what is on screen, or leave it for the next visit. Never reserve an empty box for it.
7. **Load lists and covers ahead.** Request the next pages and list-size covers well before they scroll into view.
8. **Actions show first, then sync.** Likes, queue edits and playlist changes apply at once and roll back with a message if the server refuses.
9. **Prepare audio early.** Keep the next track ready. Compare direct playback with HLS for start time, since HLS may first need the server to start a transcode.

### Where waiting is honest

- **First launch.** The cache is empty, so a visible loader is fine while the Hub and its covers arrive. Show it once, then open the Hub complete. The same applies after signing in again or clearing the cache.
- **New work by the server.** Generating an AI playlist takes time. Show it on the button and keep the rest of the app usable.
- **A slow or lost connection.** A page never opened before cannot be complete before its data arrives. Open it with its real title and artwork, then let the list appear in place, with no skeleton or spinner. If the server cannot be reached, say so in one line and offer downloads.
- **A stalled stream.** Keep the player in place and show the state on the play button.

### What this asks of the server

Without a library on the phone, every new screen depends on the server's answer time. Settle this alongside gates 1 and 2.

- **Answer times.** Measure the Hub, album, artist, label, playlist, Rays and search endpoints with a 100,000-track library. Proposed budget: 95% of answers within 100 ms at the server, before network time. Fix the slow ones there, where every listener benefits.

  First measurement, 29 December 2026: development server, 36,128 tracks, requests from the same machine, times in ms including the transfer.

  | Screen | Typical | 95% within | Against the budget |
  | --- | --- | --- | --- |
  | Album, playlist, most artists | 3 to 4 | 4 to 5 | Met |
  | Twelve albums at once | 8 | 13 | Met |
  | Hub, without On Repeat and Daylist | 20 | 28 | Met |
  | Search, three letters or more | 21 | 48 | Met |
  | Search, one or two letters | 78 | 126 | Missed |
  | The 15 largest artists | 23 | 106 | Just missed |
  | Rays, first time | 62 | 212 | Missed |
  | Genre page | 56 | 261 | Missed |

  The playlist list answered in about 70 ms but weighed 342 KB compressed for 55 playlists, because it carried every track.

  Improved the same day in [#361](https://github.com/destroptor-spec/norsona/pull/361), after the table was measured. Database time for genre pages fell from 227 to 84 ms (95% within). The first similarity search behind Rays fell from 66 to 4 ms (95% within). The new playlist summaries weigh 6.6 KB for the same 55 playlists. The table has not been measured again since. Labels, On Repeat and Daylist, and a 100,000-track library are still to be measured.
- **Screen-sized answers.** Check that each main screen needs one request and carries nothing it does not show. Split slow parts into their own request.
- **Jumping in long lists.** Artists and albums are paged with opaque cursors, so a client cannot jump to a letter or the middle of a list. Add a way to do that.
- **Artwork starts at 256 pixels, as AVIF.** Check decoding speed on the phone and add a smaller size if lists need it.

## Decisions

| Decision | Direction |
| --- | --- |
| Scope | Android first. iPhone follows once Android has proven the app and licensing is clear. TV is optional and comes last. |
| Web | Keep React, Vite, Tailwind and the existing web views. The app shows the same screens, so most interface changes are made once. |
| Technology | A Kotlin app for Android. Kotlin owns everything below the screens. The web screens run inside it and control it. Gate 2 decides whether they feel good enough, and which screens to rebuild in Kotlin with Jetpack Compose. |
| Playback | Google's Media3 (ExoPlayer) in Kotlin, proven on a real phone first. Never the web player inside the app: Android can pause or stop it with the screen off. |
| Offline | Intentional downloads are a phone release goal, tested before the remaining screens are built. |
| Distribution | Private builds first. Resolve licensing and the App Store route before starting iOS work, including a private prototype. |
| Connection | Start with HTTPS and browser-approved pairing. Defer LAN HTTP and private certificates. |

## Ownership and reuse

A change to where an album enters the queue should require one rule and one set of tests across every listener. Measure the cost of changing behavior. Counting shared lines alone would reward unnecessary abstractions.

| Owner | Maintain once |
| --- | --- |
| Norsona server | Library, permissions, search ranking, Hub, recommendations, radio, transcoding, synchronized sessions and scrobbling |
| Shared TypeScript | Listener API client, types, queue and Infinity decisions, fetch-ahead and cache rules, session reconciliation, action availability and tests |
| Shared design tokens | Colors, type scale, spacing and motion from the [design system](../DESIGN.md), with CSS and native representations |
| Web views | Every screen, in the PWA and in the app. Settings and administration always stay here |
| Kotlin | Player, the queue while the phone is locked, notification and system controls, audio focus, Bluetooth and other outputs, downloads, credentials, Cast sender and, later, Android Auto and widgets |
| Kotlin screens | Only those that miss the feel bar as web screens. Now Playing, the mini player and the queue are the likely ones |

Keep the existing directories. Extract shared modules as real consumers appear. Feature code should ask whether an action is available. The integration layer knows the operating system, server capabilities and permissions.

The mobile PWA remains the reference for navigation, features and look: Hub, Playlists, Browse, Search, Profile, the mini player, Now Playing and Connect.

### Why not Kotlin screens throughout

At `7a27a79` the listener has about 27,000 lines of screens outside Settings, plus 14,000 lines of CSS. In the 60 days before 29 December 2026, 62 of 169 merged pull requests touched listener screens or styling, about one a day. With Kotlin screens throughout, most of those would be made twice and checked on a phone.

The features that need Kotlin sit below the screens: playback, downloads, Android Auto, widgets, Cast and headset handling. A full Kotlin app stays possible, and the work below the screens carries over to it.

React Native is no longer planned. It would also need its own screens. Its best-known player, [Track Player](https://github.com/doublesymmetry/react-native-track-player), requires a paid licence for commercial use from version 5, which would need checking against Norsona's AGPL licence.

## Order of work

**Status, 29 December 2026.** A first version of the app exists in [`android/`](../android/README.md): the gate 1 player with Norsona's web screens on top, checked on an emulator only. Neither gate is passed: both need the physical phone, and the first play of a song on Auto is still slower than its target.

1. **Gate 1.** The Kotlin player on a real phone.
2. **Gate 2.** The web screens in the app, held to the feel targets.
3. **Gate 3.** Queue and Infinity rules outside the browser store, and running while the phone is locked.
4. **Gate 4.** Offline on Android.
5. **The rest of the Android app,** including Connect and Cast.
6. **iPhone.**
7. **TV,** if still wanted.

Gates 1 and 2 come first because they settle the two largest risks: the audio and the feel. Until they pass, the only change to the PWA is the player interface in gate 2. Measure Symfonium and Spotify on the phone during gate 1, since gate 2 is judged against them. Do the server work above and design the download contract alongside.

The time limits are proposed. Record the commit, devices, versions and results of each gate. If evidence is missing at the deadline, follow the gate's stop outcome.

## Gate 1 · Can the Kotlin player carry Norsona's audio?

**Limit: 10 engineering days.** Build a minimal Kotlin app with one plain test screen and a Media3 player in a media playback service. Use one physical mid-range phone. Pair over HTTPS with a revocable app key and play real Norsona streams with sync off. Locked playback with sync on has its own check under Connect.

The player takes a list of upcoming tracks and holds enough of them to keep playing while the rest of the app sleeps. Keep its interface small (set the queue, play, pause, seek, skip, report state), so web screens, Kotlin screens or Android Auto can all drive it.

| Test | Proposed pass condition |
| --- | --- |
| Start time | Meets the playback rows of the feel table. Record direct and HLS separately. |
| Adaptive bitrate | On Auto, the player chooses as described below and passes every network case there. |
| Fixed quality | Each fixed setting and Source play as chosen, including FLAC and high-resolution files. |
| Locked hour | One 60-minute locked run with a track over 20 minutes, from a queue prepared in advance. No skipped entries or double plays. |
| Media expiry | Fetch an uncached segment after minute 15, then separately pause for 16 minutes and seek beyond the buffer. Playback resumes without restarting the song. |
| HLS session expiry | Pause for at least 40 minutes with no media requests, then resume beyond the buffer. The player loads a fresh manifest and returns to the position within 2 seconds of it. |
| Gapless | Listen to three continuous albums, direct and over HLS. No audible gap or overlap. |
| Loudness | Norsona's loudness adjustment sounds the same as in the PWA. |
| Notification and controls | Title, artwork, progress, previous, next and pause work from the notification, the lock screen and a Bluetooth headset. |
| Output switching | Passes every case under [Choosing where the sound comes out](#choosing-where-the-sound-comes-out). |
| Interruption | A call pauses the music and it returns afterwards. A headset disconnect pauses and never starts the speaker. |

### How Auto chooses the bitrate

The player reads the phone's situation and keeps judging it while it plays. No single signal is enough: full bars on a crowded mast can be slow, and strong Wi-Fi says nothing about the internet connection behind it. What actually arrives, and how much music is already buffered, decide. The rest sets the starting point and warns early.

| Signal | Used for |
| --- | --- |
| Measured download speed and response time from the Norsona server | The main choice, updated with every segment |
| Seconds of music buffered, and how fast that shrinks | Stepping down before the music stops, and stepping up only with a safe reserve |
| Connection type (Wi-Fi, 5G, 4G, 3G, wired) and Android's own speed estimate | The first song, and the moment the network changes |
| Cell or Wi-Fi signal strength, and whether it is falling | Early warning: buffer further ahead and hold back from stepping up. Never a reason to step up |
| Recent results on the same kind of connection | A better first guess than a fixed number. Kept on the phone, without network names or location |
| Metered connection, roaming, Data Saver and the listener's own limit | A ceiling that speed cannot override |

Rules:

- **Down fast, up slowly.** One good segment is not enough to step up, so quality does not swing back and forth.
- **Keep a deep buffer.** Music is small, so load minutes ahead when the connection is good and ride through tunnels and lifts. Load less ahead on a metered connection.
- **A network change starts a new estimate.** The buffer covers the switch from Wi-Fi to mobile data.
- **Do not confuse a slow server with a slow network.** Norsona creates the streams while the song starts, and audio segments are small, so early measurements can be misleading. Leave out time spent waiting for the server where it can be told apart.
- **Choose again for the next song.** A prepared next track must not lock in a quality from an older network.

Start with Media3's own bandwidth measurement and adaptive selection. Its [bandwidth meter](https://developer.android.com/reference/kotlin/androidx/media3/exoplayer/upstream/DefaultBandwidthMeter) already starts from the connection type and can reset when the network changes, and since [Media3 1.11](https://developer.android.com/jetpack/androidx/releases/media3) an app can supply its own first estimate. Add the other signals where the tests show they help. Check which of them Android gives without asking the listener for location or phone permissions, and leave out any that need it.

Today the web player starts from the browser's speed estimate, or 500 kbps without one, then follows measured speed, and stays at 64 kbps with Data Saver on. The app should do at least as well.

Record each choice with its reason (signals, buffer, chosen bitrate) in a local test log, so a bad decision can be explained. Test each case three times:

| Case | Proposed pass condition |
| --- | --- |
| Good Wi-Fi, first song | Reaches the highest Auto stream within 30 seconds |
| Slow mobile data, first song | Starts within the feel table's limit and does not stop |
| Strong signal, slow connection | Follows the real speed, not the signal |
| Walking from Wi-Fi to mobile data and back | No stop and no audible jump in time |
| Signal fading to nothing for 60 seconds | Music continues from the buffer, then quality recovers by itself |
| Speed swinging up and down for 10 minutes | No stops, and no more than one quality change a minute on average |
| Data Saver, roaming or a listener's limit | Never exceeds the ceiling |

**The original file on Auto (decided 2026-12-30).** On Wi-Fi without a data limit, with a good signal and at least twice the file's bitrate in measured speed, Auto plays the original file. A switch in Settings → Playback, on by default, turns this off. It is chosen per song. When Wi-Fi goes, the held music plays on while the server makes a stream, and the player changes over before it runs out. An original that arrives too slowly is left the same way, and Auto keeps to streams for five minutes.

### Choosing where the sound comes out

Switching between the phone, Bluetooth headphones, a speaker and the car belongs in Connect, next to the listener's other devices and Cast.

**Today.** In a desktop browser, Norsona can send its sound to another output through [AudioOutputManager](../src/utils/AudioOutputManager.ts). Most browsers ask for microphone access before they name the outputs, the choice sits in Settings, and Norsona forgets it when the device disconnects. On phones and tablets [Connect](../src/components/ConnectMenu.tsx) leaves the row out, because the system routes the sound there.

**In the app.** Kotlin follows Android's audio outputs, and Connect shows the result:

1. **Always show where it plays.** The Output row names the current device with a fitting icon and changes the moment the sound moves, also when the listener switched outside Norsona.
2. **Tapping it opens Android's own output switcher** over Norsona, through [AndroidX MediaRouter](https://developer.android.com/reference/androidx/mediarouter/app/SystemOutputSwitcherDialogController). It is the panel the listener knows from the media notification. The call reports whether the panel opened. If it did not, open Android's Bluetooth settings.
3. **Then try Norsona's own list.** Android's MediaRouter lets an app [see the system's outputs and move its playback](https://developer.android.com/reference/android/media/MediaRouter2). If this works well on the test phone, list the connected devices directly in Connect and keep the system panel behind "More". If not, the system panel stays the way to switch.
4. **Pairing stays in Android.** Norsona links to Bluetooth settings and never scans for devices itself. Check on the phone whether paired but disconnected devices can be offered, since Android's documentation is unclear about it.
5. **Ask for no permission up front.** Naming and switching between connected outputs should not need Android's Bluetooth permission. Confirm this on the phone.

An output is not another Norsona device: moving the sound to headphones does not hand over the playback session. Cast devices join the same system panel once the app uses Google's Cast SDK (Android 13 and later), so check then that Connect and the panel agree.

Test each case three times, with one pair of headphones and one Bluetooth speaker:

| Case | Proposed pass condition |
| --- | --- |
| Switch while playing: phone, headphones, speaker and back | Sound moves within 2 seconds, from the same position, with no restart. Connect names the right device |
| Switch from Android's own panel or by turning on a headset | Connect follows within 1 second |
| Headphones switched off or out of range | Music pauses and never starts on the phone's speaker |
| Headphones back again | They become the output, and music starts only when the listener asks |
| Switch with the screen locked, then unlock | The right device is shown |
| Volume buttons, and Norsona's own volume if shown | Change the device that plays |
| Switch just before the next track | The next track starts on the new device, still gapless |
| A car's Bluetooth | Title, artwork and controls appear, and nothing plays by itself |

**The PWA.** A phone browser cannot offer this, so it stays an advantage of the app. On desktop, improve what exists as a separate change: choose the output in Connect instead of Settings, remember a device that disconnects, and return to it when it comes back.

**Media lifetime.** The [descriptor](../server/routes/apiV1.routes.ts#L1661) issues a 15-minute token. The [HLS routes](../server/routes/media.routes.ts#L419) propagate it into rendition and segment URLs. A long song can therefore fail mid-track. Measure an unmodified descriptor first. Compare the existing [scoped media token](../server/routes/apiV1.routes.ts#L621) options of 1 hour and 12 hours before designing a new renewal protocol. Minting a token does not change an already loaded playlist. Verify that the player loads a fresh authorized manifest and that subsequent segment requests use the intended lifetime. Keep credentials out of logs and persisted queues. Choose the shortest workable lifetime and document the exposure and revocation tradeoff.

**Session lifetime.** The token is only one of two expiries. The server also removes an [HLS session](../server/services/hlsStream.service.ts#L30) after 30 minutes without a request, checking every 5 minutes. Segment requests then return 404 even with a valid token, so a longer token alone cannot cover a long pause. Loading the manifest again creates a new session. The player needs to treat a missing session like an expired token: resolve the source again and return to the saved position.

**Stop** if a test still fails at the deadline, and record which one. The screens cannot make up for a weak player, so do not start gate 2 until the cause is known: Norsona's streams, the Media3 setup or the phone.

## Gate 2 · Do the web screens feel right in the app?

**Prerequisite: gate 1. Limit: 10 engineering days, plus 5 to rebuild one screen in Kotlin if needed.** This gate decides how much of the interface can stay web. Show Norsona's web screens inside the Kotlin app and let them control the gate 1 player. Test this path on the same phone:

**Hub → play a playlist → Rays → artist → label → Label Radio → back to the Hub**

Include an album, the mini player, Now Playing and the queue.

### What to build

1. **One player interface in the web app.** The store calls [PlaybackManager](../src/utils/PlaybackManager.ts) directly. Put the calls the app needs behind an interface, with the browser player and the Kotlin player as its two versions. Screens must not know which one they use.
2. **A narrow bridge.** Only the paired Norsona server's own pages may reach it, never another address or an embedded page. It carries player commands and state, not credentials. The Kotlin player keeps its own app key.
3. **State that survives.** Kotlin holds what is playing. When Android removes the screens to save memory, they come back showing the right track and position.
4. **The Output row in Connect.** Show it where the app says an output can be chosen, instead of testing for a phone or tablet.
5. **System behavior.** Back, the status bar, the keyboard, safe areas and theme act as in any Android app.

Load the screens from the paired server for this trial, so they always match its version. Decide before gate 4 whether the app must carry its own copy to open offline, and how that copy stays compatible with older servers.

Start with a plain Android WebView. Use Capacitor only if it clearly saves work. Leave Cast out of this gate: Chrome's web Cast does not work inside an app, so Cast needs Google's Android SDK later.

**Pass** when:

- Every row of the feel table is met on this path, with music playing, except first-time pages limited by a server answer time already on the list above.
- After the first launch, no loading screen, skeleton, spinner or layout jump appears, including on a slow mobile connection and on pages never opened before. Record the screen and check it frame by frame. The PWA still shows a skeleton after 300 ms on a page never opened before, so this needs work.
- The path is tested twice: with an empty cache, and again with a warm one.
- The cache stays within its size limit, and clearing it loses nothing but speed.
- Back returns to the exact position on every screen.
- Lock the phone for 30 minutes during playback, then unlock. The screens show the right track, position and queue within 300 ms.
- The PWA behaves as before, and no screen contains a separate version for the app.
- In the side-by-side test, the Hub, an album and Now Playing feel as good as in Symfonium and Spotify.

### If a screen misses the bar

Profile first: slow server answers or poor fetch-ahead would follow the app to any stack. If the web screen itself is the cause, rebuild the worst one in Kotlin and compare the two in the hand.

| Result | Then |
| --- | --- |
| All screens pass | Keep every screen web. |
| Only Now Playing, the mini player or the queue miss | Build those in Kotlin. Everything else stays web. |
| Ordinary pages miss too: the Hub, albums or long lists | **Stop** and choose again, with the cost of full Kotlin screens recorded above. |

Do not lower the bar to keep the web screens. For every screen rebuilt, record the time it took and what must now be changed twice.

## Gate 3 · Can the queue and Infinity run while the phone is locked?

**Limit — 7 engineering days. Deliver the extraction through the normal PWA release process.**

The web screens may sleep while the phone is locked, so they cannot be what decides the next track. The rules must run without them. First extract them from the browser store, then run them in the app with no screen open. Compare two ways: Kotlin runs the same TypeScript, or Kotlin has its own version checked by the same test cases. Prefer the first if it is reliable, since a rule is then changed once.

[Add album to queue](../src/components/library/AlbumContextMenu.tsx) loads the tracks on demand. [addTracksToQueue](../src/store/index.ts#L3132) in the 4,020-line store selects the insertion path, issues Cast commands, prewarms, persists and schedules the toast and undo. The store imports the browser player. [queueSections.ts](../src/utils/queueSections.ts) and [shuffleQueue.ts](../src/utils/shuffleQueue.ts) already contain reusable calculations.

### Baseline recorded before extraction

Use a temporary rule change for comparison only. With shuffle enabled, insert a multi-track Add as one ordered group after the initial hand-queued run. Keep random placement for a single track. Restore the original behavior after the experiment.

| Measurement at `9c3affe` | Result |
| --- | --- |
| Smallest edit tried | One conditional in one browser-dependent production file, `src/store/index.ts`. Use the shuffled branch only when `state.shuffle && queueTracks.length === 1`. |
| Fixture | Start with current P, Play next N, queued Q, context C and Infinity I. Add A alone or A and B. Fix the random draw at 0.999. |
| Observed shuffled batch | Original P N Q C A B I. Trial P N Q A B C I. Single adds and unshuffled cases retained their original order. |
| Evidence | 16/16 in-memory cases matched expected order across original/trial, shuffle on/off, single/batch and local/mock Cast. The harness used the extracted store action and actual helpers, with fake IDs and stubbed effects. No production edit was retained. |

This measures edit scope and order only. It gives no historical labor estimate or evidence about hardware, persistence, prewarming or undo. A one-line edit is already cheap. The benefit to demonstrate is making that same edit independently of the browser and reusing it on the next client.

### Extraction and acceptance

1. Capture the current behavior before moving it. Include empty and repeated adds, duplicate track IDs with distinct entry IDs, Play next, Infinity, shuffle and undo.
2. Move the decision into a pure TypeScript function supplied with entries, current index, shuffle state, prepared IDs and randomness. Return the ordered entries and an edit plan keyed by queue entry ID.
3. Put player preparation and Cast operations behind separate interfaces. Let the PWA adapter handle persistence, notifications and undo. Keep one ordering decision for local playback and Cast. Test the order of remote inserts as well as the final queue.
4. Move the Infinity top-up decision the same way: when to ask, what to send as history, seeds and exclusions, and whether the answer still applies when it arrives. With sync on, the server keeps Infinity for the session output. With sync off, the playing device does, so a phone must be able to run this with no screen mounted.
5. Repeat the baseline experiment and revert the experimental rule. Ship only the behavior-preserving extraction in the PWA.

**Pass** when all 16 cases match, the trial touches one shared production module and zero platform files, and the shared tests run without DOM, browser player or Cast SDK imports. Require shared Infinity tests for a low queue, a late answer, Infinity switched off mid-request and a failed request. Require passing queue, store and album menu regressions plus one local and one connected-Cast PWA add/undo check, with restored order and no duplicate toast. This protects the existing PWA integration. Native Cast and receiver autonomy have a later trial. On the phone, let the queue run low with Infinity on during a 60-minute locked run with sync off: music continues with no skipped entries, double plays or missed top-ups. Follow the [normal release process](releasing.md) for the PWA. The engineering time limit excludes release scheduling.

**Stop** if the PWA regresses or the edit still requires a platform branch. Keep useful characterization tests, retain the working PWA path and revise the boundary before building the rest of the app.

## Gate 4 · Can an Android phone play saved music offline?

**Prerequisite — an agreed, implemented download contract. Limit — 5 engineering days for verification.** The server currently advertises `offlineDownloads: false`. The proposal is in [offline-downloads.md](offline-downloads.md), with its decisions made on 2026-12-30. Before testing, define format and quality, resume and validation, per-account storage, encryption, quotas, playlist changes, sign-out, revocation and maximum disconnected lifetime. A disconnected device cannot immediately observe revocation.

Keep deliberate downloads separate from the evictable playback cache. Each download carries the titles, artwork and track order it needs. Offline, the app shows downloads only, and only complete tracks can play. Preserve the online queue separately and journal listens with stable IDs.

**Pass** after saving one album and one overlapping playlist. Interrupt a download, restart in airplane mode and play exactly the complete tracks. Finish the download, clear the playback cache and repeat. Reconnect twice and verify each listen is counted once, no other output is displaced and sign-out removes access to saved music.

**Stop** if any check fails. Keep downloads disabled and review whether to release Android without them.

## Connect and Cast before release

### A paused phone can become unreachable

**Proposed behavior** — Connect offers a phone as a live target while its event stream is registered. Remove disconnected phones from available targets. If the last output was that phone, keep its last known position visibly stale and offer **Play here** or instructions to reopen Norsona. Do not silently move playback, promise to wake a suspended app or replay a missed command.

The [command handler](../server/services/playbackSession.service.ts#L737) can return `409 OUTPUT_UNREACHABLE` when an active output has lost its stream, or `409 OUTPUT_NOT_ACTIVE` when reports have gone stale. A `202` means the server accepted the request. Only an output report confirms playback. See [events and commands](API.md#durable-playback-sessions-and-handoff).

**Separate integration check — 3 engineering days once mobile session control exists.** On each supported phone, pause and lock for 10 minutes, then try control from the PWA. Record whether the OS actually suspended the app. Also simulate a closed stream and an open stream with reports withheld. Run each of these cases three times.

- Refresh Connect within 5 seconds of the server registering a disconnect. Show unavailability immediately on either refusal. If an accepted command has no confirming report within 5 seconds, show “No response” and refresh state. A timeout alone does not prove the command failed.
- On foregrounding with network access, restore the stream and reconcile session and grant within 10 seconds. Require zero automatic takeovers, duplicate listens or delayed command replays. Test both a still-current grant and a replacement claimed elsewhere.
- With sync on, play for at least 75 minutes with the phone locked, once per phone. The [output credential](API.md#durable-playback-sessions-and-handoff) lasts one hour, so the run must cross a renewal. Require continuous reports, one successful renewal, and a pause and a resume sent from the PWA after it, each confirmed by a report within 5 seconds. Require zero lost grants or duplicate listens.
- If the checks fail, hold remote-control support on that target. Verify local playback with sync disabled separately. Never enable synchronization as a workaround.

### Which receiver can an iOS store build discover?

**Open product decision before iOS Cast work.** [Google's discovery instructions](https://developers.google.com/cast/docs/ios_sender/permissions_and_discovery) require the receiver-specific Bonjour service in the shipped `Info.plist`. [Norsona's server](../server/index.ts#L390) reads `CAST_RECEIVER_APP_ID` per installation. A single store build cannot assume discovery works for arbitrary owner IDs supplied later. This concerns the iPhone sender, independently of the standalone Apple TV app.

| Choice | Consequence |
| --- | --- |
| One registered Norsona receiver | Declare a known ID in the app. Decide who hosts and updates the receiver, how it reaches each server and how credentials and privacy are protected. Assess the dependency against Norsona's self-hosting principle. |
| No custom receiver support on iOS | Keep owner-specific receivers on existing supported senders. Hide unsupported iOS launch actions. Control an already active receiver through the Norsona session when permitted. |

**Recommendation** — Leave custom launch off on iOS until a shared receiver is approved and verified. Do not silently substitute the default receiver. In the iPhone Cast trial, allow 3 engineering days to test discovery, launch and rejoin on two server configurations. Require five successful cycles each for every advertised configuration and a 60-minute [receiver autonomy](cast-receiver-output.md) run with the sender closed. Withhold the failing capability at the deadline.

## iPhone

Start after gates 1 to 4 pass on Android and the review below is done. The web screens and shared rules carry over. The Kotlin work does not: the player, downloads, output switching, system controls and Cast need a Swift version, and so does any screen rebuilt in Kotlin, unless [Compose Multiplatform](https://www.jetbrains.com/compose-multiplatform/) proves good enough to share it. Repeat gates 1, 3 and 4 on a physical iPhone, and hold the gate 2 path to the same bar against Spotify and a leading Subsonic client on that phone. Check early that Apple's review accepts an app built around web screens.

### Licence and distribution, before any iOS work

Record a rights review for the actual shared files, dependencies and planned signing and distribution route. Compare [Norsona's AGPL-3.0-only licence](../LICENCE.md), particularly section 10, with [Apple's agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) on open-source terms, signing and content protection. A private build alone settles none of those questions.

Git history identifies [one outside contribution, d7ff4f6](https://github.com/destroptor-spec/norsona/commit/d7ff4f6a0b47dca964f59361ccd403b2c542b745), merged in PR #5. It changed only desktop volume wheel and keyboard controls in [PlayerControls.tsx](../src/components/PlayerControls.tsx#L358). Some lines remain. The [README at that commit](https://github.com/destroptor-spec/norsona/blob/d7ff4f6/README.md#license) carried MIT terms. The AGPL change came later in `0398b57`.

The proposed queue extraction excludes those controls. No need for additional consent from that contributor is apparent for that extraction. If reusing the controls, verify the applicable contribution terms and any separate agreement. [GitHub's contribution terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#6-contributions-under-repository-license) and the [MIT permission to sublicense with notices](https://opensource.org/license/mit) are relevant. Authorship alone does not establish a need for fresh consent. Preserve required notices and check the provenance of later changes separately.

AGPL section 7 allows a copyright holder to add permissions for code they own. An App Store exception is worth deciding early, while nearly all commits come from one author. Get legal advice on its wording and on third-party code it cannot cover.

**Stop** iOS work until a compatible route is documented. If rights are uncertain, exclude the affected code, obtain permission or seek legal review. The history check does not clear the app for distribution.

## TV, if still wanted

Cast already covers Google TV and Android TV, so a standalone app adds the most on Apple TV. Start only once the phones are maintained comfortably.

The phone app's player can be the base for Android TV. The web screens are not made for a remote, and Apple TV cannot show web screens in an app, so plan separate TV screens. Trial one album rail and album screen with the remote alone, and check that the phone build is unaffected.

## API and release work

Build on [Listener API v1](API.md) and [playback sessions](playback_sessions.md). Use one independent app-key client with injected server URL, credentials and client identity. Keep browser storage outside the shared client.

- Do the server work listed under feel, with its documentation and generated contract.
- Type the generic discovery, pairing, Hub and ranked search responses in [OpenAPI](openapi/norsona-v1.json). Define native local playback alongside the existing `browser`, `cast` and `receiver` output kinds without breaking installed clients.
- Audit PWA-only filters, concerts, videos, preferences and receiver configuration. Add listener coverage where needed.
- Preserve the server's sync policy. Count session listens through output reports and isolated listens through idempotent playback reports. Test takeover, restart and [Listen together](listen-together.md) separately from the local audio trial.
- Build from one source tree. Check current and previous supported client/server combinations and release signed builds independently. Defer desktop installers, Tizen, webOS, Android Auto and CarPlay. Keep the gate 1 player usable without any screen, since Android Auto draws its own.

**Evidence so far** — The queue baseline is an isolated simulation. Repository and documentation checks establish the starting point. The reference apps have not been measured. Server answer times have a first measurement at 36,000 tracks, not yet at 100,000. The PWA extraction, licence clearance, native builds and all device gates remain outstanding.
