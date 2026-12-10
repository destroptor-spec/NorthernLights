import fs from 'fs';

/**
 * Secrets that may come from a file instead of the environment: `DB_PASSWORD_FILE=/run/secrets/db_password`
 * (Compose and Podman secrets) sets DB_PASSWORD from that file. A value set directly wins.
 */
export const SECRET_FILE_VARS = [
  'DB_PASSWORD',
  'LLM_API_KEY',
  'JAMBASE_API_KEY',
  'AURORA_DB_RECOVERY_TOKEN',
] as const;

export class SecretFileError extends Error {}

/** Fills each secret from its `<NAME>_FILE`; returns the names it filled. Throws if a named file can't be read. */
export function applySecretFiles(
  env: NodeJS.ProcessEnv = process.env,
  readFile: (file: string) => string = (file) => fs.readFileSync(file, 'utf8'),
): string[] {
  const filled: string[] = [];
  for (const name of SECRET_FILE_VARS) {
    const file = env[`${name}_FILE`]?.trim();
    if (!file) continue;
    if (env[name]) {
      console.warn(`[Config] ${name} and ${name}_FILE are both set; using ${name}.`);
      continue;
    }
    let value: string;
    try {
      value = readFile(file);
    } catch (error) {
      throw new SecretFileError(`${name}_FILE points to ${file}, which can't be read: ${(error as Error).message}`);
    }
    // A secret file usually ends in a newline; the secret itself doesn't.
    env[name] = value.replace(/\r?\n$/, '');
    filled.push(name);
  }
  return filled;
}
