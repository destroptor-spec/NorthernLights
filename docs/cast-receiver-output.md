# Cast receiver as its own output (Phase 5 spec)

Status: **built** (updated 2026-10-19). PR A shipped (#113–#115, with #118
and #122). PRs B–E, the probe and #137 merged as one stack in #138
(2026-10-16), followed by #141 (wait for CAF queue batches to land). Server
Infinity for receivers came with #140. Verified on the NAD (checklist rows
22–26) and a speaker group. The Beoplay A9 (row 27) followed the session
itself and played for about 2.5 hours without issue with the phone locked
and no other device running Norsona, so with only the receiver and the server
at work (2026-10-19, `receiver-session-follow :: started`, credential renewed while
playing), and its plays were scrobbled to Last.fm by the server (#158);
remote commands and queue edits (rows 24–25) were not run on it separately. Of the
[verification](#verification-phase-5-done-when-from-the-design) list, only
token expiry with no phone is not yet confirmed. Background and the full design: [playback_sessions.md](playback_sessions.md)
(Cast receiver as an output, Receiver authentication, Phase 5). Care rules:
[cast-design-checklist.md](cast-design-checklist.md) and the receiver
regression caution (one issue per PR, sender-side first, receiver only when
provably needed).

## Why

Prod, 2026-10-13: the phone cast to the NAD, and Play on the idle desktop
started local playback there while the phone paused the NAD. Andreas expected
the music to stay on the NAD with the desktop in control. Today only the
device that started casting can drive the receiver, and only while it is
awake. Since #113–#128 an idle device can control the NAD through the phone
("Play where?" → the NAD), but only while the phone is awake: locked, it
relays late or not at all, Infinity stops topping up, and nothing can stop
the NAD from another device (prod 2026-10-14).

**Goal:** the NAD is the session's output. Any of the user's devices controls
it through the server, the phone may sleep or leave, and the receiver keeps
playing and reporting on its own.

## What the listener sees

- Phone casts to the NAD. The desktop shows "Playing on NAD Forstærker" with
  live progress (works today).
- On the desktop, "Play where?" → the NAD makes it a remote for the NAD, as
  today, but the commands go to the receiver itself, not through the phone.
- "On this device" moves playback to the desktop, and the NAD stops (as #128
  does for a casting phone today).
- A queue edit on any device (Play next, remove, reorder) reaches the NAD
  within a second or two.
- The phone can be locked or closed for an hour; the NAD plays on.
- If no device has refreshed the receiver's credential for 12 h, the NAD plays
  out what it already has, then shows *Open Norsona to keep playing*.

## Plan: five PRs, receiver last

Each ships alone and leaves today's behaviour intact. Only PR D (and the
probe's message handler) touch `public/receiver.html`. Built order: A, B, C,
the probe, E, then D.

### A. Remote commands for browser outputs (no receiver) — **shipped**

Built as #113 (server), #114 (the output carries commands out) and #115
("Play where?"), with #118 (commands reach only an output whose event stream
is open: `409 OUTPUT_UNREACHABLE`; a stream names its device with `clientId`)
and #122. The receiver in PR D must therefore keep an `/events` stream open,
naming its own output ID, or commands for it are refused. What follows is the
original plan, kept for reference.

The command path is the same for a browser output and a receiver, so build and
prove it where it is safe first. This is also Phase 3's "remote control".

- `POST /api/v1/playback-sessions/:id/commands` with
  `{ type, requestId, outputGeneration, …args }`. Types: `play`, `pause`,
  `seek {positionMs}`, `next`, `previous`, `jump {entryId}`.
- The server checks the generation (`409 OUTPUT_GRANT_REPLACED` when another
  device has taken over since) and publishes `playbackSession.command` to the
  user's stream. It is transient, like `progress`: a command older than a few
  seconds is never replayed into a reconnecting output.
- The output applies the command and its next report confirms it. The sender
  shows the result from the report, not optimistically, apart from the
  spinner.
- Web app: an idle device following a playing output sends commands instead of
  taking over. The #106 prompt and the Next/Previous prompt go away; "Play
  here" moves to an explicit device menu.
- Guarded by the sync setting (403 `PLAYBACK_SYNC_DISABLED`), like every
  session route.

Verify on prod with two browsers: pause, next and seek on one control the
other.

### B. Receiver credentials (server only) — built (feat/receiver-credentials)

Phase 1's leftover "session-bound receiver tokens".

- A controller claims the output **for a receiver**:
  `POST /playback-sessions/:id/output { kind: "receiver", name }`. This needs
  a new kind. #106's `cast` means "a browser that casts", and stays for
  receivers that do not follow the session.
- The response carries a `receiver` credential: a scoped token with
  `sid`/`oid`/`gen`, 12 h, never minted by `/auth/scoped-token`.
- It is allowed exactly:
  - its own session: `GET`;
  - reports;
  - `/events`, filtered server-side to its own session's events;
  - `POST /tracks/:id/playback` for media URLs;
  - `/recommendations/next`, for Phase 4 later.
- A refresh (`POST …/output/refresh`) re-mints for the same, still-current
  grant only.
- As built: the claim needs `castSessionId` and the output ID is
  `receiver:<castSessionId>`; the credential carries `renewableUntil` (the
  `cap` claim, 24 h after a controller issued it), and the receiver renews it
  itself with `POST …/output/renew` (same cap). Unbound `receiver` tokens from
  `/auth/scoped-token` are gone. The API reference is docs/API.md.
- Contract tests as in Phase 1: wrong `sid` denied everywhere, a replaced grant
  refused, a refresh cannot revive one, no access to other sessions or
  playlists.

### C. Sender hands the receiver its credential (sender only) — built (feat/receiver-handover)

- When sync is on and the receiver advertises `session-follow` (PR D), the
  sender claims the output for the receiver (`kind: "receiver"`, with the
  Cast session ID) and hands it `{ sessionId, outputId, generation, token,
  expiresAt, renewableUntil }` in an acknowledged `aurora.session.follow`
  message on the Norsona channel (`aurora.session.follow.ack` with the
  `requestId` and `ok`). Three tries, five seconds each.
- **Not in the LOAD** (changed while building): the receiver names its caps
  only in `aurora.status`, which it first sends once something is loaded, so
  the sender cannot know at the first LOAD. The sender therefore casts exactly
  as today, as a `cast` output, and switches the claim to the receiver when
  its caps arrive. The same message serves a joined or rejoined session.
- If the receiver does not take it, the sender claims back as `cast` and
  reports as today, and does not try that Cast session again.
- While the receiver holds the output, the sender mirrors queue edits but no
  longer reports (the receiver does). Each renewed credential is handed over
  again with the same message (no separate `norsona.auth.refresh`), and the
  sender refreshes on every wake (at most once a minute), which also renews
  the 24-hour cap.
- When the sender leaves the Cast session, it lets go of the output and the
  receiver plays on; it claims again only when it plays itself.
- A receiver without the capability gets exactly today's LOAD and messages.
- The second-sender rules (#119/#123: a device joining a Cast session another
  device casts leaves it again) also recognise a `receiver` output: its
  `castSessionId` is the Cast session the receiver runs in. The server reads
  it from the stored output ID (`receiver:<castSessionId>`), so unlike a
  `cast` output's it survives a server restart (prod 2026-10-20: a desktop
  joining right after a deploy reloaded its queue over the TV). The device that
  claimed it (the session's `ownerClientId`) rejoining that Cast session is
  not a second sender. A take-over by a
  `receiver` output on the same Cast device leaves the music alone, and a
  silent `receiver` output stays followed, like a `cast` one.
- Log markers: `receiver-can-follow`, `receiver-session-handover`,
  `sync-receiver-handover-failed`, `sync-receiver-left`,
  `sync-receiver-stopped-following`, `sync-receiver-restart-gave-up`;
  checklist row 20.
- No kill switch (decided): a rollback of the receiver is the way back.

### D. Receiver follows the session (`receiver.html`) — built (feat/receiver-follows)

As built: the logic lives in `public/receiver-follow.js` (ES5 style, held to
ES2017 and to Chrome 62's APIs by `npm run verify:receiver`), loaded by
`receiver.html` and served `no-cache` with it. `receiver.html` itself only
creates the follower (when the module loaded and EventSource and fetch
exist), advertises `session-follow`, answers `aurora.session.follow`, tells
the follower about media status changes, and shows *Open Norsona to keep
playing.* when the credential has run out. It does not stop following on a
LOAD: CAF moving to the next queue item runs through the same LOAD
interceptor, and treating that as a sender's LOAD ended following at every
track change (prod 2026-10-16 19:42 and 19:47). Senders that follow the
session never LOAD (PR E), and a second sender leaves (#119/#123). Details that differ from the plan below:
- **The media token Cast uses** (6a-2, docs/listen-together.md, 2026-10-27).
  What a Cast session shows every sender (item URLs, `customData`, artwork)
  carries a 12-hour media token of its own, never the login's 30-day one.
  - **The sender** mints it (`POST /auth/scoped-token` with `expiresIn: 12h`)
    before its first load (marker `cast-media-token`) and renews it two hours
    before it runs out.
  - **While connected,** it sends the renewal to the receiver privately
    (`aurora.media-token`; a sender's message reaches only the receiver).
  - **The handover** gives the receiver the same token (`mediaToken`).
  - **A following receiver** renews its own with its credential
    (`POST …/output/renew` returns `mediaToken`). Meanwhile it ignores
    `aurora.media-token` from senders (`receiver-media-token
    result=ignored-following`), so no other sender can swap the token it
    streams with.
  - **The receiver** puts its newest token on every request (manifests and
    segments, and the first `contentId`), over any older one in the URL.
  - **Not broadcast (6a-3, artwork 6a-4):** nothing the session broadcasts
    carries the token.
    - Artwork uses the track's signed link (`/api/v1/artwork/<hash>?sig=…`),
      which opens that one image with no credential, so neither the sender
      nor the receiver adds a token to it. That suits the phones' media
      notifications too, which fetch artwork without signing in.
    - Artwork a queue holds unsigned (saved before links were signed) gets
      signed links from `POST /artwork/links` before a load, in one request
      (`cast-artwork-links result=signed`). If that request fails, or the link
      comes from an older server, the artwork keeps the token.
    - The sender puts it in the LOAD request's own `customData`, which isn't
      part of the media status, and sends HLS URLs without it.
    - The receiver's LOAD interceptor takes it from there (or, from an older
      sender, from the media's `customData`), then removes it from the media,
      the queue items and each HLS `contentId`. Its request handlers add it to
      every manifest and segment request.
    - A progressive load (the default receiver, or `audio/flac`) keeps the
      token in its URL, because the platform player fetches that URL
      directly.
    - The sender checks every media status and logs `cast-broadcast-token
      seen=none` once per Cast session, or `seen=contentId|customData` where a
      token turns up.
  - **Receivers loaded before this change** keep the 12-hour token from the
    LOAD and don't renew it. Only a Cast session running over 12 hours across
    a deploy is affected.
- Items are built like the sender's (stream URL with the Cast quality from the
  handover and `codec=aac`, no token, which the request handlers add; artwork
  from the track's signed link, with no token (6a-4)), not through `POST /tracks/:id/playback`, whose
  15-minute media tokens would expire before a queued item plays.
- The window keeps the common prefix of what follows the current item, drops
  everything after it and appends the rest of the session's next 9 entries,
  in one `removeItems` and one `insertItems`; previous items stay. The item
  that plays is never removed: when its entry is gone the receiver jumps to
  the session's current entry first (`QueueUpdateRequestData.currentItemId`
  through `sendLocalMediaRequest`). A jump to an entry outside the window,
  and `load`, start a new window with `playerManager.load`.
- A handover for another session while this one still plays here is taken
  only after a check with the server shows this session's output is no longer
  the receiver (another device took it, or the session is gone); otherwise it
  is refused (`receiver-handover-refused`), and a failed check refuses too.
  Any sender in the Cast session can send `aurora.session.follow`; with
  Listen together that includes a guest's phone (docs/listen-together.md,
  6a, 2026-10-27). The same session (a renewal, a newer grant) needs no check.
- Being replaced has three cases: another device elsewhere (stop the
  music), a newer grant for this same receiver (wait for its handover, play
  on), and a sender in this Cast session claiming as a plain Cast output
  (stop following, play on).
- The receiver advertises `session-follow` (and takes a handover) only once
  a LOAD has given it a media token, and the sender counts the capability only
  from a status that names a loaded entry. Prod 2026-10-16 19:27: the
  receiver's startup status already named it, the sender handed over before
  loading anything, PR E then blocked the sender's own first LOAD, and the
  receiver, without a media token, could neither play nor log.
- Plays, skips and scrobbles are counted by the server from the receiver's
  reports, like any output's (2026-10-19), so they continue with the phone
  asleep.
- Shuffle is not applied on the receiver: the sender chooses the next track
  and sends a `load`.
- The receiver says in every `aurora.status` whether it follows a session
  right now (`following`, a bare boolean, since every sender in the Cast
  session receives it), and sends a status at once when following ends. A
  sender that handed it the session and sees `following: false` refreshes the
  credential on the server and hands it over again, at most once a minute and
  three times until the receiver follows again (markers
  `sync-receiver-stopped-following`, `sync-receiver-restart-gave-up`). This
  covers a credential that ran out while the phone slept, or a renewed one
  that never reached the receiver. The server mints it only for the user's
  current grant, so a replaced receiver is never revived: the refresh fails
  and the sender lets go. Older receivers send no `following`, and senders
  ignore it from them.
- A sender hands a credential only to the receiver its grant names
  (`receiver:<castSessionId>` against the current Cast session, checked right
  before sending); otherwise `receiver-session-handover` logs
  `result=other-cast-session`. When casting moves to another device during a
  claim or a refresh, the credential could otherwise reach the new receiver.


All of it only when the LOAD carries `sessionId` and `receiverToken`. Without
them the receiver runs today's code path, unchanged.

- **Advertise** `session-follow` in `caps` (the existing capability list).
- **Follow** `GET /api/v1/events?token=<receiverToken>`, same origin as the
  receiver page, so there is no CORS. Fall back to polling `GET` on its
  session every 5 s if the stream fails twice (decided per device by the
  probe, below).
- **Reconcile** the CAF window with the session's upcoming entries by
  `queueEntryId`:
  - insert (`queueManager.insertItems`, proven in #56);
  - remove (`removeItems`);
  - reorder (remove + insert);
  - current entry deleted → jump to its successor;
  - refill below 5 remaining, up to the existing count and byte caps;
  - repeat-all by refilling from the head, with CAF repeat off when the window
    is shorter than the queue.
- **Commands** from PR A applied through `playerManager`: play, pause, seek,
  queue jump.
- **Reports** every 10 s and on every change, with its credential, exactly like
  a browser output; also `played`/`skipped`.
- **Handover:** accept `aurora.session.follow` from any connected sender,
  adopt the newest generation's credential, and answer
  `aurora.session.follow.ack`. Advertise `session-follow` only when it can
  actually follow (EventSource or fetch available).
- **Replaced** (`playbackSession.handedOff` to another output, or
  `OUTPUT_GRANT_REPLACED` on its own calls, e.g. "On this device" elsewhere):
  stop, since no sender may be connected to stop it. A take-over by a sender
  in its own Cast session (a `cast` or `receiver` claim naming its Cast
  session) is not a reason to stop.
- **Taken over by another device's LOAD** (2026-11-02,
  [cast-takeover.md](cast-takeover.md)): a LOAD whose request names another
  `castingClientId` than the device casting here ends following. The session
  gets a last report (`stopped`, reason `taken-over`), and the player plays
  on into that LOAD. CAF's own queue advances and the follower's own loads
  name nobody and change nothing. Marker: `receiver-cast-taken-over`.
- **Expiry** (401 on its own calls, past `renewableUntil`): stop following,
  play out the window, then the idle state *Open Norsona to keep playing*.
  Never stop mid-track, never fall back to another credential.
- New log markers: `receiver-session-follow`, `receiver-window-reconciled`,
  `receiver-command-applied`, `receiver-report-failed`,
  `receiver-follow-stopped`.

### E. Sender becomes a pure controller (sender only) — built before D (feat/receiver-controller)

**Order changed (2026-10-15, Andreas agreed): E ships before D, dormant.**
D cannot go live without it. Once the receiver keeps its own queue in line
with the session, the casting device's model of the Cast queue (entries,
order and the CAF item IDs it predicts by counting) is wrong. Its mirror
also treated its local queue as authoritative, so it would undo every other
device's edit. E switches all of that off while, and only while, a receiver
follows the session: the handover of PR C was acknowledged for this device's
current grant. Until a receiver advertises `session-follow`, nothing changes.

While the receiver follows the session, the casting device:
- **loads, inserts, removes, moves, repeats and refills nothing on the
  receiver**. Every Cast queue path returns early (`castQueue`,
  `ensureQueuePlayback`, append, insert-next, remove, move, repeat, the
  window reconcile), logged as `cast-queue-left-to-receiver op=…`. It lets go
  of its window (`queue-window-released reason=receiver-follows`), so no item
  ID is predicted any more.
- **starts tracks with a session command**: `playAtIndex` (and with it Next,
  Previous, a tap in the queue, a new album) first sends its pending queue
  edits, then `load { revision, entryId }`. Play, pause and seek keep the
  existing Cast path (media channel, `aurora.control`) as the low-latency path.
- **sends its own queue edits to the session** through the mirror as before
  (anchored patches, which the receiver picks up), but no longer reports.
- **takes the session's queue as the one that counts**: a newer session
  (another device's edit, a remote load) is shown here
  (`sync-receiver-queue-adopted`), and an edit of its own that lost to a
  newer change is dropped rather than replanned over it (`sync-edit-dropped`).

Markers: `sync-receiver-follows`, `cast-receiver-follows`,
`queue-window-released`, `cast-queue-left-to-receiver`,
`sync-receiver-queue-adopted`, `sync-edit-dropped`.

**Idle devices' queue edits** (built on feat/idle-queue-edits): while an
idle device follows a receiver that plays the session itself, its queue
edits (Play next, remove, reorder) go to the session as anchored patches,
planned against the session it last read and sent once more at a newer
revision if one won meanwhile (`sync-queue-edit-sent`); an edit that cannot
apply any more leaves the session's queue shown (`sync-queue-edit-refused`).
Clearing the queue there does not stop the receiver. Since Phase 3 every
output takes the session's queue, so the same holds when the idle device
follows a browser or plain Cast output.

**Still open for D:**
- If another sender takes the receiver over inside the same Cast session
  while this device stays connected, this device manages the queue again
  without a window, and its next skip loads in full. The second-sender rules
  make that rare. *Settled by the Cast takeover work (#218–#221, 2026-11-03):*
  the last caster wins, and the replaced device leaves the Cast session and
  steps back to local (`cast-taken-over`); it no longer stays connected to
  manage the queue. See [cast-takeover.md](cast-takeover.md).

### After the queue ends (sender only, 2026-11-05)

The receiver's queue ended while the sender stays connected. Prod 2026-11-05
11:15: the phone cast a single, slept, and woke as it ended. Every
Play/Pause on the SDK's old media answered `session_error`, and song taps
went to a receiver no longer following (`result=replaced`). Only Stop
worked.

Andreas: stay connected and idle; Play casts again; the receiver closes its
app after 5 minutes of nothing (its `IDLE_STOP_MS`).

- **Ended:** the receiver says it's idle with nothing loaded (`aurora.status`
  IDLE, no `queueEntryId`) for 2 s, after media of this sender played in that
  Cast session (`cast-media-ended`).
  - Between two tracks it's idle for a moment only (about 230 ms).
  - Not on a fresh join, and not within 10 s of this sender's own LOAD.
  - A `session_error` with the transport alive asks the receiver at once. The
    60 s watchdog verdict counts too.
- **Then:**
  - this sender no longer counts the receiver as following, so songs and
    skips load directly again;
  - Pause just shows paused;
  - Play casts the queue again from the start of its track
    (`cast-media-ended-replay`);
  - the old media isn't hydrated from.
- **Ends:** when anything plays there again (`cast-media-ended-cleared`).
  A LOAD of its own doesn't end it until the receiver plays: a LOAD that
  fails left song taps going to a receiver that was gone.
- **Closed while asleep:** the receiver closes the idle app after 5 minutes.
  A phone asleep then hears no SESSION_ENDED; on waking its connection is
  dead and can't be rejoined. With the queue ended, that's the cast's
  normal end: it ends here, quietly (`cast-closed-while-idle`), not as
  "Lost connection" with Retry (prod 2026-11-05 11:52). With something
  playing it stays a lost connection.
  Once the queue has ended, the SDK may hold no media, so the wake-up
  refresh sends nothing. The sender then asks the session itself
  (`cast-media-ended-transport-dead`). A dead connection goes to recovery,
  which either rejoins quietly (still inside the 5 minutes) or ends the
  cast as above (prod 2026-11-05 13:49: the phone kept "Casting from NAD"
  on every unlock).

## Live checks before PR D (probe, no product change) — built (feat/receiver-probe)

Castlite (B&O) may lack `EventSource` or `fetch`, and how long a stream
survives idle is unknown per device. The probe answers this per device
before any product code.

**How it ships:** in the one receiver app, inside a new `aurora.probe`
message handler that runs only when a sender asks. An older receiver ignores
the message; nothing else in `receiver.html` changes. To run it: turn on
Settings → Playback → Cast diagnostics, cast, then **Run probe** (shown only
while casting). The sender mints a 15-minute `sse` token and sends it in
`aurora.probe`; the receiver acknowledges (`aurora.probe.ack`, `accepted`
false while a probe still runs) and logs to `/api/cast/log`:

- `receiver-probe start`, then `receiver-probe env`: `eventSource`, `fetch`,
  `readableStream`, `abortController`, the queue APIs it has (`queueApis=`),
  whether `QUEUE_REORDER` exists, and the user agent;
- `receiver-probe fetch`: a streaming fetch of `/api/v1/events` (status, ms to
  headers, first chunk; the server's keepalive is every 20 s);
- `receiver-probe eventsource`: an EventSource held for ten minutes, logging
  open, every error (with `readyState`), reopen, and the close with
  `heldMs`/`opens`/`errors`/`events`.

The sender logs `receiver-probe-sent result=started|busy|unanswered`. The
stream registers as client `receiver-probe`, which nothing sends commands to.

**Not probed: queue edits.** The original plan inserted, removed and
reordered items on the live queue. That is unsafe today: every inserted item
uses up a CAF item ID, and the sender predicts the IDs of the items it
inserts by counting (castQueueWindow.ts, `assignInsertedItemIds`). After a
probe its Play Next and refills would map to the wrong items until
contradicted (wrong-track jumps, failed mirrored edits, "Cast queue update
unconfirmed"). An item inserted next could also be played. So the probe only
lists which queue APIs exist; real `removeItems`/reorder behaviour is
verified with PR D.

**Consequence for PR D:** once the receiver edits its own queue, the
sender's item-ID prediction is wrong too. PR E (built first) handles it:
the sender stops managing the window while the receiver follows.

Devices: NAD Forstærker, Stue TV, Beoplay A9, and one speaker group.

## Verification (Phase 5 "done when", from the design)

Per device in the matrix:
- playback continues for at least 1 hour with the phone asleep;
- a queue edit from a second device reaches the receiver;
- a command from a second device takes effect within 2 s;
- a takeover by another Cast app leaves the session's queue intact;
- token expiry with no phone ends in the idle state, not mid-track.

`npm run verify:cast` was meant to gain the new markers; it still checks
only the original five (`REQUIRED_MARKERS` in
`scripts/verify-cast-design-checklist.mjs`), so the Phase 5 markers are read
from the log by hand. Every existing checklist row is re-run, because PR D
changes the receiver.

## Rollback

- **PR C:** a sender rollback stops handing over credentials, so new sessions
  use today's path.
- **PR D:** `receiver.html` ships in the server image, so the way back is
  the previous image (`./norsona-update <previous version>`, when that image
  can still use the database) or a release with the fix. The receiver page
  is fetched on each Cast launch, so either reaches the next session.
- **PRs A and B:** additive API; unused when C is off.

## Decisions for Andreas

Settled since the draft: the order (A first: shipped), and what Play means
("Play where?" asks, and remembers the answer while that device plays).

Decided 2026-10-14 (Andreas):
1. **No second Cast app ID.** The current app (041FEA05) is tied to this
   server and Andreas is its only user for now, so the probe and PR D are built
   there. The new receiver code still only runs when a sender asks for it (LOAD
   `customData`), and going back to the previous image is the way back
   (see [Rollback](#rollback)).
2. **Self-renewal up to 24 h.** While it is the session's active output, the
   receiver may renew its own credential. Each renewal lasts at most 12 h and
   never beyond 24 h after a controller last gave it a credential (the `cap`
   claim). With no device waking for 24 h it plays out its window and idles.
3. **No kill switch.**
