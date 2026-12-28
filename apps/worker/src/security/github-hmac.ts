import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_PREFIX = 'sha256=';

/**
 * Computes the GitHub-compatible HMAC-SHA256 webhook signature header value.
 */
export function computeGitHubWebhookSignature(rawBody: Buffer | string, secret: string): string {
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex');
  return `${SIGNATURE_PREFIX}${digest}`;
}

/**
 * Verifies X-Hub-Signature-256 against the exact raw request body bytes using
 * constant-time comparison to prevent timing side-channel attacks.
 */
export function verifyGitHubWebhookSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!rawBody || rawBody.length === 0 || !signatureHeader || !secret) {
    return false;
  }

  if (!signatureHeader.startsWith(SIGNATURE_PREFIX)) {
    return false;
  }

  const expected = computeGitHubWebhookSignature(rawBody, secret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader, 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return timingSafeEqual(expectedBuf, providedBuf);
}
