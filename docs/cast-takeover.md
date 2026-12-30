# Cast takeover (spec)

**Status:** built, 2026-11-02 to 11-03: #218 (server relay), #219
(receiver), #220 (the replaced device), #221 (the new caster), on #211
(the join ping). T1 passed on prod 2026-11-03 10:27 (Andreas):
- the desktop on another account took over the phone's cast within a couple
  of seconds;
- the phone went to not casting, paused, with no toast;
- the progress bar moved, and seek, pause, play, skip and queue changes all
  worked;
- no restart, no toasts.
T4 (same account) passed 2026-11-03 09:59. T3 on prod 2026-11-05 (the row
now says what a Stop does, #228). T2, T5 and T7 on prod 2026-11-05 each
found a fault, fixed by #227, #223 and #229; the refresh row after a
takeover is #222. All of it is merged to main (#218–#221 and #211 on
2026-11-03, #222–#229 on 2026-11-05). Not recorded as run: T6, T8, and
T2, T5 and T7 again after their fixes.
The refresh after a takeover on desktop Chrome: see Known limit.

**Deaf takeovers, as built:** the desktop is often deaf on a session it
didn't start (and sometimes on its own). It loads after 3 s, hears the
receiver through the relay, and counts a status for the very entry it loads
as the LOAD's acceptance. It counts "following" naming it as the handover's
answer. Once the receiver names it, it reconnects to the same session by id
(`cast-takeover-reconnect`, the stale-transport recovery: leave, then
`requestSessionById`), as Chrome does after a reload. After that the page
hears everything directly (prod 2026-11-03 10:27:21).
The 12 s wait for anything relayed (else #211's stop and Cast again) starts
at its first LOAD in that session, since the receiver relays to whoever
loaded last. T5 on prod 2026-11-05 10:36 failed on this: the desktop had
nothing playing, loaded 11 s after joining, and was stopped 30 ms before
the relayed status naming it arrived, which left Chrome holding the tab.

## The outcome (Andreas, 2026-11-02)

I cast to my speaker. Another person casts to it and takes it over.

- **For them** it is seamless and quick, like casting any other app.
  - One press in the picker, and their music plays on the speaker from where
    they were, in about a normal cast's time.
  - Their app shows an ordinary cast: the Cast icon is lit, the device is
    named, play, pause, skip, seek and volume work, and Stop casting works.
  - Chrome's own Cast dialog agrees with the app.
- **For me** my app just goes back to not casting, paused here on the track
  and position the speaker was at. There's no toast and no message (logged
  only), and nothing about who took over: that's a different user.
  - The same holds if my phone was locked or closed during the takeover.
  - My other devices show nothing playing on the speaker any more.
- **Sync on, my own devices:** unchanged. Another device of mine picking the
  same speaker becomes its remote (`cast-join-left`, #211's name check
  included). I never take over from myself.
- **Sync off:** every device counts as a different user (Andreas,
  2026-11-02). The last device to cast wins, and the device it replaces
  steps back as above.

## Why it isn't simple

- **Same app joins.** A Cast device already running Norsona's receiver hands a
  joining sender that running instance. Spotify is replaced in one press only
  because it's a different app.
- **The join is often deaf.** Desktop Chrome joining a session another device
  started gets a one-way connection (2026-10-13, 10-27, 10-30, 11-02). Its
  loads and commands reach the receiver, nothing comes back, and its next
  load restarts the track because it never heard the first one play.
- **Leaving doesn't help.** Chrome is deaf to the end too. After stopping or
  leaving, its own Cast dialog keeps "casting to the NAD" for about 1.5
  minutes and refuses the picker (11-02 21:42 and 21:47). So the new caster
  must stay connected.

## Design: last caster wins, the receiver says whose cast it is, and the server relays what the receiver says

### 1. The receiver knows whose cast plays

- **Every load carries its sender.** Every Norsona load carries the sending
  device's id (`castingClientId`, the app's `getNorsonaClientId`) in its
  customData, next to the token it already carries.
- **The receiver remembers it** and puts `castingClientId` in every
  `aurora.status`.
  - While following a session (Phase 5), the casting device is the one that
    handed it over.
- **A load from another device takes over.**
  - **While following another device's session:** the receiver stops
    following it, after a final report on the old grant (`stopped`, reason
    `taken-over`), so that session's devices see it end.
  - **Loads the receiver builds itself** (`auroraFollow`) and loads from the
    same device change nothing.

### 2. The relay: the receiver's status, also through the server

- **What's sent:** alongside each `aurora.status` broadcast, the receiver
  posts the same status to the server (`POST /api/cast/status`), signed with
  the media token of what it plays, like `/api/cast/log` today. It carries
  its Cast session id (`getApplicationData().sessionId`). It's limited to
  one post a second, and while playing every 5 s, the status channel's own
  rhythm.
- **Who gets it:** the server passes it on as a live-only `cast.status` event
  `{ castSessionId, status }` on `/api/v1/events`, to that token's user only.
  `/events` works with sync off; only `/playback-sessions` is switched off.
- **Telling the replaced user:** when a takeover changes the token, the
  receiver posts one last status with the previous token, naming the new
  `castingClientId`. So the replaced user's devices hear that they were
  replaced even if they're deaf.
- **What it adds:** additive to API v1 (a new event type on `/events`), no
  schema change. Only the caster's own user ever sees its status.

### 3. The new caster (B)

- **Sync on and my own device casts there:** `cast-join-left`, as today.
- **Otherwise B loads its own queue from where it was.** That's after the
  usual 1.5 s join wait, the same as a fresh cast. A join no longer adopts
  media that another device put there; that's checklist rows 13–14 changing.
  Only media this device loaded itself (a reload rejoining its own cast) is
  taken on as today.
- **Why this is fair:** another account's B never hears the relay before
  loading, because the relay goes to whoever's token plays. So "load mine"
  is exactly last caster wins.
- **Same account, sync off:** the relay goes to every device of the
  user whose token plays, so B can hear A's relayed status before loading.
  That status tells B whose cast it is, but not that B's own Cast connection
  hears. Only an answer on the connection itself proves that. With none
  within the same 3 s, the join counts as deaf, as below (prod 2026-11-05
  22:13, T7). Before this, B took it as a plain takeover and never
  reconnected, so its progress bar and volume stayed dead.
- **If B's join is deaf** (#211's ping goes unanswered), B listens for the
  relay. `cast.status` for its own Cast session id is treated exactly like an
  `aurora.status` heard on the Cast connection. That status covers the
  current entry, state, position, queue window, volume and `following`, so
  playback confirmation, the watchdogs and the Phase 5 handover see the
  receiver as alive.
  - **Commands still go over the Cast connection**, which works one way:
    play, pause, seek, queue inserts (`aurora.queue.insert`) and volume.
  - **With sync on, the Phase 5 handover follows as today**, after B's first
    load: the receiver no longer follows A, so it accepts. The relay carries
    its `following: true` to B.
  - **#211's stop and Cast again goes.** Silence on a deaf connection is
    expected now, not a failure. It stays only when no relay arrives at all
    within 12 s of the load (an old receiver page; `TAKEOVER_RELAY_WAIT_MS`).
- **Listening with sync off:** B opens the event stream for `cast.status`
  even with sync off. Today the app opens it only with sync on.

### 4. The replaced device (A)

- **When it happens:** a status (heard directly or relayed) names a
  `castingClientId` other than this device while it's in that Cast session.
  - **Exception:** not while the user has just asked to cast (20 s after the
    tap) and the receiver hasn't named this device yet. Those statuses name
    the device it's about to replace.
  - **Why there's no same-user exception:** with sync on, your own other
    devices never load over you (`cast-join-left`), so the receiver never
    names them.
  - **Built:** #220 (PR 3).
- **What A does:**
  - leaves the Cast session (`endCurrentSession(false)`, never a stop, since
    B's music plays there);
  - goes back to local, paused on the track and position from the last
    status of its own media (today's paused handoff, checklist row 12);
  - clears every casting sign;
  - logs `cast-taken-over`, with no toast.
- **Waking later:** the first status it hears names B, so it steps back the
  same way before hydrating anything. It never takes on B's music.
  - With sync on, A's session output has also ended with `taken-over`.
  - **Woken with a dead connection** (prod 2026-11-05 21:00, T2): the
    leave can't be sent, so no `SESSION_ENDED` comes, and the reconnect
    already under way gets back into B's cast and takes on B's music.
    Then A ends the cast itself (`cast-end-unconfirmed reason=taken-over`,
    and never a stop). A reconnect into that session is dropped
    (`stale-transport-recovery-dropped … cause=taken-over`), and its
    `SESSION_RESUMED` is ignored.
  - **Chrome rejoining by itself** (Android auto-join, a few seconds after
    the takeover, as the page comes back to the front): A leaves that
    session again, quietly. The end that follows only cleans up (prod
    2026-11-05 21:53:49, T7: the phone showed "casting to Stue TV").

## Known limit: desktop Chrome after a takeover (can't be solved)

Found on prod 2026-11-03 (T1 the other way round). The desktop (account A)
casts to the NAD, and the phone (account B) takes over. The desktop steps
back as built, but Chrome keeps the tab attached to that Cast session for as
long as it lives:

- Chrome's Cast dialog still lists the NAD as casting from this tab, with
  only "Stop casting";
- the app's picker is refused at once (`cast-picker-answered
  outcome=error-cancel`, about 20 ms), so the desktop can't cast anywhere,
  not even to another device.

There's no way out from the page:

- `endCurrentSession(false)` (leave) is what leaves the hold behind;
- only ending the session frees it, and that also stops B's music;
- reloading the receiver keeps the same session, so it changes nothing.

A page reload does free it (Andreas, 2026-11-03: F5 resets Chrome's Cast
dialog). Spotify avoids this by not casting from Chrome at all.

**What the app does:** after a takeover, the Connect card shows "Cast to a
device · To cast again, refresh your session" (refresh icon) in place of the
usual row. A tap reloads the page (`cast-refresh-to-cast`).

The row appears:
- at once, on a desktop that cast from this page (a Cast tap in this page's
  life) and was then taken over (`cast-taken-over … refresh-needed=1`);
- or when the picker is refused in under 1 s on a page that has cast
  (phones included, should they ever hold on too). That also covers a
  session that ended under the page some other way (prod 2026-11-05
  10:37:57: refused in 10 ms after #211's stop, no takeover).

It goes with the reload, or when a cast connects after all. A page that
only woke or reloaded into the taken-over session doesn't get the row.

## Speed

Picker to SESSION_STARTED is about 1.5 s, the join wait 1.5 s, and the load
2–3 s. That's music in about 5–6 s, a fresh cast's time today. No step waits
for the deaf check.

## PRs, in order

1. **Server:** `POST /api/cast/status` (media-token auth, rate limited) and
   the `cast.status` event, with tests and `docs/API.md` (`api:generate`).
   Changes nothing by itself.
2. **Receiver:** `castingClientId` (from loads and handovers) in
   `aurora.status`; the takeover by another device's load; the relay posts,
   including the last one to the previous token. ES5, tests in
   `receiverFollow.test.ts` and a receiver harness. Changes nothing by
   itself: no sender sends `castingClientId` yet.
3. **Replaced device (A):** step back on another `castingClientId`, live and
   on wake, with no toast. Testable with PR 2 from a phone, whose joins hear.
4. **New caster (B):** `castingClientId` on loads, last caster wins on join
   (no adopting another device's media), the relay listener (also with sync
   off), and the relay counting as evidence of life. #211's stop and Cast
   again stays last.

## Grandma checks

| # | Steps | B (new caster) | A (replaced) |
|---|---|---|---|
| T1 | A's phone (account A) casts to the NAD. On the desktop (account B), pick the NAD | B's music plays from where B was, within about 6 s. The desktop shows casting to the NAD; pause, skip, seek and volume work; Chrome's dialog says casting | The phone shows not casting, paused on its track, with no toast |
| T2 | T1 with A's phone locked; unlock it a minute later | As T1 | On unlock the phone shows not casting and paused, not B's music |
| T3 | After T1, B taps Stop casting (app, or Chrome's dialog) | The NAD stops; the desktop shows not casting and keeps playing here from the same track, as any Stop does (#102; Andreas, 2026-11-05) | — |
| T4 | Sync on, same account: the phone casts and the desktop picks the NAD | As today: the desktop becomes the remote, the phone plays on | — |
| T5 | The idle receiver app: the phone's last song ends (repeat off; don't tap Stop, which closes the app), and within 5 minutes the desktop picks the NAD. On a speaker, Chrome's Cast dialog still lists Norsona under it | B's music plays within about 6 s, with no Cast again | Shows not casting |
| T6 | T1 on the A9 and on Stue TV | As T1 (the A9 may take a few seconds longer) | As T1 |
| T7 | Sync off: T1 between two devices of the same account | As T1 | As T1 |
| T8 | Sync off: T2 between two devices of the same account | As T2 | As T2 |

## Decided (Andreas, 2026-11-02)

- **Where B starts:** at the position B was at locally when it started
  casting, as a cast does today.
- **Who took over:** not shown anywhere. It's a different user.
- **Sync off:** every device counts as a different user.

## Risks

- **The relay depends on the server.** When the server is down or
  restarting, a deaf caster hears nothing. Playback goes on, but its progress
  and buttons only catch up when the server is back.
- **Adopting goes.** Rows 13–14, where one device takes on another's cast
  with sync off, change on purpose. Anyone used to joining a cast from a
  second device with sync off will now replace it instead.
