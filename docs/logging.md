# Logging

Norsona's server keeps printing to the console as before (`docker compose logs
norsona` shows it), and also records it in its own rotating files under
`LOG_DIR`: `/data/logs` in the image (the `norsona-data` volume), `logs/` in a
checkout. The code: `server/services/logger.ts` (levels and areas),
`server/services/logFiles.ts` (files, rotation, expiry) and
`server/logging.install.ts`, which `server/index.ts` imports right after
loading `.env`. Write files through `logFile(name)`, never
`fs.appendFileSync`; for an area's lines use `logChannel` /
`logChannelDetail`.

## Files

| File | What |
| --- | --- |
| `production.log` | Everything the server records, timestamped, with its level |
| `scanner.log`, `analyzer.log`, `loudness.log` | Each area's errors and warnings, always; its detail lines when that area's switch is on |
| `hls-server.log` | HLS pipeline and session diagnostics |
| `hls-sessions/<track>--<quality>--<codec>.log` | Per-track variant details, including missing-segment and missing-session errors |
| `cast-receiver.log` | Sender and receiver events; verbose receiver events are controlled from Playback |
| `auth.log` | Sign-ins |
| `subsonic-api.log` | OpenSubsonic requests |
| `lastfm-oauth.log` | Last.fm OAuth connection steps |

A line belongs to an area by its prefix (`[Scanner]`, `[Analysis]`,
`[Loudness]` and similar), or because the caller says so (worker output,
`logChannel`).

## Server controls

Settings → System → Logging contains administrator settings for the whole
server (`ServerLoggingSettings.tsx`). Changes save immediately, apply to
running jobs, and survive a restart. Environment variables supply defaults
until an administrator saves an override (with the Compose bundle, `LOG_LEVEL`
goes in `.env` and the others in `norsona.env`).

| Control | Scope |
| --- | --- |
| Log level: Warnings and errors / Info / Debug | What the console and `production.log` get besides errors and warnings, which are recorded at every level. System setting `logLevel`; default `LOG_LEVEL`, else `info` |
| HLS diagnostics: Normal | HLS failures, session creation/cleanup, transcoder exit status, format probes |
| HLS diagnostics: Detailed | Normal plus playlist snapshots, prewarm details and individual segment requests in HLS files; additional HLS console output |
| FFmpeg output | Verbose transcoder console output and HLS stderr records, independently of HLS level |
| Library scanner / Audio analyzer / Loudness computation | Each area's detail, written to the console, `production.log` and the area's own file, whatever the level |

The `hlsLoggingEnabled` boolean remains the API/storage contract: `false`
means Normal, `true` means Detailed. `LOG_HLS` is its environment default;
`LOG_FFMPEG`, `LOG_SCANNER`, `LOG_ANALYZER` and `LOG_LOUDNESS` supply the
defaults of the other switches. Known FFmpeg error and warning text and
process failures remain recorded when verbosity is off.

## Rotation and retention

| Setting | Default | Does |
| --- | --- | --- |
| `LOG_MAX_FILE_MB` | 50 | A file rotates when it would pass this size (`name.log` → `name.log.1` → …) |
| `LOG_KEEP_FILES` | 5 | Files kept per log, the current one included |
| `LOG_RETENTION_DAYS` | 30 | Files not written for this long are deleted |
| `LOG_DIR` | `<data>/logs` | Where the files live |

Expiry runs at start and hourly, and touches only Norsona's own files (the
names above, their rotated copies and `hls-sessions/`); anything else kept in
the folder stays. Per-track HLS session logs have their own bounds: each file
rotates at 5 MiB with one `.1` backup, and while they are being written,
maintenance runs at most once a minute: logs older than `LOG_RETENTION_DAYS`
are removed, then the oldest until the folder is at most 100 MiB. The budget
can temporarily be exceeded between passes. Logging I/O failures never
interrupt playback: a write that fails is dropped.

New diagnostic writes redact query tokens, Bearer credentials, JSON token
fields and JWT-shaped values. Diagnostic lines (HLS, Cast, sign-ins,
Subsonic) are truncated after redaction.
Existing historical files are **not** rewritten or scrubbed.

## Playback diagnostics

Settings → Playback contains two independent browser-local preferences
(`PlaybackLoggingSettings.tsx`):

- **Browser playback diagnostics** controls local playback/prewarm console output
  and the playback telemetry readout.
- **Cast diagnostics** controls verbose receiver diagnostics. Receiver failures
  and basic lifecycle markers remain enabled. New receivers accept changes during
  playback without reloading media; running older receivers apply the setting
  on the next media load.

The former combined preference migrates to both switches on first rehydration.
Once a Cast preference is saved explicitly, browser diagnostics no longer change
it. Neither preference changes the server-wide HLS setting.

### Music video diagnostics

With **Browser playback diagnostics** enabled in Settings → Playback, the
**Music video diagnostics** readout shows the last mobile Now Playing attempt.
Play the affected song and open Now Playing, then return to Settings and choose
**Copy video report**. If clipboard access is denied, the report remains
selectable in the text field.

The report distinguishes disabled settings/Cast gating, match lookup failures
(including HTTP status), no match, YouTube API loading, iframe readiness timeout,
player state, autoplay blocking, and numeric YouTube errors. It includes the
actually loaded frontend asset name, browser user agent, origin, installed/browser
display mode, worker control state, track/video IDs, and visibility transitions.
Only the latest attempt's 20 events are retained in memory, including after Now
Playing closes. Nothing is persisted or uploaded; closing/reloading the page
clears the record. Auth headers, query strings, and raw exception text are not
recorded. A diagnostic timeout does not prevent a late player from becoming ready.

This identifies the failing stage; successful browser emulation does not establish
successful playback in an installed Android app.

### Receiver protocol

The receiver advertises `diagnostics` on `urn:x-cast:aurora.status`. The sender
sends `aurora.diagnostics` with a boolean `enabled` and a `requestId`. An
`aurora.diagnostics.ack` with matching request ID and value confirms application.
Delivery is bounded to three attempts spaced at least five seconds apart, driven
by receiver status updates. Transport failure never starts or reloads playback.
An explicit new choice or a new session resets the retry budget. A live receiver
choice survives auto-advance through queue items containing older preferences.

No deployment domain is embedded in this protocol. For receivers already running
an older build, the sender discovers an advertised namespace ending in
`.norsona.status`. Deploy sender and receiver together; older sender pages must be
refreshed to use the new domain-neutral receiver channel.

## What this does not establish

These controls govern existing diagnostics; there is no HTTP request tracing
system. “Serving segment” records the start of streaming, not
successful delivery. Response completion, transfer aborts, authentication failures
before routing, and shared receiver/request correlation IDs remain follow-up work
for diagnosing issue #72. Collect the reverse proxy's logs as well as both
HLS log locations when investigating a playback interruption.
