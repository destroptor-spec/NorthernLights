// Imported first by server/index.ts, before any module that reads process.env
// at its top level (see the note there). Loads .env from the app folder, not
// the working directory, then the secrets given as files (DB_PASSWORD_FILE…).
// Variables already set in the environment win over .env, as before.
import path from 'path';
import dotenv from 'dotenv';
import { APP_ROOT } from './config/appRoot';
import { applySecretFiles, SecretFileError } from './config/secretFiles';

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH || path.join(APP_ROOT, '.env') });

try {
  applySecretFiles();
} catch (error) {
  if (!(error instanceof SecretFileError)) throw error;
  console.error(`[Config] ${error.message}`);
  process.exit(1);
}
