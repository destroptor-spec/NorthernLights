import { writeDebugLog } from './debugLogger.service';

// Structured audit trail for authentication attempts: one JSON line per event
// to the console and to logs/auth.log. This is what makes brute-force attempts
// visible (and fail2ban-able) on a self-hosted install.

// password_reset: an admin gave the account a new password (actor = the admin).
// password_change: the account chose a new one, itself or at a forced sign-in.
export type AuthLogEvent = 'login' | 'register' | 'setup' | 'password_reset' | 'password_change';

export type AuthLogOutcome =
  | 'success'
  | 'unknown_user'
  | 'bad_password'
  | 'captcha_missing'
  | 'captcha_failed'
  | 'captcha_unavailable'
  | 'rate_limited'
  // First setup without the setup code from the log, or with a wrong one.
  | 'setup_code_missing'
  | 'setup_code_wrong'
  // The password was right, but an admin reset it: a new one is needed first.
  | 'password_change_required';

export interface AuthLogEntry {
  event: AuthLogEvent;
  outcome: AuthLogOutcome;
  ip: string;
  username?: unknown;
  /** Who did it, when not the account itself (an admin's password reset). */
  actor?: string;
}

export function logAuthEvent(entry: AuthLogEntry): void {
  // JSON.stringify neutralizes control chars / log injection in the username.
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    type: 'auth',
    event: entry.event,
    outcome: entry.outcome,
    ip: entry.ip,
    username: typeof entry.username === 'string' ? entry.username.slice(0, 80) : undefined,
    actor: entry.actor ? entry.actor.slice(0, 80) : undefined,
  });

  if (entry.outcome === 'success') {
    console.log(line);
  } else {
    console.warn(line);
  }

  try {
    writeDebugLog('auth.log', line);
  } catch {
    // A full disk or unwritable logs/ dir must never block sign-in.
  }
}
