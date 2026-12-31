# Releasing and updating

Every Norsona release goes the same way: **tag, try, promote.** A tag builds the server image and makes a draft release that nobody is offered. The maintainer runs that exact image on their own server. Only then does the **Promote release** workflow give it to everyone: the channel tags move to it, the release is published, and servers' update check starts offering it. A release that misbehaves is never promoted.

The server ships as one image, `ghcr.io/destroptor-spec/norsona`. Nobody pushes images or publishes releases by hand.

## The flow

| Step | Who | What changes |
| --- | --- | --- |
| 1. Tag `v1.2.3` | maintainer | The **Image** workflow (`.github/workflows/image.yml`) builds, smoke-tests and scans the image, pushes it as `1.2.3` only, and makes a **draft** GitHub release with its digest, SBOM and Compose bundle. |
| 2. Try it | maintainer | `./norsona-update 1.2.3` on the maintainer's own server. Use it for as long as it takes to trust it. |
| 3. Promote | maintainer | **Actions → Promote release → Run workflow** with the version (`.github/workflows/promote.yml`). The channel tags point at the same image and the release is published. |
| 4. Updates | every server | Within a day, the Server card in **Settings → System → Service** says the version is available and shows the command to run. |

The exact version tag (`1.2.3`) can be pulled from step 1, so the maintainer's server can run it, but nothing points anyone at it: no channel tag, no published release, no update notice.

## Tags and channels

| Release | When tagged | When promoted |
| --- | --- | --- |
| `1.2.3` (stable) | `1.2.3` | `1.2`, `1`; the release becomes Latest |
| `1.2.3-rc.4` (preview) | `1.2.3-rc.4` | `rc`; published as a pre-release |
| `1.2.3-beta.1`, `-alpha.N` | `1.2.3-beta.1` | no channel tag; published as a pre-release |

- There is no `latest`, `stable` or `nightly`: a tag that moves across major versions would update people into breaking changes. `deploy/compose.yaml` defaults to the exact version of the release it ships with (a test checks that it matches `package.json`), and `norsona-update` takes exact versions.
- A channel never goes back. Promoting a fix for an older line (`1.0.4` after `1.1.0`) moves `1.0` but leaves `1` and Latest on `1.1.0` (`scripts/release/channels.cjs`, with tests).
- A version is never rebuilt. The Image workflow refuses to push a version whose release is already published; a broken release gets a new version number.

## Cutting a release

1. On a branch: set the version in `package.json` (`npm version 1.0.0-rc.8 --no-git-tag-version`), and the default image in `deploy/compose.yaml` to the same version (`npx jest deploy/compose.test.ts` fails until both match). Add the dated entry to `CHANGELOG.md`.
2. Merge to `main`.
3. Tag the merge commit and push the tag:
   ```bash
   git tag v1.0.0-rc.8 <commit> && git push origin v1.0.0-rc.8
   ```
4. Watch the **Image** workflow. It refuses a tag that doesn't match `package.json`. It ends with the draft release.
5. Run it on your own server: `./norsona-update 1.0.0-rc.8` from the folder with `compose.yaml`.
6. When it holds up, promote it: **Actions → Promote release → Run workflow**, version `1.0.0-rc.8`, or
   ```bash
   gh workflow run promote.yml -f version=1.0.0-rc.8                 # add -f dry_run=true to only check
   ```
   Then check the release page and `docker buildx imagetools inspect ghcr.io/destroptor-spec/norsona:rc`.

## The Android app

The app is signed on the maintainer's own computer, with a key that never goes to GitHub (`android/README.md`, "The signed app"). It shows the server's own web screens, so most releases need no new app; make one when `android/` changed.

The app has its own version, `norsona.version` in `android/gradle.properties`, and it doesn't follow the server's. Raise it on a branch together with the change to the app, add what changed to `android/CHANGELOG.md` (listeners read those lines), and name the app's version in the changelog entry. If the app needs newer web screens, raise `norsona.minServer` too. A server release that comes with an unchanged app carries the same two files as the release before it.

For a changed app, after step 4 above, from the tagged commit:

```bash
cd android && ./gradlew :app:assembleRelease
cd .. && node scripts/release/android-app.cjs android/app/build/outputs/apk/release/app-release.apk android/build/release
gh release upload v1.2.0 android/build/release/norsona-android*            # both files, onto the server's draft release
```

Install it on your own phone and try it together with the server, before promoting.

### What servers read: `norsona-android.json`

The script names the APK `norsona-android-<app version>.apk` and writes `norsona-android.json` beside it, from `android/gradle.properties`, `android/app/build.gradle.kts` and `android/CHANGELOG.md`:

| Field | What it is |
| --- | --- |
| `package` | `app.norsona` |
| `version`, `versionCode` | The app's own version, and the number Android compares |
| `minServer` | The oldest server it works with (`norsona.minServer`) |
| `minAndroid` | The oldest Android it runs on (`8.0`) |
| `file`, `size`, `sha256` | The APK beside it |
| `changes` | The lines under the version in `android/CHANGELOG.md` |

The Promote release workflow stops when an APK has no such file, or when the two don't match.

### Who is offered the app

The daily update check (below) also picks the app that listeners are offered (`server/services/androidAppRelease.ts`): the highest app version on the published releases that works with the server. Servers on a stable release are offered stable apps only. Drafts are never offered, so the app shows up when its release is promoted. The app's version decides, so a newer server release with the same app is no update.

Profile leads to `/get-app`: the download on Android, the home screen steps on iPhone, a QR code on a computer, and updates inside the app itself. It shows nothing from GitHub when the update check is off. The first preview's `norsona-<version>.apk`, without `norsona-android.json`, still counts.

## When a release is bad

Don't promote it. Fix the problem on `main` and release the next version (`rc.9` after a bad `rc.8`, `1.2.4` after a bad `1.2.3`). Delete the draft release (`gh release delete v1.0.0-rc.8 --yes`) so it doesn't linger. The version number is spent: leave its git tag and its image, so a version never names two different images.

Your own server goes back with `./norsona-update <the version before>`, or forward to the fixed one; `norsona-update` allows going back until a migration has broken older versions.

After promotion, a bad release is fixed the same way: release the next version and promote it. Never move a channel tag back by hand.

## What the Image workflow does

On a `v*` tag it:

- builds the image (`NORSONA_COMMIT`, the build date and the version baked in; the version is also the `org.opencontainers.image.version` label);
- runs `deploy/smoke-test.sh`: the Compose bundle on fresh volumes, `/api/version` matching the tag, setup refused without the setup code and done with it, a scan that analyses a generated track with the real models (not simulated), HLS streaming, and a healthy container;
- scans it with Trivy 0.76.2 (archive checked against a pinned sha256): a report of everything HIGH and CRITICAL plus secrets in the log, and a gate that fails on a CRITICAL vulnerability that has a fix; it also writes a CycloneDX SBOM;
- pushes the tested image (the same one, not a rebuild) under its exact version, trying up to four times when ghcr.io refuses a push ("unknown blob"), attests its build provenance, pulls it back by digest and checks that it reports the tag's version. The image carries no BuildKit attestations of its own (`--provenance=false --sbom=false`): its provenance is the attestation above and its SBOM is the release asset;
- adds a "Server image" section (version, digest, pull and verify commands) to a **draft** GitHub release, creating it if needed (marked pre-release for `-rc`, `-beta`, `-alpha`), and attaches the Compose bundle (`norsona-compose-<version>.tar.gz`: `compose.yaml`, `.env.example` and the `norsona-update` command) and the SBOM. Running it again replaces that section rather than adding a second one.

## What the Promote release workflow does

Started by hand with a version, and optionally **Dry run**, which checks everything and changes nothing:

1. Reads the digest from the release's "Server image" section and checks that the exact version tag still points at it, and that GitHub attested its build (`gh attestation verify`). Only the image that was tried gets promoted.
2. Checks that the release's Android app matches its `norsona-android.json` (`scripts/release/android-app.cjs --check`).
3. Works out the channel tags from the published releases (`scripts/release/channels.cjs`) and prints the plan.
4. Copies the image's manifest, byte for byte, under each channel tag through the registry's API, and checks each tag comes out with the same digest. Nothing is rebuilt or re-pushed.
5. Fills in the release's channel line and publishes it: Latest when it is the newest stable release, a pre-release otherwise.

It needs nothing but GitHub's own checkout, `curl` and `gh`. Running it again for a published release does no harm: the tags already point at it.

## The update notice

Each server asks GitHub once a day for the repository's published releases (`server/services/updateCheck.service.ts`): one anonymous request to `api.github.com` that sends nothing about the server (GitHub sees the address it comes from, as with any request). Drafts are not listed by GitHub, so a release counts from the moment it is promoted.

- A server on a stable release is offered newer stable releases only. A server on a preview (`-rc`, `-beta`) is offered newer previews and stable releases.
- The Server card (**Settings → System → Service**) shows "1.2.3 is available" with a link to the release notes and the `./norsona-update 1.2.3` command, and says nothing more when the server is up to date. Admins can check now or turn the check off there.
- Listeners are offered the Android app from the same answer (above). Their "Check again" asks GitHub at most every 15 minutes for the whole server.
- `NORSONA_UPDATE_CHECK=off` (in `norsona.env`) turns it off for a server that must not reach the internet; the switch then can't turn it back on.
- Nothing is installed from the app: the app never reaches the host. `deploy/norsona-update` stays the one update path.

## Package visibility

Releases up to 1.0.0 are in the `aurora` package on ghcr.io; later ones are in `norsona`. Both are linked to the repository by the image's `org.opencontainers.image.source` label. A new package starts out private, so `norsona` must be made public once, in its package settings, after the first tag has pushed it. Both workflows push with the workflow's own token, so the package must keep the repository's Actions write access (package settings → Manage Actions access).

## Trying the workflows without releasing

The Image workflow also runs on pull requests that touch the Dockerfile, the deploy bundle, the dependencies or the model manifest, and by hand (Actions → Image → Run workflow) on any branch. Those runs build, smoke-test and scan, and push nothing. The Promote release workflow's **Dry run** checks a release and prints its plan without changing anything.

The smoke test runs locally too (Docker, or Podman with a Docker Compose binary):

```bash
docker build -t norsona:ci . && deploy/smoke-test.sh norsona:ci
# Podman: DOCKER=podman COMPOSE="podman compose" deploy/smoke-test.sh localhost/norsona:ci
```

## When the vulnerability gate fails

The gate fails only when a CRITICAL vulnerability has a fixed version available. The runtime stage runs `apt-get upgrade`, so a Debian package that Debian has already fixed is fixed by building again, with no change: tag the next version. For the rest the fix is usually a newer base image: update the digests pinned at the top of the `Dockerfile` (`NODE_IMAGE`, `DEBIAN_IMAGE`, `UV_IMAGE`), or the npm or Python dependency named in the report, and tag again with the next version. Unfixed ones show in the report only; review them, don't ignore them.

## Verifying an image

```bash
gh attestation verify oci://ghcr.io/destroptor-spec/norsona@sha256:<digest> --owner destroptor-spec
```
