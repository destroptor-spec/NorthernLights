# Norsona server platform and distribution

Status: specification, accepted for v1 on 2026-11-19 (decisions in section 9). **M0 to M3 are done and shipped** in the released images 1.0.0-rc.8 and 1.0.0-rc.9 (GHCR, public), and production runs the image. M4 and M5 remain. The M0 baseline and the M1–M3 work log, with acceptance tests and results: [server-platform-m0.md](archive/server-platform-m0.md). How to run it: [production_guide.md](production_guide.md); tested runtimes: [server-platform-matrix.md](server-platform-matrix.md).

Direction confirmed: Linux containers first. API v1 is already mostly built for native clients; this work completes and validates that foundation rather than introducing another API. Native application delivery is a separate project.

## 1. Outcome and scope

An administrator can install Norsona from published artifacts, connect their music, and update or move the server without rebuilding source, reconfiguring clients, or repeating audio analysis. Web, iOS, Android, and future clients use the same listening services and rules. Maintaining a new client should primarily mean maintaining presentation, local playback, and platform integration.

The first supported deployment is one Linux host running a Norsona application container and a separate PostgreSQL container. The application includes the web client and manages its existing child-process workers. An external PostgreSQL database is an advanced alternative. Start with one application instance; horizontal scaling, a separate worker fleet, Kubernetes, and additional brokers are outside the first release.

`MUST` requirements block the relevant milestone. `SHOULD` requirements may be deferred only with a recorded reason and consequence. Targets below are proposed release gates, not measured current performance.

This document complements [API.md](API.md), [playback_sessions.md](playback_sessions.md), [database_export_import.md](database_export_import.md), and [production_guide.md](production_guide.md). Existing API and playback contracts remain authoritative until an explicitly documented migration changes them. [PRODUCT.md](../PRODUCT.md) sets the direction for first-party listeners. The [listener architecture proposal](universal-listener.md) covers native app delivery separately from server readiness.

## 2. Starting point and gaps (November 2026)

The starting point when this specification was written, inspected on 2026-11-06; kept as the record of what the work set out to change. The runtime packaging, paths, database ownership and update rows were closed by M1–M3 (the image, the Compose bundle with `norsona-update`, a migration ledger); `install.sh`, the PM2 guide and `scripts/deploy-prod.sh` have since been removed. The other rows are M4 work.

| Area | Existing foundation | Work required |
| --- | --- | --- |
| Listener API | `server/routes/apiV1.routes.ts`, shared schemas and generated OpenAPI; discovery, pairing/app keys, browsing, recommendations, preferences, playback and events | Audit remaining web-only listening dependencies; publish and test compatibility policy. API.md still labels v1 in development. |
| Playback ownership | `playbackSession.service.ts`, `SessionMirror`, `SessionFollower`, output grants and remote commands | Preserve existing ownership semantics and prove restart/reconnect behavior across clients. |
| Autonomous playback | `sessionInfinity.service.ts` already tops up server sessions; `public/receiver-follow.js` supports receiver session following | Validate the integrated path with the controller asleep, expired credentials, and server restart. Do not infer completion from older phase-status prose. |
| Metadata and analysis | Server scanning, enrichment, recommendations, HLS and subprocess workers already exist | Inventory client-triggered orchestration; make required work restartable, bounded and independent of an open settings page. |
| Web-only endpoints | For example `externalImagery.ts` still calls `/api/providers/external/*`; administration intentionally uses `/api` | Classify each call as shared listener behavior, administration, media transport, or client-only behavior before migrating it. |
| Runtime packaging | `install.sh`, PM2 production guide and checkout-based deployment | Publish a tested application artifact; remove runtime dependency on a source checkout and host package installation. |
| Paths | Python resolves through checkout `.venv`; models live under `server/models` | Separate immutable runtime from configuration, persistent data and disposable caches. |
| Database ownership | `containerControl.service.ts` detects and operates a host container runtime | Add externally managed deployment behavior; Compose owns database lifecycle. |
| Updates and recovery | `scripts/deploy-prod.sh` has build staging, schema-diff backup guard and HTTP health rollback; database export/import exists | Use an explicit migration ledger and schema compatibility checks; application rollback alone cannot reverse database changes. |

## 3. Responsibility boundaries

```mermaid
flowchart LR
  W[Web / PWA] --> API[Listener API v1 and events]
  N[iOS / Android / future clients] --> API
  A[Web administration] --> ADMIN[Authenticated admin API]
  API --> S[Norsona shared services]
  ADMIN --> S
  S --> DB[(PostgreSQL)]
  S --> J[Bounded background workers]
  S --> M[Media delivery]
  J --> LIB[Read-only music mounts]
  M --> LIB
  M --> O[Local player or remote receiver]
  O --> API
```

| Responsibility | Server owns | Client/output owns |
| --- | --- | --- |
| Library | Catalog, metadata, artwork resolution, search, filtering and pagination | Rendering, navigation and bounded caches |
| Discovery | Recommendations, eligibility, exclusions, enrichment, shared generation policy | User intent and presentation |
| Online sessions | Canonical queue, revisions, permissions, output grants, repeat/shuffle policy, Infinity scheduling | Optimistic interaction, actual audio execution, output reports and reconciliation |
| Media | File access, authorization, transcoding, supported renditions and playback descriptors | Decode/render, buffering, audio focus, interruptions, device volume and supported local effects |
| Preferences | User-level listening preferences and server policy | Device-specific output, accessibility and presentation choices |
| Offline | Stable resource identity and a future documented synchronization contract | Downloaded bytes, offline playback and pending user actions |
| Administration | Scan scheduling, jobs, credentials, configuration and diagnostics | Admin web interface; native listeners need not duplicate it |

Centralization MUST NOT introduce a server round trip for every progress tick or local volume adjustment. A client may keep an optimistic copy of state; authorization and shared decisions remain on the server. A sleeping phone cannot render local audio merely because queue state is on the server; OS background playback support remains client work.

## 4. Shared service and client requirements

| ID | Requirement | Acceptance evidence |
| --- | --- | --- |
| API-01 | All first-party listening features MUST be available through API v1 or media URLs explicitly returned/documented by that contract. Provider secrets and filesystem access remain server-side. | Inventory of web network calls with classification, owner and migration disposition; no undocumented listener dependency in a non-web contract harness. |
| API-02 | Existing business services MUST be shared by web, native and compatibility adapters. Legacy routes may adapt requests but MUST NOT maintain independent recommendation or permission rules. | Representative identical requests produce equivalent domain results through supported adapters. |
| API-03 | OpenAPI, schemas, discovery flags, error codes and examples MUST agree. Clients MUST use capabilities for optional features. | Generation/check CI; a small independent HTTP harness pairs, browses, searches, edits a playlist and starts/reports playback without importing web stores or utilities. |
| API-04 | The first stable v1 release MUST define additive evolution, deprecation notice, and a tested client/server support window. Proposed minimum: current and previous released first-party client versions, with at least six months for breaking migrations. | Old client fixtures pass against the new server; unsupported clients receive an actionable compatibility response. Until declared stable, existing draft policy applies. |
| API-05 | Pairing, credential revocation, media-token renewal and scoped event access MUST work for independent clients. Listener credentials MUST NOT administer the server. | Positive/negative auth tests, revoked-device tests, and no primary credentials or provider keys in media URLs/logs. |
| API-06 | Events MUST define reconnect behavior, ordering/revisions and snapshot recovery. Durable replay is optional; silent gaps are not. | Disconnect during concurrent edits; reconnect converges from replay or a fresh authoritative snapshot without stale overwrites. |
| API-07 | Shared mutations MUST define concurrency and retry behavior using revisions and, where needed, idempotency keys. | Duplicate command/report and simultaneous queue-edit tests do not double-apply effects or double-count plays. |
| API-08 | Administration MAY remain web-only, authenticated and separately documented. Deployment diagnostics MUST be available without a native app. | Listener harness needs no admin credentials; administrator can inspect jobs and deployment status in the web interface. |

### Playback and job lifecycle

- **STATE-01:** Preserve session/output ownership, queue entry identity, sharing permissions and the existing playback-sync off/on/user policy. Centralization MUST NOT silently enable cross-device mirroring when disabled. Audit and document how isolated local sessions use shared services.
- **STATE-02:** Server Infinity and receiver following MUST continue for supported outputs without a controlling browser, including token renewal. Reuse existing implementations; investigate gaps before adding replacements. Validate finite queues and Infinity beyond the initially delivered queue window on named hardware.
- **STATE-03:** On restart, persisted sessions MUST be reconciled with live output reports and expiring grants. Do not resume audible playback blindly or mark an unreachable output as playing forever. Reconnecting controllers must never steal an active grant with stale state.
- **STATE-04:** Offline and temporarily disconnected clients MUST have explicit behavior: cached state is labelled stale where material; reconnect fetches authoritative state before shared mutations. Offline queue changes must not overwrite a remote session automatically. Full native offline downloads are deferred; preserve current PWA behavior and define its limits.
- **JOB-01:** Scanning, analysis, enrichment, model downloads and library maintenance MUST have server-owned lifecycle and observable status. Closing the initiating client must not cancel durable work.
- **JOB-02:** Durable work MUST record state, progress/checkpoints, attempts and last error. Define queued/running/succeeded/failed/cancelled states, restart recovery and retry limits per job. Use existing PostgreSQL and worker infrastructure first; a new broker requires measured need.
- **JOB-03:** Retried jobs MUST be idempotent at their persistence boundary. Cancellation and shutdown must reap child process trees; interrupted work must be recoverable without corrupting library data.
- **JOB-04:** CPU, memory, worker concurrency, transcoding concurrency and cache growth MUST be bounded. Interactive playback takes priority over bulk analysis. The server must report degraded optional features honestly; no fabricated analysis success.

## 5. Container and storage requirements

| ID | Requirement |
| --- | --- |
| PKG-01 | Publish a versioned OCI application image with the built web client, executable server, FFmpeg, required Node/Python runtime and compatible native dependencies. Installation MUST require no Git, npm, compiler or Python environment on the host. Build in CI; choose compilation or a packaged runner based on worker/runtime tests. |
| PKG-02 | Ship a versioned Compose bundle with Norsona and PostgreSQL, pinned compatible images, persistent mounts, health checks, restart policy and a configuration example. Database extensions required by Norsona MUST be checked before migration. Database ports MUST NOT be published by default. |
| PKG-03 | Docker Compose and rootless Podman are target deployment paths; each advertised runtime/provider version MUST pass the release matrix. OCI image portability alone is not evidence that the Compose lifecycle works on Podman. |
| PKG-04 | In externally managed mode, Norsona MUST connect/retry/report database health without attempting to create, restart or upgrade the DB container. The app MUST NOT require a container socket, privileged mode, or host container CLI. Backups must also work in this mode. |
| PKG-05 | Application code MUST be immutable, with explicit writable mounts. Run the application as a non-root identity with documented UID/GID, rootless mapping and SELinux volume handling. Music mounts default to read-only; optional tag writing requires explicit writable configuration. |
| PKG-06 | Runtime, database and model versions MUST be recorded in release metadata. Models must have version/checksum verification, atomic downloads, persistent caching and visible failure state. Restart MUST NOT redownload valid models. Distribution/licence review gates bundled models and codecs. |
| PKG-07 | Initial required architecture is Linux amd64. Arm64 is a desired follow-up, advertised only after native analysis dependencies and model execution pass on that architecture. GPU support is optional and separate from CPU installation success. |
| PKG-08 | Provide app version/build, schema version, readiness, liveness and optional-feature status. Database unavailable means not ready; optional metadata provider failure must not take core listening offline. Health checks MUST NOT leak secrets. |

Container path contract, as shipped (`Dockerfile`: `VOLUME ["/data", "/cache", "/models"]`; `deploy/compose.yaml`):

| Path | Contents | Persistence / backup |
| --- | --- | --- |
| `/app` | Built application, `node_modules`, data files; the Python venv in `/opt/venv` | Immutable image; no user state; the root filesystem can be read-only |
| Configuration | No volume: environment values from `.env` (fills `compose.yaml`) and `norsona.env` (`env_file`, any other setting), both beside `compose.yaml` on the host; user-editable settings live in the database | The two files are backed up by the administrator |
| `/run/norsona/db_password` | The database password, `secrets/db_password` on the host, bind-mounted read-only into both containers (`DB_PASSWORD_FILE`) | Backed up with the two files |
| `/data` (`norsona-data`) | Art cache (`art-cache/`), logs (`logs/`), database exports (`backups/`) | Persistent; back it up. The art cache is rebuildable but slow to rebuild |
| `/models` (`norsona-models`) | Verified versioned analysis models | Persistent; downloaded again via the pinned manifest, or an offline copy |
| `/cache` (`norsona-cache`) | HLS sessions, temporary work (`TMPDIR=/cache/tmp`) | Disposable; stale sessions removed at start |
| Music | Host folders bind-mounted read-only at the same absolute path as on the host (PATH-02) | The administrator backs up music separately |
| PostgreSQL volume (`norsona-db`) | Catalog, features, users, playlists, sessions | Database's own volume; logical backup (database export) and restore tested |

**PATH-01:** Configuration MUST use explicit paths and validated precedence (deployment environment/secret files for deployment settings; persisted settings for user-editable application settings). Current working directory must not determine persistent state. Reject invalid or unwritable paths with useful diagnostics.

**PATH-02:** Migration from checkout installs MUST preserve library-visible paths initially. Existing export documentation identifies path-derived track IDs; mapping a host library to a different container path may invalidate identity. Bind existing paths at the same absolute container locations, or implement a separately tested ID-preserving relocation migration before changing them. Host-to-host moves must preserve playlists, features, annotations and client references without rescan. Do not assume resource IDs are already path-independent.

**NET-01:** Ship one documented LAN setup and one HTTPS reverse-proxy setup. Public base URL, allowed origins and trusted proxies must be explicit. Test streaming ranges, long-lived events, pairing and receiver reachability through the proxy. Internet exposure requires deliberate configuration; no mandatory cloud account or telemetry.

## 6. Installation, updates and recovery

### First installation

1. Download a release bundle; select data and music locations and the public URL if using remote access.
2. Generate local credentials/secrets and start the published containers with a documented command.
3. Preflight checks validate mounts, permissions, database/extensions and required runtime. Explain missing optional analysis capability without blocking basic browsing/playback.
4. Complete protected first-admin setup in the browser, add a library, and scan. Setup must not allow an unauthenticated remote caller to claim an exposed fresh server; use a local bootstrap secret or equivalent explicit mechanism.
5. Show readiness, scan progress and any action needed. Restarting the host preserves configuration and resumes eligible work.

Target: on a supported host with runtime installed and images downloaded, a new administrator reaches setup within five minutes with no source edits. Library scan time and network downloads are measured separately.

### Controlled update

- **UPD-01:** Updates MUST consume immutable versioned release artifacts. Never mutate the running container with `git pull` or dependency installation. Stable and preview channels are distinct; automatic unattended updates are deferred initially.
- **UPD-02:** A documented host-side update command MUST perform preflight, prepare/download artifacts, acquire the maintenance/migration lock, drain writers, create and verify a recovery point, apply compatible migrations, start the target and check readiness. It must exit with a meaningful status and retain an operation record. The web admin can display update status/instructions without host privileges.
- **UPD-03:** Migrations MUST use an ordered durable ledger, schema-version bounds, a single migrator lock and explicit failure semantics. Startup DDL diff detection is insufficient. Expensive backfills should run as resumable jobs where possible. A second instance must not migrate concurrently.
- **UPD-04:** Stop admission of jobs and shared writes before a consistent pre-upgrade recovery point; drain/terminate workers within a documented timeout. Handle HTTP/SSE, media sessions, database pools and subprocesses. Allow bounded downtime and explain that an update may interrupt active streams; zero downtime is not a first-release promise.
- **UPD-05:** Distinguish application rollback from database restore. Automatically restore the previous image only when the resulting schema is declared backward-compatible. Otherwise enter maintenance mode with a tested restore procedure. Never automatically erase post-upgrade user writes to make an old image start.
- **UPD-06:** App updates MUST NOT silently upgrade the PostgreSQL major version. A DB-major upgrade is a separate backed-up, rehearsed operation with matching extensions and a recovery plan.
- **UPD-07:** A client surviving a server update MUST reconnect and renegotiate capabilities. Cached web/PWA assets and native clients must not require simultaneous upgrades for compatible server releases.

### Backup and host replacement

- **REC-01:** Produce a backup manifest containing application/schema/database versions, timestamp, checksums, configuration/secret inventory, library mount mapping and model manifest. Include users, playlists, analysis features and durable state. Explicitly identify excluded music and regenerable caches.
- **REC-02:** Reuse existing DB export/import where suitable, but validate restore as a whole deployment. Backups containing credentials require restricted access and documented encrypted storage/transport. A backup file existing is not restore evidence.
- **REC-03:** Provide scheduled backup and retention instructions with a visible last-success/last-failure status. Proposed default recovery point target: 24 hours for an enabled daily schedule. Backup failure must block a guarded update; retaining the last successful backup is mandatory.
- **REC-04:** Test restoring to an empty second host/volume with the recorded versions and identical library-visible paths. Verify accounts, annotations, playlists, feature counts, credentials policy and playback. No full analysis rerun should be needed. Record restore duration and required free space rather than promising a hardware-independent recovery time.

## 7. Validation and release gates

| Gate | Required evidence |
| --- | --- |
| Fresh installation | Clean supported Linux host, published images only; setup, scan, browse and playback; no host build tools or runtime socket. |
| Runtime matrix | Docker Compose and a named rootless Podman/provider version; reboot persistence, permissions, SELinux where applicable, shutdown and update. Unsupported combinations clearly labelled. |
| Resource baseline | Record idle, scan and playback RSS/CPU/disk on a named machine; bound concurrency under container limits. With a proposed 4-vCPU/8-GiB reference host and 100k-track library, warm browse/search p95 target <500 ms over LAN while scanning; validate before publishing hardware minimums. |
| Restart recovery | Kill during analysis, model download and queue mutation; restart with no corrupt data, duplicate effects or abandoned child processes. |
| Upgrade failure | Inject image-pull failure, disk full, backup failure, migration failure and failed readiness. Each leaves the previous supported state or explicit recoverable maintenance state. |
| Restore | Restore a real representative backup to empty volumes; preserve IDs and analysis; verify permissions, playlists and media delivery. |
| Independent client | Pair and run listener contract scenarios without web code; current/previous client fixtures pass supported compatibility policy. |
| Playback autonomy | Named browser/receiver devices; controller asleep/closed, queue exhaustion, Infinity refill, expired media/event credentials, server restart and reconnect. Static tests are insufficient. |
| Existing behavior | Web local playback, sync disabled, shared sessions, Cast AAC/HLS behavior and PWA update/offline regressions checked. Keep the existing Cast compatibility path. |
| Security and artifacts | Non-root operation, private DB port, scoped/revoked credentials, redacted logs, image vulnerability review, dependency/model inventory and release checksums/provenance. |

Performance budgets must distinguish application, analysis workers, PostgreSQL and filesystem cache. The historical scanner RSS goal is not a whole-deployment memory limit. Collect limits from supported hardware before choosing defaults.

## 8. Delivery sequence

| Milestone | Deliverables | Exit criterion |
| --- | --- | --- |
| M0 — Baseline and contracts | Web/API responsibility inventory, current session/job lifecycle map, configuration/path inventory, declared support matrix and compatibility proposal | Every gap has an owner and acceptance test; existing work is identified rather than replaced. |
| M1 — Runtime separation | Explicit paths, external DB ownership, packaged runtime, model manifest, readiness and graceful shutdown | Runs with immutable app filesystem, no host runtime socket and persistent state outside image. |
| M2 — First container release | Versioned OCI image, Compose bundle, protected setup, documented mounts and permissions | Fresh-install and reboot gates pass on advertised Linux runtimes. |
| M3 — Safe operations | Migration ledger, guarded update command, complete backup manifest, scheduled backup instructions and restore procedure | Successful upgrade, injected failures and fresh-volume restore all pass. This is required before calling deployment maintenance-ready. |
| M4 — Client independence | Close measured listener gaps, durable job recovery, session/output autonomy audit and compatibility CI | Independent client and real-output gates pass; v1 stability declaration matches evidence. |
| M5 — Distribution expansion | Arm64 if dependencies permit; native OS packages or appliance guides only after demand and support cost review | Same lifecycle contracts and automated gates reused; no parallel business logic. |

M0 precedes implementation. M1–M3 can proceed alongside the M4 gap audit; container delivery does not need to wait for a rewrite of the largely existing API. Every milestone records its evidence in its milestone notes and tracking issue. Implementation PRs should be scoped separately to preserve reviewability.

Gaps already known for M4, recorded during M1–M3 (details in the [archived work log](archive/server-platform-m0.md), "Not in M1–M3"):

- A durable job table (state, attempts, last error, cancel) for scan, analysis and enrichment (JOB-01, JOB-02). Today work lists are recomputed from the database, and a start resumes an unfinished walk and the analysis and loudness left by it.
- Idempotency (JOB-03): the credit split runs without a transaction, and a crash skips the refresh's orphan-art cleanup.
- Resource bounds (JOB-04): an HLS session cap and a global on-play loudness cap, measured against the resource baseline first.
- Listener calls still outside v1 (API-01).
- The STATE-01..04 restart audit.

Library relocation (the remaining cases of move detection) comes after v1; arm64 and GPU are M5.

## 9. Decisions

Decided 2026-11-19 (maintainer):

- **Scope before v1.0:** M0 through M3 — the container release *and* safe operations (migration ledger, guarded update command, backup manifest, tested restore). M4 (client independence) and M5 (distribution expansion) follow v1.
- **Registry:** GitHub Container Registry (`ghcr.io/destroptor-spec/…`), public images built and pushed by GitHub Actions on tagged releases.
- **Models:** downloaded on first start into the persistent `/models` volume (verified against a pinned manifest with checksums, atomic, once); browsing and playback work meanwhile. A documented offline-copy procedure covers hosts without internet. Not bundled in the image.
- **Prod:** prod moves to the containers before v1.0 as the first real installation, once M2's fresh-install gate passes on a test host: music bind-mounted at the same absolute paths (track ids stay valid, PATH-02), the existing PostgreSQL data carried over, and future deploys become image updates. Done: production runs the image and updates with `norsona-update`.
- **Architecture:** Linux amd64 first (PKG-07); arm64 after.

Resolved during M0–M3 (details in the archived work log, "Support matrix"):

- **Runtimes, registry, channels, signing:** Docker Engine 27+ with Compose v2; Podman 5.x and 6.x (rootless, or as root on a host without Docker) with podman-compose 1.3+ or Docker Compose on the Podman socket ([server-platform-matrix.md](server-platform-matrix.md)). Images on GHCR; channels stable (`1`, `1.0`, `1.0.0`) and preview (`rc`, `-rc.N`), no `latest`; a tag pushes the exact version and a draft release, and the channel tags move only when the release is promoted after running on the maintainer's server; build provenance attestations and digests in the release notes ([releasing.md](releasing.md)).
- **Version matrix:** Debian trixie-slim base, Node 22, CPython 3.14 from `uv` with the hash-pinned Essentia build (x86_64 only), Debian's FFmpeg 7.1, PostgreSQL 16 with pgvector 0.8 pinned by digest in the bundle (an external database needs pgvector 0.5.0+). Checked by a packaged analysis run that matched the host's results.
- **Models:** verified first-run download, about 27 MB, with an offline-copy procedure ([production_guide.md](production_guide.md#analysis-models)).
- **Compatibility window and reference hardware:** the proposed window accepted (current and previous first-party clients, six months for a breaking change); the production host is the reference host for the resource baseline, which is measured there rather than promised.
- **Authoritative versus reconstructible files:** the database and `/data` are kept; the art cache is rebuildable but kept in `/data`; `/cache` and `/models` are disposable. Checkout installs keep their paths by mounting music at the same absolute path.
- **Session/job restart gaps:** inventoried in M0; the remaining ones are listed under M4 in section 8.

Native UI frameworks, app-store delivery, GPU acceleration, sample-synchronized multi-room playback and additional package formats are outside the initial implementation scope.

## 10. External references

The deployment recommendations use production Compose conventions, including explicit persistent storage and release configuration: [Docker Compose in production](https://docs.docker.com/compose/how-tos/production/). Secret-file injection should follow [Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/); application support for reading those files is still required. Database-major upgrades need an explicit compatible migration method rather than reuse of an old data directory with a new major version: [PostgreSQL cluster upgrades](https://www.postgresql.org/docs/17/upgrading.html). Podman parity remains a release-test requirement, not a claim established by these Docker references.
