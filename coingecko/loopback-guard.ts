/**
 * Host allowlist for loopback HTTP listeners (DNS-rebinding defense).
 * Accepts localhost / 127.0.0.1 / [::1] (any port) plus an optional configured host.
 */

function splitHostPort(raw: string): { hostname: string; port: string | null } {
  const value = raw.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end > 0) {
      const hostname = value.slice(1, end);
      const rest = value.slice(end + 1);
      const port = rest.startsWith(':') ? rest.slice(1) : null;
      return { hostname, port };
    }
  }
  const idx = value.lastIndexOf(':');
  if (idx > 0 && value.indexOf(':') === idx) {
    return { hostname: value.slice(0, idx), port: value.slice(idx + 1) };
  }
  return { hostname: value, port: null };
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

export function allowedLoopbackHosts(port: number, configuredHost?: string | null): Set<string> {
  const hosts = new Set<string>([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
    '127.0.0.1',
    'localhost',
    '[::1]',
  ]);
  const configured = (configuredHost || '').trim().toLowerCase();
  if (configured) {
    hosts.add(configured);
    if (!configured.includes(':') && !configured.startsWith('[')) {
      hosts.add(`${configured}:${port}`);
    }
  }
  return hosts;
}

/** Returns an error message when Host is disallowed; null when OK. */
export function rejectHostHeader(
  hostHeader: string | string[] | undefined,
  port: number,
  configuredHost?: string | null,
): string | null {
  if (hostHeader == null || hostHeader === '') return null; // non-browser / some agents omit Host
  const raw = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (!raw) return null;
  const normalized = String(raw).trim().toLowerCase();
  const { hostname } = splitHostPort(normalized);
  // Listener is loopback-bound: any port on loopback hostnames is fine (tests use port 0).
  if (isLoopbackHostname(hostname)) return null;
  const allowed = allowedLoopbackHosts(port, configuredHost);
  if (allowed.has(normalized)) return null;
  const configured = (configuredHost || '').trim().toLowerCase();
  if (configured) {
    const configuredHostname = splitHostPort(configured).hostname;
    if (hostname === configuredHostname) return null;
  }
  return `loopback listener refuses Host ${normalized}`;
}
