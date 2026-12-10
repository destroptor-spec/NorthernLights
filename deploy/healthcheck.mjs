// Container health check: exits 0 while the server answers /api/live.
//
// A file rather than `node -e "fetch(...)"` because podman-compose 1.3
// (Debian 13's package) re-quotes healthcheck arguments, and any quote or
// bracket in them turns into a shell syntax error, so the container never
// reports healthy. Keep the healthcheck commands free of both.
const port = process.env.PORT || 3001;

try {
  const res = await fetch(`http://127.0.0.1:${port}/api/live`, { signal: AbortSignal.timeout(4000) });
  process.exit(res.ok ? 0 : 1);
} catch {
  process.exit(1);
}
