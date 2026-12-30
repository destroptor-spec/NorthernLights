# Offline downloads

**Status: all seven decisions were made on 2026-12-30. Nothing here is built.** It covers what gate 4 of the [listener plan](universal-listener.md) needs settled first. It is for the Android app; the web app keeps the playback cache it has.

## Decisions

| # | Question | Decision |
| --- | --- | --- |
| 1 | What quality is saved? | The listener chooses in Settings → Playback → Downloads: **AAC 320 kbps** (the default) or **Original files** |
| 2 | When does it download? | On Wi-Fi without a data limit. A switch in the same tab, "Allow downloads on cellular", is off by default |
| 3 | How much space may it use? | The listener sets it with a slider in the same tab. Downloads always stop while the phone still has 2 GB free |
| 4 | Does a saved playlist follow later changes? | Yes: new songs are fetched, removed ones deleted unless something else saved still needs them |
| 5 | How long can a phone stay offline? | 30 days since the server last answered, then saved music locks until it does. Nothing is deleted |
| 6 | Are the files encrypted? | Yes, by the app itself, with a key held by the phone's Keystore. A copied file can't be played |
| 7 | What does signing out do? | Deletes the saved music, after a warning that says how much |

The reasons are below.

## What the listener sees

- **Download** in the menu of an album and a playlist, next to Add to Queue. Tracks, artists and mixes can come later. "Remove download" takes its place afterwards.
- A small mark on what is saved, and a ring while it is being fetched. No text while it works; a toast only when it can't go on (no space, or the song has left the library).
- **Without a connection the app opens on Downloads**: saved albums and playlists, each playable. A half-saved playlist shows and plays the songs that are complete.
- **Settings → Playback → Downloads**, a new tab beside Streaming, Infinity Mode and LLM Playlists, shown only in the app:
  - quality;
  - "Allow downloads on cellular", which also covers Wi-Fi with a data limit;
  - the storage slider, with the space used next to it. It ends at what the phone can give while keeping 2 GB free, and starts there. Set below what is already used, it stops new downloads and deletes nothing;
  - "Remove all downloads".
  These are settings for this phone, not for the account.

## What is saved

At this library's averages a song is 27.5 MB as the original (36 MB for FLAC) and about 10 MB at 320 kbps. A 100-song playlist is 2.7 GB or 1 GB, which is why AAC is the default.

- **AAC needs something new on the server.** Today a chosen bitrate exists only as HLS, in hundreds of pieces. A download should be one `.m4a` file, made by FFmpeg with its start and end silence written in, so albums still play without gaps. An original below 320 kbps is sent as it is, never made larger.
- **Originals** use the address that direct playback has now. Files Android can't play (WMA, AIFF, Apple Lossless) are saved as FLAC when they are lossless, else as AAC.
- **With each song:** title, artists, album, track order, loudness and length, cover and waveform. Lyrics if they are already known. Never an address or a token.

## Fetching

- One song at a time, so it doesn't compete with what is playing. Playback goes first.
- The server makes at most two download files at once, below normal priority, as a limit for the whole server. A finished file stays in the cache folder for an hour, so a broken transfer can go on.
- An original goes on where it stopped, with a byte range and the file's `mediaEtag`. If the file changed meanwhile, it starts over.
- A song is written as `.part` and gets its real name only once its size and checksum are right. Only complete songs can be played, also after the phone switched off in the middle.
- Android has a job type for transfers the user starts. It is not bound by the [six hours a day](https://developer.android.com/develop/background-work/services/fgs/timeout) that background sync gets. It exists from Android 14, so older phones need a download service instead. Media3's own download manager covers part of this. Test it before writing our own.

## Keeping it right

- **The server owns the list.** What a phone has saved is a list of albums and playlists. The phone keeps it and reads those again when it reconnects.
- **A song in several places** is stored once, and deleted when nothing saved points to it.
- **A changed file** (new tags or a better rip) has another `mediaEtag` and is fetched again. The old one plays until the new one is complete.
- **A song that left the library** is deleted from the phone at the next connection.
- **The play queue stays apart.** Playing downloads offline doesn't change the server's session. On reconnecting the rule in [playback sessions](playback_sessions.md#offline) applies: if nothing else changed, the queue is sent; else the server wins and the phone offers its own queue.
- **Listens** are kept in a list on the phone and sent later. The API is ready for this: each report has its own ID, counted once however often it is sent, and `occurredAt` says when it was heard.

## Whose music it is

- Saved music belongs to one server and one account, in a folder of its own. Someone else signing in never sees it.
- **Signing out deletes it.** So does the server answering that the app's key was removed or the account deleted. No answer at all deletes nothing.
- **A phone without a connection can't hear that its access ended.** That is why decision 5 has a limit. 30 days covers a long trip. No limit is friendlier, but someone you removed could then keep playing for good. The count uses the phone's running clock as well as its date, so changing the date doesn't extend it.
- **Every saved song is encrypted** (decided 2026-12-30), so a copied file is useless without the app and its signed-in account:
  - Each song has its own random key (AES-256). Those keys are stored locked by a main key, one per server and account, made in the [Android Keystore](https://developer.android.com/privacy-and-security/keystore). On phones with secure hardware the main key can't be copied off the phone. The app checks which kind it got.
  - A song is encrypted as it arrives. The plain music is never written to storage, also not in a `.part` file. The checksum is checked on the music as it arrives, and an interrupted download keeps its place.
  - Playing decrypts in memory. Media3 has this built in (`AesCipherDataSink`, `AesCipherDataSource`) and starts at any point in the file, so seeking needs no extra reading.
  - Signing out, or a removed app key or account, deletes the main key first and then the files. Anything left behind can't be opened. After 30 days offline the app refuses to unlock until the server has answered.
  - Titles, covers and waveforms are not encrypted by us. They lie in the app's private folder.
  - **What it can't stop:** someone with full control of a rooted phone, while the account is signed in. The Keystore stops them copying the main key, not using it, and the app must hold the decrypted music to play it. The same person could get round the 30 days, or record the sound. The app is also open source, so the method is no secret; the keys are.
  - If Android loses the main key, the music is fetched again. Nothing is lost that the server doesn't have.

## Opening without a connection

The screens come from the server, so without one there is nothing to show. Two ways:

| Way | For | Against |
| --- | --- | --- |
| The web app's own offline copy (its service worker) inside the app | Always the version the server has. Nothing to ship twice. | Not yet tried in the app. Android may clear it when space runs out. |
| A copy of the screens inside the app | Always opens | Must fit every server version it may meet |

**Recommendation:** try the first, with the check below. If it isn't reliable, build only the Downloads list in Kotlin. It is one simple screen, and the Kotlin player already knows the saved music.

## Server work

| Part | Size |
| --- | --- |
| `GET /api/v1/tracks/:id/download?quality=`: the original or one AAC file, with length, checksum and byte ranges | The main piece |
| Queue and limits for making those files, stopping cleanly with the server | Small, follows existing patterns |
| Cover, waveform and loudness for a whole album or playlist in one answer | Small |
| `offlineDownloads: true`, with the limits (days offline, qualities) | Small, last |

No new tables are needed. The server doesn't keep track of what each phone has saved.

## How it is tested

The harness can do nearly all of it: save an album and a playlist that share songs, cut the network halfway, restart in airplane mode, play exactly the complete songs, reconnect twice and count each listen once. Then change a file, remove a song, sign out, remove the key, and set the clock ahead. It also copies the saved files off the phone, during a download too, and checks that no player or search finds music in them. Left for a real phone: a long download with the screen off, whether its secure hardware holds the key, what decrypting costs in battery, and how it feels.

## Order

1. The server's download file, with its tests.
2. Saving and playing one album in the app.
3. Playlists that follow changes, and listens sent later.
4. Opening without a connection.
5. The limits: space, days offline, sign-out and removed keys.

`offlineDownloads` stays `false` until all five pass.
