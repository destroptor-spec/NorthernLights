// Typed, redacted AI errors (#323). Adapters turn every vendor error into one
// of these; nothing a provider returns is logged or shown with a credential in it.

export type AiErrorCode =
  | 'not-configured'
  | 'auth'
  | 'rate-limit'
  | 'timeout'
  | 'cancelled'
  | 'unreachable'
  | 'model-unavailable'
  /** The provider or model refused something optional, such as tools. */
  | 'unsupported'
  | 'provider';

export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly status: number | null = null,
    /** For 'unsupported': what was refused. */
    readonly capability: 'tools' | null = null,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

const SECRET_PATTERNS = [
  /\b(sk|pk|rk|xai|gsk|key)-[A-Za-z0-9_-]{6,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  // Google OAuth access tokens (Vertex AI).
  /\bya29\.[0-9A-Za-z._-]+/g,
];

/** Takes the key, and anything shaped like a key or token, out of a message. */
export function redactSecrets(text: string, secrets: Array<string | null | undefined> = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4 && secret !== 'dummy-key') out = out.split(secret).join('[redacted]');
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}
