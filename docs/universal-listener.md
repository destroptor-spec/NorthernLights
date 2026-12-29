# Aurora Universal Listener Architecture

**29 December 2026. Direction agreed. Stack proposed for trial. Implementation pending.**

## Why build a native app

The app exists to carry what already makes Aurora different: Rays, moving from a track to its artist, label and Label Radio, Infinity, the Hub and its playlists, Connect and Listen together. A Subsonic client can play the library. It cannot offer these. Native also gives phones reliable locked playback and deliberate downloads.

**Feel is the first requirement.** The app must be as fluent and responsive as Symfonium and Spotify on the same phone. A feature that cannot meet that bar is not ready to ship. When feel conflicts with shared code or delivery speed, feel wins.

**The library stays on the server.** The app does not copy or sync it. The phone holds only what the listener chose to download and a size-limited cache of screens and artwork. The cache fills as the listener browses, drops what was used longest ago and can be cleared at any time.

[PRODUCT.md](../PRODUCT.md) sets the audience, listener scope and playback ownership. This document covers how to build the listeners and how to test the choices.

## What the app must feel like

**No loading screens, skeletons, placeholder cards or page spinners after the first launch.** Content never jumps after it appears. Every tap responds at once.

Measure Symfonium and Spotify first, on the same mid-range Android phone and network. For each row, Aurora must match the slower of the two or meet the starting target, whichever is stricter. Use a release build and a 100,000-track library, with ten runs per row.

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

The numbers are proposals until the reference apps are measured. Finish with a side-by-side test in the hand: if Aurora feels slower, it has not passed, whatever the table says.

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

Without a library on the phone, every new screen depends on the server's answer time. Settle this before gate 2.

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

  Improved the same day in [#361](https://github.com/destroptor-spec/NorthernLights/pull/361), after the table was measured. Database time for genre pages fell from 227 to 84 ms (95% within). The first similarity search behind Rays fell from 66 to 4 ms (95% within). The new playlist summaries weigh 6.6 KB for the same 55 playlists. The table has not been measured again since. Labels, On Repeat and Daylist, and a 100,000-track library are still to be measured.
- **Screen-sized answers.** Check that each main screen needs one request and carries nothing it does not show. Split slow parts into their own request.
- **Jumping in long lists.** Artists and albums are paged with opaque cursors, so a client cannot jump to a letter or the middle of a list. Add a way to do that.
- **Artwork starts at 256 pixels, as AVIF.** Check decoding speed on the phone and add a smaller size if lists need it.

## Decisions

| Decision | Direction |
| --- | --- |
| Scope | Android first. iPhone follows once Android has proven the app and licensing is clear. TV is optional and comes last. |
| Web | Keep React, Vite, Tailwind and the existing web views. Share logic, types and design tokens. Do not share views with the PWA. |
| Technology | Trial standard React Native with Expo development builds, TypeScript and Zustand. Gate 2 decides whether it stays. |
| Playback | Prove audio on a real phone before building screens. Start with a maintained library. Isolate any Kotlin or Swift work behind player interfaces. |
| Offline | Intentional downloads are a phone release goal, tested before the remaining screens are built. |
| Distribution | Private builds first. Resolve licensing and the App Store route before starting iOS work, including a private prototype. |
| Connection | Start with HTTPS and browser-approved pairing. Defer LAN HTTP and private certificates. |

## Ownership and reuse

A change to where an album enters the queue should require one rule and one set of tests across every listener. Measure the cost of changing behavior. Counting shared lines alone would reward unnecessary abstractions.

| Owner | Maintain once |
| --- | --- |
| Aurora server | Library, permissions, search ranking, Hub, recommendations, radio, transcoding, synchronized sessions and scrobbling |
| Shared TypeScript | Listener API client, types, queue and Infinity decisions, fetch-ahead and cache rules, session reconciliation, action availability and tests |
| Shared design tokens | Colors, type scale, spacing and motion from the [design system](../DESIGN.md), with CSS and native representations |
| Native views | Screens, lists, menus and gestures, shared between Android and iPhone |
| Existing web views | Browser links, keyboard controls, responsive layouts, accessibility and desktop administration |
| Platform integrations | Player, cache, system controls, Cast sender, credentials, storage and download jobs |

Keep the existing directories. Extract shared modules as real consumers appear. Feature code should ask whether an action is available. The integration layer knows the operating system, server capabilities and permissions.

The mobile PWA remains the reference for navigation, features and look: Hub, Playlists, Browse, Search, Profile, the mini player, Now Playing and Connect.

At revision `9c3affe`, 141 non-test TSX files under `src/` total 36,094 lines, plus 14,208 lines in [index.css](../src/index.css). The existing HTML, Tailwind utilities and global classes [need adaptation for native rendering](https://docs.expo.dev/workflow/web/). An across-the-board web migration would introduce significant work before demonstrating savings.

## Order of work

1. **Gate 0.** Queue and Infinity extraction, shipped in the PWA.
2. **Gate 1.** Android audio. Design the download contract and do the server work above alongside.
3. **Gate 2.** The deep dive on Android, held to the feel targets.
4. **Gate 3.** Offline on Android.
5. **The rest of the Android app,** including Connect and Cast.
6. **iPhone.**
7. **TV,** if still wanted.

The time limits are proposed. Record the commit, devices, versions and results of each gate. If evidence is missing at the deadline, follow the gate's stop outcome.

## Gate 0 · Can the queue and Infinity run outside the browser store?

**Limit — 7 engineering days. Deliver the extraction through the normal PWA release process.**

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

**Pass** when all 16 cases match, the trial touches one shared production module and zero platform files, and the shared tests run without DOM, browser player or Cast SDK imports. Require shared Infinity tests for a low queue, a late answer, Infinity switched off mid-request and a failed request. Require passing queue, store and album menu regressions plus one local and one connected-Cast PWA add/undo check, with restored order and no duplicate toast. This protects the existing PWA integration. Native Cast and receiver autonomy have a later trial. Follow the [normal release process](releasing.md) for the PWA. The engineering time limit excludes release scheduling.

**Stop** if the PWA regresses or the edit still requires a platform branch. Keep useful characterization tests, retain the working PWA path and revise the boundary before starting native feature work.

## Gate 1 · Can an Android phone play reliably?

**Limit — 7 engineering days.** Use one physical mid-range phone and a minimal test player. Pair over HTTPS with a revocable app key and test real Aurora streams with sync off. Locked playback with sync on has its own check under Connect.

[Expo Audio](https://docs.expo.dev/versions/latest/sdk/audio/) describes gapless playlists. The documentation reviewed did not explicitly cover HLS, so check fixed and adaptive HLS first, then direct playback.

| Test | Proposed pass condition |
| --- | --- |
| Start time | Meets the playback rows of the feel table. Record direct and HLS separately. |
| Locked hour | One 60-minute locked run with a track over 20 minutes. Let the queue run low with Infinity on. Music continues with no skipped entries or double plays. |
| Media expiry | Fetch an uncached segment after minute 15, then separately pause for 16 minutes and seek beyond the buffer. Playback resumes without restarting the song. |
| HLS session expiry | Pause for at least 40 minutes with no media requests, then resume beyond the buffer. The player loads a fresh manifest and returns to the position within 2 seconds of it. |
| Gapless | Listen to three continuous albums. No audible gap or overlap. |
| Controls and interruption | Lock-screen controls, a call and a headset disconnect all behave. A disconnect never starts the speaker. |

**Media lifetime.** The [descriptor](../server/routes/apiV1.routes.ts#L1661) issues a 15-minute token. The [HLS routes](../server/routes/media.routes.ts#L419) propagate it into rendition and segment URLs. A long song can therefore fail mid-track. Measure an unmodified descriptor first. Compare the existing [scoped media token](../server/routes/apiV1.routes.ts#L621) options of 1 hour and 12 hours before designing a new renewal protocol. Minting a token does not change an already loaded playlist. Verify that the player loads a fresh authorized manifest and that subsequent segment requests use the intended lifetime. Keep credentials out of logs and persisted queues. Choose the shortest workable lifetime and document the exposure and revocation tradeoff.

**Session lifetime.** The token is only one of two expiries. The server also removes an [HLS session](../server/services/hlsStream.service.ts#L30) after 30 minutes without a request, checking every 5 minutes. Segment requests then return 404 even with a valid token, so a longer token alone cannot cover a long pause. Loading the manifest again creates a new session. The player needs to treat a missing session like an expired token: resolve the source again and return to the saved position.

**Stop** building screens if this fails. Try a narrow player adapter for the failing operation within the same limit. At the deadline, choose another library or a Kotlin player built on Android's own media libraries.

## Gate 2 · Does the deep dive feel right?

**Prerequisite — server answer times within budget. Limit — 15 engineering days.** This gate decides the stack. Build one real path on the same phone, with fetch-ahead and the browsing cache underneath:

**Hub → play a playlist → Rays → artist → label → Label Radio → back to the Hub**

Include the mini player, Now Playing and the queue. The Rays signature, radar and sound map will probably need drawing again for native. Record the time each screen takes, because these screens predict the cost of the rest of the app.

**Pass** when:

- Every row of the feel table is met on this path, with music playing.
- After the first launch, no loading screen, skeleton, spinner or layout jump appears, including on a slow mobile connection and on pages never opened before. Record the screen and check it frame by frame.
- The path is tested twice: with an empty cache, and again with a warm one.
- The cache stays within its size limit, and clearing it loses nothing but speed.
- Back returns to the exact position on every screen.
- The queue and Infinity use the shared rules unchanged.
- In the side-by-side test, it feels as good as Symfonium and Spotify.

**Stop** if the bar is missed. Profile first: slow server answers or poor fetch-ahead would follow the app to any stack. If the remaining problem is React Native, rebuild the slowest screen in Kotlin with Jetpack Compose, in at most 5 engineering days, and compare the two. Choose Kotlin if it is clearly better, and accept that iPhone would then need its own views and a new plan for the shared rules. Do not lower the bar to keep the stack.

## Gate 3 · Can an Android phone play saved music offline?

**Prerequisite — an agreed, implemented download contract. Limit — 5 engineering days for verification.** The server currently advertises `offlineDownloads: false`. Before testing, define format and quality, resume and validation, per-account storage, encryption, quotas, playlist changes, sign-out, revocation and maximum disconnected lifetime. A disconnected device cannot immediately observe revocation.

Keep deliberate downloads separate from the evictable playback cache. Each download carries the titles, artwork and track order it needs. Offline, the app shows downloads only, and only complete tracks can play. Preserve the online queue separately and journal listens with stable IDs.

**Pass** after saving one album and one overlapping playlist. Interrupt a download, restart in airplane mode and play exactly the complete tracks. Finish the download, clear the playback cache and repeat. Reconnect twice and verify each listen is counted once, no other output is displaced and sign-out removes access to saved music.

**Stop** if any check fails. Keep downloads disabled and review whether to release Android without them.

## Connect and Cast before release

### A paused phone can become unreachable

**Proposed behavior** — Connect offers a phone as a live target while its event stream is registered. Remove disconnected phones from available targets. If the last output was that phone, keep its last known position visibly stale and offer **Play here** or instructions to reopen Aurora. Do not silently move playback, promise to wake a suspended app or replay a missed command.

The [command handler](../server/services/playbackSession.service.ts#L737) can return `409 OUTPUT_UNREACHABLE` when an active output has lost its stream, or `409 OUTPUT_NOT_ACTIVE` when reports have gone stale. A `202` means the server accepted the request. Only an output report confirms playback. See [events and commands](API.md#durable-playback-sessions-and-handoff).

**Separate integration check — 3 engineering days once mobile session control exists.** On each supported phone, pause and lock for 10 minutes, then try control from the PWA. Record whether the OS actually suspended the app. Also simulate a closed stream and an open stream with reports withheld. Run each of these cases three times.

- Refresh Connect within 5 seconds of the server registering a disconnect. Show unavailability immediately on either refusal. If an accepted command has no confirming report within 5 seconds, show “No response” and refresh state. A timeout alone does not prove the command failed.
- On foregrounding with network access, restore the stream and reconcile session and grant within 10 seconds. Require zero automatic takeovers, duplicate listens or delayed command replays. Test both a still-current grant and a replacement claimed elsewhere.
- With sync on, play for at least 75 minutes with the phone locked, once per phone. The [output credential](API.md#durable-playback-sessions-and-handoff) lasts one hour, so the run must cross a renewal. Require continuous reports, one successful renewal, and a pause and a resume sent from the PWA after it, each confirmed by a report within 5 seconds. Require zero lost grants or duplicate listens.
- If the checks fail, hold remote-control support on that target. Verify local playback with sync disabled separately. Never enable synchronization as a workaround.

### Which receiver can an iOS store build discover?

**Open product decision before iOS Cast work.** [Google's discovery instructions](https://developers.google.com/cast/docs/ios_sender/permissions_and_discovery) require the receiver-specific Bonjour service in the shipped `Info.plist`. [Aurora's server](../server/index.ts#L390) reads `CAST_RECEIVER_APP_ID` per installation. A single store build cannot assume discovery works for arbitrary owner IDs supplied later. This concerns the iPhone sender, independently of the standalone Apple TV app.

| Choice | Consequence |
| --- | --- |
| One registered Aurora receiver | Declare a known ID in the app. Decide who hosts and updates the receiver, how it reaches each server and how credentials and privacy are protected. Assess the dependency against Aurora's self-hosting principle. |
| No custom receiver support on iOS | Keep owner-specific receivers on existing supported senders. Hide unsupported iOS launch actions. Control an already active receiver through the Aurora session when permitted. |

**Recommendation** — Leave custom launch off on iOS until a shared receiver is approved and verified. Do not silently substitute the default receiver. In the iPhone Cast trial, allow 3 engineering days to test discovery, launch and rejoin on two server configurations. Require five successful cycles each for every advertised configuration and a 60-minute [receiver autonomy](cast-receiver-output.md) run with the sender closed. Withhold the failing capability at the deadline.

## iPhone

Start after gates 1 to 3 pass on Android and the review below is done. Repeat gates 1 and 3 on a physical iPhone, and hold the gate 2 path to the same bar against Spotify and a leading Subsonic client on that phone. Shared rules carry over. iOS background limits, audio sessions and Cast need their own work.

### Licence and distribution, before any iOS work

Record a rights review for the actual shared files, dependencies and planned signing and distribution route. Compare [Aurora's AGPL-3.0-only licence](../LICENCE.md), particularly section 10, with [Apple's agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) on open-source terms, signing and content protection. A private build alone settles none of those questions.

Git history identifies [one outside contribution, d7ff4f6](https://github.com/destroptor-spec/NorthernLights/commit/d7ff4f6a0b47dca964f59361ccd403b2c542b745), merged in PR #5. It changed only desktop volume wheel and keyboard controls in [PlayerControls.tsx](../src/components/PlayerControls.tsx#L358). Some lines remain. The [README at that commit](https://github.com/destroptor-spec/NorthernLights/blob/d7ff4f6/README.md#license) carried MIT terms. The AGPL change came later in `0398b57`.

The proposed queue extraction excludes those controls. No need for additional consent from that contributor is apparent for that extraction. If reusing the controls, verify the applicable contribution terms and any separate agreement. [GitHub's contribution terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#6-contributions-under-repository-license) and the [MIT permission to sublicense with notices](https://opensource.org/license/mit) are relevant. Authorship alone does not establish a need for fresh consent. Preserve required notices and check the provenance of later changes separately.

AGPL section 7 allows a copyright holder to add permissions for code they own. An App Store exception is worth deciding early, while nearly all commits come from one author. Get legal advice on its wording and on third-party code it cannot cover.

**Stop** iOS work until a compatible route is documented. If rights are uncertain, exclude the affected code, obtain permission or seek legal review. The history check does not clear the app for distribution.

## TV, if still wanted

Cast already covers Google TV and Android TV, so a standalone app adds the most on Apple TV. Start only once the phones are maintained comfortably.

[Expo's TV guide](https://docs.expo.dev/guides/building-for-tv/) describes phones and TVs in one project through [React Native TV](https://github.com/react-native-tvos/react-native-tvos), a community fork used in place of React Native. Do not adopt it for phones beforehand. Trial one album rail and album screen with the remote alone, and check that the phone build is unaffected. If the phones move to Kotlin, reconsider this route.

## API and release work

Build on [Listener API v1](API.md) and [playback sessions](playback_sessions.md). Use one independent app-key client with injected server URL, credentials and client identity. Keep browser storage outside the shared client.

- Do the server work listed under feel, with its documentation and generated contract.
- Type the generic discovery, pairing, Hub and ranked search responses in [OpenAPI](openapi/aurora-v1.json). Define native local playback alongside the existing `browser`, `cast` and `receiver` output kinds without breaking installed clients.
- Audit PWA-only filters, concerts, videos, preferences and receiver configuration. Add listener coverage where needed.
- Preserve the server's sync policy. Count session listens through output reports and isolated listens through idempotent playback reports. Test takeover, restart and [Listen together](listen-together.md) separately from the local audio trial.
- Build from one source tree. Check current and previous supported client/server combinations and release signed builds independently. Defer desktop installers, Tizen, webOS, Android Auto and CarPlay.

**Evidence so far** — The queue baseline is an isolated simulation. Repository and documentation checks establish the starting point. The reference apps have not been measured. Server answer times have a first measurement at 36,000 tracks, not yet at 100,000. The PWA extraction, licence clearance, native builds and all device gates remain outstanding.
