# Google Cast in the Android app

This is the first Android sender implementation, in version 1.2.0 of the app. **Connect** lists the speakers, groups and TVs nearby, and a tap on one casts to it. The selected speaker or TV downloads the music directly from the listener's server. The phone sends playback commands and shows the receiver's progress.

Use the APK and the server's web build from this branch together. The APK contains the sender. The server delivers the screens and their half of the bridge. The existing server API and receiver already support this flow. Physical playback still needs verification.

## Walkthrough of the existing system

### Server

1. [Server startup](../server/index.ts) serves the app and receiver. Its public `GET /api/client-config` reads `CAST_RECEIVER_APP_ID`. That ID selects the receiver registered for this installation. The Cast device needs to resolve the hostname and trust its HTTPS certificate. USB forwarding to the phone cannot make a server reachable from a speaker.
2. [API v1](../server/routes/apiV1.routes.ts) mints a dedicated 12-hour media credential at `POST /api/v1/auth/scoped-token`. A separate `POST /api/v1/artwork/links` signs individual covers. This lets a receiver fetch artwork without putting the listener's login in metadata.
3. [Media routes](../server/routes/media.routes.ts) serve the master playlist at `/api/stream/:trackId/playlist.m3u8`, the media playlist and the segments for that stream. [The HLS service](../server/services/hlsStream.service.ts) prepares each session, checks playlist readiness and probes the first segment. Cast uses fixed AAC in MPEG-TS, at most 48 kHz. Auto and Source map to 128k. The phone's local original-file and adaptive playback choices stay local.
4. The receiver can also send authenticated status to `POST /api/cast/status`. [The relay](../server/services/castStatusRelay.service.ts) publishes transient `cast.status` events to the account that owns the media credential. This gives a sender a second way to hear status if Cast messages are lost. It works with playback sync off.
5. With sync enabled, the server also maintains a durable playback session. A claim at `/api/v1/playback-sessions/:id/output` assigns an output and generation. A controller can refresh the current grant and an authorized receiver can renew its own credential within its limit. A newer claim displaces an older output. An accepted command still needs a playback report to establish what played.

### Receiver

[The CAF receiver](../public/receiver.html) intercepts LOAD. The first request names the casting client and carries the scoped media token in request-level `customData`. The receiver's request handlers add authentication to HLS requests. The public media URL stays free of credentials. Each item's `media.customData.queueEntryId` distinguishes two occurrences of the same recording.

The receiver plays its queue, renders artwork and Up Next, and handles buffering, errors and idle timeouts. It broadcasts `aurora.status` on `urn:x-cast:aurora.status` at transitions and every five seconds during active playback, including pause. Status carries the entry, transport state, time, duration, current sender ID and capabilities. The direct message and its server relay share a timestamp. The original protocol names are intentional.

After a LOAD supplies media access, a capable receiver advertises `session-follow`. [The receiver follower](../public/receiver-follow.js) accepts a grant for `receiver:<Cast session ID>`, follows server events, builds the queue, reports progress and renews access. The sender then leaves queue changes to the receiver. This is the path for continuing past the sender's loaded items while the phone sleeps. See [receiver output](cast-receiver-output.md) and [takeover](cast-takeover.md).

### Browser and PWA

[Connect](../src/components/ConnectMenu.tsx) reads [Cast status](../src/hooks/useCastStatus.ts) and asks [CastManager](../src/utils/CastManager.ts) to open the picker. In Chrome, the Web Sender SDK owns discovery and the Cast session. The manager picks the starting position from local playback or the followed output, bootstraps a bounded queue, maps SDK item IDs to queue entries, reconciles edits and watches for stale transport. [PlaybackManager](../src/utils/PlaybackManager.ts) routes the existing controls.

[SessionMirror](../src/utils/SessionMirror.ts) claims the output when sync is enabled and arranges receiver handover. [SessionFollower](../src/utils/SessionFollower.ts) recognizes another device playing the same listener's music. The [startup wiring](../src/main.tsx) also routes relayed status when sync is off. A join to control an existing output must leave its queue intact. A takeover must leave the previous sender silent.

## What changes on Android

[The WebView](../android/app/src/main/java/app/norsona/WebScreen.kt) exposes `NorsonaAndroid` on the chosen server origin. [The page](../index.html) skips loading Google's browser sender there. Connect, the queue, the mini-player, Now Playing, health toasts and sync policy stay shared. The Android local output picker continues to handle Bluetooth and other local routes.

| Step | Android behavior |
| --- | --- |
| Discover | [NativeCast](../android/app/src/main/java/app/norsona/NativeCast.kt) reads the configured ID after pairing. It sets up the Cast framework for that server and uses its route selector. A failed config fetch is tried again after 5 seconds, then ever less often, up to every 5 minutes. While the app is on screen it asks Android for Cast devices itself: the SDK only starts looking when the app comes to the front after the SDK has started, and here it starts with the app already open. |
| Choose | The app sends the page its devices (`castDevices`: route ID, name, kind) when the list changes, and Connect shows a row for each. A tap sends `castTo`, and selecting that route makes the SDK start the session. A page from an older server has no such rows; its **Cast to a device** sends `chooseCast`, which opens Android's own chooser. An older app sends no list, so a newer page shows that row too. |
| Join | The native sender requests the receiver's status, then asks the page for a queue. The page checks for playback elsewhere and sends entry IDs, track metadata, position and play intent. A fresh idle route gets a volume ceiling of 30%. Joining an existing session leaves its volume alone. |
| Transfer | [NorsonaPlayer](../android/app/src/main/java/app/norsona/NorsonaPlayer.kt) pauses and clears local ExoPlayer. [CastMedia](../android/app/src/main/java/app/norsona/CastMedia.kt) builds the LOAD. Kotlin uses the paired app key to obtain media access and signed covers. The page never passes that key, a login or a receiver credential across the bridge. |
| Control | [NativePlaybackManager](../src/utils/NativePlaybackManager.ts) and [WebBridge](../android/app/src/main/java/app/norsona/WebBridge.kt) carry the existing player commands and numbered state updates. [CastPlayback](../android/app/src/main/java/app/norsona/CastPlayback.kt) uses the remote client and receiver messages. Changing tracks leaves the Cast volume alone. A song that fails is reported and can be skipped or played again; the session ends only when nothing has played in it yet. |
| Outside the app | [CastControls](../android/app/src/main/java/app/norsona/CastControls.kt) shows Android the Cast device as a player. The app's own media session changes to it while casting, so the notification, lock screen and volume keys control the device and Android keeps the app awake while it plays. |
| Edit | [CastQueue](../android/app/src/main/java/app/norsona/CastQueue.kt) starts at the selected occurrence with up to 30 entries. LOAD and insert payloads are trimmed to 24 KiB. Edits keep the playing item and matching successors, remove obsolete items and refill in batches of up to 20. Partial or inconsistent SDK IDs defer the edit. |
| Follow | The bridge sends the session ID, output ID, generation and request ID. Kotlin refreshes that exact grant with its own app key, checks the response and sends the credential directly to the receiver. A matching acknowledgement confirms handover. The receiver then manages the queue. |
| Reconnect | A surviving session reattaches callbacks. After process loss a custom receiver must identify this client and a queue occurrence still present on the phone. Active local playback blocks automatic adoption. Restoration sends no replacement LOAD. Without proof of ownership the app leaves the receiver playing. |
| End | **This device · Stop casting** returns to the current occurrence and position and resumes only if it was playing. Takeover, sign-out and unexpected loss never start local audio. Stop and status messages are scoped to a Cast session. |

A server that successfully returns an empty receiver ID selects Google's Default Media Receiver, as in the PWA. It gets a direct file URL with a scoped media token visible to other senders in that Cast session. Format support depends on the device. It lacks Norsona's status channel, autonomous session following and ownership check for cold restoration. Already queued URLs can expire. Prefer the configured receiver for private media and long sessions.

## Device checks before release

Use a paired Android phone with Google Play services, a reachable HTTPS server and a Cast device on the same discovery network. Record the APK and server revisions, Android version, receiver model, receiver configuration and sync setting. Separate an SDK connection from actual audible playback.

1. Check discovery with no routes, a speaker, a group and a TV. Switch a device off and on with Connect open and watch its row go and return. Close Connect without choosing and confirm local playback continues. Check Bluetooth separately. Switch servers and verify the configured receiver changes. Also try a server with a blank ID.
2. Cast while playing, paused and idle. Compare the selected occurrence, position, artwork, sound and volume on both ends. Try an album with the same song twice, a high sample rate source and a long queue. Verify only one output is audible.
3. Exercise pause, resume, seek, skip, volume, Play Next, append, reorder, undo, shuffle, repeat and a queue replacement. Cross the first 30 items. Let the queue end, then play again. Check the phone's notification, lock screen, hardware keys and sleep timer.
4. With sync off, lock the phone and let the queue advance. With sync on, confirm handover and play for at least 75 minutes across credential renewal. Close the sender, control playback from the PWA and check for duplicate plays or listens.
5. Interrupt Wi-Fi, recreate the page and restart the app. Check a matching queue, a missing entry and a second device taking over. Compare explicit Stop with receiver shutdown, sign-out and server change. Check that a late command cannot stop the replacement session.
6. Repeat a browser cast, queue edit and handback. Inspect fresh, redacted receiver and HLS logs alongside audible results. The [Cast checklist](cast-design-checklist.md) and live log checks require a real run. A passing build or unit test cannot validate these cases.
