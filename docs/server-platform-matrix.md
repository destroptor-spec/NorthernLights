# Server runtime matrix

Which hosts and container runtimes Norsona's server image has been run on, what was checked, and what is not supported. Required by [server-platform.md](server-platform.md) (PKG-03, the runtime matrix gate) and [server-platform-m0.md](archive/server-platform-m0.md) (M2-5). How to install on each runtime is in [production_guide.md](production_guide.md).

Last full run: 2026-12-08/09, image built from the `platform/containers` branch (1.0.0-rc.7), Compose bundle `deploy/compose.yaml` as of M2-5. The "old" image in the update check is the M2-2 build of 2026-12-07/08.

## Hosts

| Host | System | Size | Security |
|---|---|---|---|
| A | Fedora 45 Atomic workstation (kernel 7.3), the development machine | desktop | SELinux enforcing |
| B | Debian 13 KVM VM, already running another Docker Compose project (left alone) | 2 vCPU, 3.8 GB, 19 GB disk | AppArmor |
| C | Debian 13 unprivileged Proxmox LXC container (`nesting`; `keyctl` for Docker) | 2 vCPU, 4 GB, 20 GB disk | AppArmor, unprivileged on the Proxmox host |

## Results

| Host | Runtime | Compose | Fresh install | Permissions | SELinux | Stop and resume | Reboot | Update | HTTPS proxy |
|---|---|---|---|---|---|---|---|---|---|
| A | Podman 6.2.1 rootless (pasta) | Docker Compose 5.8.0 on the Podman socket | pass | pass, owner-only music with `keep-id` | pass (`:z`) | pass (70 ms) | not run | pass | pass, Caddy 2.11.8 |
| A | Podman 6.2 rootless | podman-compose 1.6.0 | pass (M2-2) | | pass | pass (M2-2) | not run | | |
| B | Docker 29.9.2 | Compose 5.6.1 | pass | | n/a | pass (91 ms) | pass (M2-2 part 2) | pass | |
| B | Podman 5.4.2 rootless (pasta), next to Docker | podman-compose 1.3.0 | pass | pass, owner-only music with `keep-id` | n/a | pass (1.5 s) | pass (M2-2 part 2) | pass | pass, Caddy 2.11.8, LAN client |
| C | Podman 5.4.2 as root | podman-compose 1.3.0 | pass | | n/a | pass (292 ms) | pass | pass | |
| C | Docker Engine | Compose 5.8.1 | pass (M2-2 part 1) | | n/a | pass (67 ms, M2-2 part 1) | pass, twice (M2-2 part 1) | not run | |

"M2-2" marks a result from the M2-2 test runs (notes in [server-platform-m0.md](archive/server-platform-m0.md)), made with the M2-2 image; everything else was run with the M2-5 image. Times under "Stop and resume" are Norsona's own shutdown during analysis.

What each check means:

- **Fresh install**: empty volumes, models downloaded on first start, LAN origin allowed, the setup code required (M2-3 and later), a 48-track library with Danish letters, em-dashes and apostrophes in folder and file names scanned and analysed (none simulated, style scores and moods stored), HLS plays, the container reports healthy, uid 1000 and a read-only root.
- **Permissions**: rootless Podman maps the container's uid 1000 to a sub-uid of the host user, so a music folder only its owner can read (mode 700, typical in a home folder) gives `EACCES`. With the guide's `compose.override.yaml` (`userns_mode: keep-id:uid=1000,gid=1000`) Norsona runs as the host user and reads it; the named volumes then belong to the host user. Switching an existing install between the two mappings makes Norsona stop at start ("The volume belongs to another user"); the guide's `podman unshare chown` commands fixed it in both directions. Docker as root maps uid 1000 to the host's uid 1000, not tested separately.
- **SELinux**: enforcing on host A; the bundle's `:z` on the music and password mounts. Hosts B and C have no SELinux.
- **Stop and resume**: `compose stop` with 4 of 48 tracks analysed, then `start`: Norsona exits 0 well within its 7.5 s, then picks up the walk, the 44 remaining analyses and 48 loudness measurements.
- **Reboot**: a real reboot of the host with unfinished work staged (20 tracks without analysis and a pending walk): both containers come back without help (Docker's service, or `podman-restart.service`: as root, or `--user` with linger), Norsona is ready (20 s on host C), and the walk, analyses and loudness measurements finish.
- **Update**: run before `norsona-update` existed, by hand from the old image to the new one: `down`, change `NORSONA_IMAGE`, `up -d`, with a playlist of 3 tracks and a loved track created before. After: same account and sign-in, same 48 track ids, identical stored feature vectors (no track analysed again), playlist and love kept, models verified by hash and not downloaded again. The two Debian hosts produced identical feature vectors for the same files. The supported way to update is now `./norsona-update <version>` ([production_guide.md § Updates](production_guide.md#updates)); it was tested on host C (Podman as root, podman-compose 1.3) with a successful update, a way back to an older image, and injected failures (pull failure, disk full, backup failure, failing migration, an image that never starts), each ending as intended (M3-3 in the [archived work log](archive/server-platform-m0.md)).
- **HTTPS proxy**: Caddy in front, Norsona published on `127.0.0.1` only, `TRUSTED_PROXY_MODE=proxy`. Checked through the proxy:
  - the page over HTTP/2;
  - range requests on the direct stream: 206, with the exact bytes;
  - HLS playlist and segments;
  - the event stream: an event arrived 10–25 ms after it happened, and keep-alives came every 20 s;
  - device pairing, with an `https://` verification link at the proxy's address;
  - both Cast receiver pages;
  - the sign-in log recording the LAN client's real address, with a forged `X-Forwarded-For` ignored.

## Not supported, or with a condition

| Combination | Status |
|---|---|
| Podman as root on a host that also runs Docker | **Not supported.** Docker's firewall `FORWARD DROP` policy drops traffic between root Podman's containers. Use one runtime; rootless Podman next to Docker works. |
| Rootless Podman inside an unprivileged LXC container | **Not supported.** The container has 65,536 user ids; rootless Podman needs a range of its own beyond them. Run Podman as root there. |
| podman-compose 1.3 | Works, with two conditions: after changing `compose.yaml` or `.env`, or for a new image, `down` then `up -d` (it doesn't replace running containers); and `userns_mode` needs `x-podman: in_pod: false` (it is in the guide's override file), else "--userns and --pod cannot be set together". |
| Rootless Podman without a reverse proxy | Works, but every client reaches Norsona from the Compose network's gateway address, so per-address rate limits, the sign-in log and "nearby" devices treat all clients as one. Behind a proxy with `TRUSTED_PROXY_MODE=proxy` Norsona sees the real addresses. |
| Ports below 1024 under rootless Podman | Not available without changing `net.ipv4.ip_unprivileged_port_start`; publish 3001 or put the proxy on the host. |
| Locally built images in OCI format | Podman drops `HEALTHCHECK` from OCI images: build with `--format docker`. Published images are built with Docker and keep it. |
| linux/arm64 | No image yet (no Essentia build for it; M5). |
| Docker before 27, Podman before 5 | Not tested. |

## Not run yet

- **Reboot on host A**, the development workstation. The mechanism (`podman-restart.service --user` with linger) is the one that passed on host B.
- **Update under Docker on host C** (Docker passed fresh install and reboot there in M2-2 part 1; the update passed under Docker on host B).
- **This matrix with a published image.** These runs used images built locally from the branch. The published images (1.0.0-rc.8 and 1.0.0-rc.9 on GHCR) were each checked by the release workflow (smoke test of the bundle, pull back by digest, `/api/version`), see [releasing.md](releasing.md).

## Running it again

Before a release that changes the image, the bundle or the runtime support, repeat on one rootless Podman host and one Docker host:

1. `deploy/smoke-test.sh <image>` (fresh install, setup code, analysis, HLS, health).
2. With the bundle in a folder of its own: start the previous release, scan a library with non-ASCII names, create a playlist and love a track, then update with `./norsona-update <version>` and compare account, track ids, playlists and the count of analysed tracks (none analysed again).
3. Stop during analysis and start again: the work resumes. Reboot with work left: both containers come back and finish it.
4. Behind the proxy: sign in from another machine and check the address in `auth.log`; a range request (`curl -r 1000-1999`) gives 206; `/api/v1/events` delivers an event promptly; pairing gives an `https://` link.

Record the versions and results in the tables above.
