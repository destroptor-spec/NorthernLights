# Releasing the server image

The server ships as one image, `ghcr.io/destroptor-spec/aurora`, built and pushed by `.github/workflows/image.yml` when a `v*` tag is pushed (server platform M2-4, `docs/archive/server-platform-m0.md`). Nobody pushes images by hand.

## Tags and channels

| Release | Image tags |
| --- | --- |
| `1.2.3` (stable) | `1.2.3`, `1.2`, `1` |
| `1.2.3-rc.4` (preview) | `1.2.3-rc.4`, `rc` |
| `1.2.3-beta.1`, `-alpha.N` | `1.2.3-beta.1` only |

There is no `latest`: a tag that moves across major versions would update people into breaking changes. `deploy/compose.yaml` defaults to the exact version of the release it ships with (a test checks that it matches `package.json`).

## Cutting a release

1. On a branch: set the version in `package.json` (`npm version 1.0.0-rc.8 --no-git-tag-version`), and the default image in `deploy/compose.yaml` to the same version (`npx jest deploy/compose.test.ts` fails until both match). Add the entry to `CHANGELOG.md`; update `TASKS.md` if the release closes a milestone.
2. Merge to `main`.
3. Tag the merge commit and push the tag:
   ```bash
   git tag v1.0.0-rc.8 <commit> && git push origin v1.0.0-rc.8
   ```
4. Watch the **Image** workflow. It refuses a tag that doesn't match `package.json`.

The workflow then:

- builds the image (`AURORA_COMMIT` and the build date baked in);
- runs `deploy/smoke-test.sh`: the Compose bundle on fresh volumes, `/api/version` matching the tag, setup refused without the setup code and done with it, a scan that analyses a generated track with the real models (not simulated), HLS streaming, and a healthy container;
- scans it with Trivy 0.76.2 (archive checked against a pinned sha256): a report of everything HIGH and CRITICAL plus secrets in the log, and a gate that fails on a CRITICAL vulnerability that has a fix; it also writes a CycloneDX SBOM;
- pushes the tested image (the same one, not a rebuild) with the tags above, attests its build provenance, pulls it back by digest and checks that it reports the tag's version;
- adds a "Server image" section (tags, digest, pull and verify commands) to the GitHub release, creating the release if needed (a pre-release for `-rc`, `-beta`, `-alpha`), and attaches the Compose bundle (`aurora-compose-<version>.tar.gz`: `compose.yaml`, `.env.example` and the `aurora-update` command) and the SBOM. Running it again replaces that section rather than adding a second one.

## The first release to GHCR

A new package on ghcr.io starts out **private**. After the first tagged run, open the package (GitHub → your profile → Packages → `aurora` → Package settings), set its visibility to public, and check that it is linked to the NorthernLights repository (the image's `org.opencontainers.image.source` label links it). Until then nobody else can pull it.

## Trying the workflow without releasing

The workflow also runs on pull requests that touch the Dockerfile, the deploy bundle, the dependencies or the model manifest, and by hand (Actions → Image → Run workflow) on any branch. Those runs build, smoke-test and scan, and push nothing.

The smoke test runs locally too (Docker, or Podman with a Docker Compose binary):

```bash
docker build -t aurora:ci . && deploy/smoke-test.sh aurora:ci
# Podman: DOCKER=podman COMPOSE="podman compose" deploy/smoke-test.sh localhost/aurora:ci
```

## When the vulnerability gate fails

The gate fails only when a CRITICAL vulnerability has a fixed version available. The runtime stage runs `apt-get upgrade`, so a Debian package that Debian has already fixed is fixed by building again, with no change: tag the next version. For the rest the fix is usually a newer base image: update the digests pinned at the top of the `Dockerfile` (`NODE_IMAGE`, `DEBIAN_IMAGE`, `UV_IMAGE`), or the npm or Python dependency named in the report, and tag again with the next version. Unfixed ones show in the report only; review them, don't ignore them.

## Verifying an image

```bash
gh attestation verify oci://ghcr.io/destroptor-spec/aurora@sha256:<digest> --owner destroptor-spec
```
