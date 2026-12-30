/**
 * Norsona was called Aurora up to 1.0.0. What an owner or an app still holds
 * from then keeps working: settings in .env, backups and app keys.
 */

/** Gives each AURORA_X setting its new name, unless NORSONA_X is set too. Returns the old names it used. */
export function applyFormerSettingNames(env: NodeJS.ProcessEnv = process.env): string[] {
  const used: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith('AURORA_') || value === undefined) continue;
    const now = `NORSONA_${name.slice('AURORA_'.length)}`;
    if (env[now] !== undefined) continue;
    env[now] = value;
    used.push(name);
  }
  return used;
}
