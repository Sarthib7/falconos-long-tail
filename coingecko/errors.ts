/** Structured CoinGecko client errors. Never include API keys in messages. */

export type CoinGeckoErrorCode =
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'NOT_FOUND'
  | 'CONFIG_ERROR';

export class CoinGeckoError extends Error {
  readonly code: CoinGeckoErrorCode;
  readonly status: number | null;
  readonly retryAfterSeconds: number | null;

  constructor(
    code: CoinGeckoErrorCode,
    message: string,
    options: { status?: number | null; retryAfterSeconds?: number | null; cause?: unknown } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'CoinGeckoError';
    this.code = code;
    this.status = options.status ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
  }

  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      status: this.status,
      retryAfterSeconds: this.retryAfterSeconds,
    };
  }
}

/** Strip anything that looks like an API key from strings before logging or returning. */
export function redactSecrets(text: string): string {
  return text
    .replace(/x-cg-(?:demo|pro)-api-key\s*[:=]\s*\S+/gi, 'x-cg-*-api-key=[REDACTED]')
    .replace(/x_cg_(?:demo|pro)_api_key=[^&\s]+/gi, 'x_cg_*_api_key=[REDACTED]')
    .replace(/CG-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/COINGECKO_API_KEY\s*=\s*\S+/gi, 'COINGECKO_API_KEY=[REDACTED]')
    .replace(/FALCON_LLM_API_KEY\s*=\s*\S+/gi, 'FALCON_LLM_API_KEY=[REDACTED]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\bsk-proj-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]');
}

/** Safe one-line reason for planner/writer fallbacks (never includes secrets). */
export function sanitizeFallbackReason(reason: unknown): string {
  const raw = reason instanceof Error ? reason.message : String(reason ?? 'unknown');
  return redactSecrets(raw).replace(/\s+/g, ' ').trim().slice(0, 280);
}
