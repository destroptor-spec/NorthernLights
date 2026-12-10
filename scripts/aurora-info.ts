/**
 * What this Aurora is, for the update command (deploy/aurora-update), which
 * runs it in an image before switching to it:
 *
 *   node dist-server/scripts/aurora-info.js
 *   {"name":"Aurora","version":"1.0.0","commit":"abc1234","schemaKnown":3}
 *
 * Reads no settings and opens no database, so it runs in an image on its own.
 */
import { buildInfo } from '../server/services/buildInfo';
import { KNOWN_SCHEMA_VERSION } from '../server/database/schemaMigrations';

const info = buildInfo();
console.log(JSON.stringify({ name: 'Aurora', version: info.version, commit: info.commit, schemaKnown: KNOWN_SCHEMA_VERSION }));
