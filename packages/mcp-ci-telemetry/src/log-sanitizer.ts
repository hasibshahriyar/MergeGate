const ESC = String.fromCharCode(27);
const ANSI_CSI_RE = new RegExp(`${ESC}\\[[0-9;]*[A-Za-z]`, 'g');

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgho_[A-Za-z0-9]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi,
  /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/gi,
];

export const MAX_CI_LOG_BYTES = 8_192;

/**
 * Strips ANSI terminal codes, redacts credential/token leaks, and truncates
 * CI output to the trailing <= 8 KB before leaving the MCP boundary.
 */
export function sanitizeCiLogs(rawLogs: string): {
  logs: string;
  truncated: boolean;
  redactedCount: number;
} {
  let cleaned = rawLogs.replace(/\r\n/g, '\n').replace(ANSI_CSI_RE, '');
  let redactedCount = 0;

  for (const pattern of SECRET_PATTERNS) {
    cleaned = cleaned.replace(pattern, (match) => {
      redactedCount += 1;
      if (/^Bearer\s+/i.test(match)) {
        return 'Bearer [REDACTED_SECRET]';
      }
      if (/^postgres/i.test(match)) {
        return 'postgresql://[REDACTED_SECRET]@';
      }
      return '[REDACTED_SECRET]';
    });
  }

  const buf = Buffer.from(cleaned, 'utf8');
  if (buf.length <= MAX_CI_LOG_BYTES) {
    return { logs: cleaned, truncated: false, redactedCount };
  }

  const tail = buf.subarray(buf.length - MAX_CI_LOG_BYTES).toString('utf8');
  return { logs: tail, truncated: true, redactedCount };
}
