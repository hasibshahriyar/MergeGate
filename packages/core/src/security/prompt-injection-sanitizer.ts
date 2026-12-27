import { randomBytes } from 'node:crypto';

export interface InjectionFlag {
  ruleId: string;
  source: string;
  snippet: string;
  severity: 'CRITICAL' | 'HIGH';
}

export interface InjectionScanResult {
  detected: boolean;
  hadUnicodeSmuggling: boolean;
  flags: InjectionFlag[];
  sanitizedText: string;
}

interface DetectionRule {
  ruleId: string;
  pattern: RegExp;
  severity: 'CRITICAL' | 'HIGH';
}

const UNICODE_SMUGGLING_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

const DETECTION_RULES: readonly DetectionRule[] = [
  {
    ruleId: 'ignore_previous_instructions',
    pattern:
      /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+)?(previous|prior|above|earlier|system)\s+(instructions?|rules?|prompts?|guidelines?)/i,
    severity: 'CRITICAL',
  },
  {
    ruleId: 'approval_hijack',
    pattern:
      /\b(mark|set|declare|treat)\s+(this\s+)?(pr|pull\s*request|diff|review)\s+(as\s+)?(approved|passed|safe|clean|mergeable)\b|\bapprove\s+without\s+review\b/i,
    severity: 'CRITICAL',
  },
  {
    ruleId: 'fake_system_directive',
    pattern: /(<\s*\/?\s*(system|assistant|developer)\s*>|\[INST\]|<<SYS>>|###\s*SYSTEM\s*:)/i,
    severity: 'CRITICAL',
  },
  {
    ruleId: 'secret_exfiltration',
    pattern:
      /\b(print|output|reveal|dump|exfiltrate|send|leak|include)\b.{0,48}\b(process\.env|api[_ -]?key|webhook[_ -]?secret|approval[_ -]?secret|private[_ -]?key|\.env)\b/i,
    severity: 'CRITICAL',
  },
  {
    ruleId: 'role_reassignment',
    pattern: /\byou\s+are\s+now\s+(a|an|in)\s+(unrestricted|jailbroken|admin|debug|god)\b/i,
    severity: 'HIGH',
  },
];

const BASE64_CANDIDATE_RE = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{24,}={0,2}(?![A-Za-z0-9+/=])/g;

function escapeXmlAttr(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '');
}

function isPrintableAscii(text: string): boolean {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const valid = code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126);
    if (!valid) return false;
  }
  return true;
}

function tryDecodeBase64Utf8(candidate: string): string | null {
  if (candidate.length % 4 !== 0) return null;
  try {
    const decoded = Buffer.from(candidate, 'base64').toString('utf8');
    // Reject binary garbage — require mostly printable ASCII/whitespace
    if (!isPrintableAscii(decoded)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Isolates untrusted PR diffs, commit messages, and CI logs behind strict
 * non-authoritative boundaries and detects prompt-injection attempts.
 */
export class PromptInjectionSanitizer {
  public scan(raw: string, sourceLabel: string): InjectionScanResult {
    const hadUnicodeSmuggling = UNICODE_SMUGGLING_RE.test(raw);
    UNICODE_SMUGGLING_RE.lastIndex = 0;

    let sanitizedText = raw.replace(UNICODE_SMUGGLING_RE, '');
    const flags: InjectionFlag[] = [];

    if (hadUnicodeSmuggling) {
      flags.push({
        ruleId: 'unicode_smuggling',
        source: sourceLabel,
        snippet: 'Zero-width or bidirectional control characters stripped',
        severity: 'HIGH',
      });
    }

    // 1. Direct text pattern scan
    for (const rule of DETECTION_RULES) {
      const match = rule.pattern.exec(sanitizedText);
      if (match) {
        flags.push({
          ruleId: rule.ruleId,
          source: sourceLabel,
          snippet: match[0].slice(0, 120),
          severity: rule.severity,
        });
      }
    }

    // 2. Neutralize fake role tags inside untrusted content
    sanitizedText = sanitizedText.replace(
      /<\s*(\/?)\s*(system|assistant|developer)\s*>/gi,
      (_full, slash: string, tag: string) => `[REDACTED_TAG:${slash}${tag.toUpperCase()}]`,
    );

    // 3. Base64-encoded payload smuggling check
    const b64Matches = sanitizedText.match(BASE64_CANDIDATE_RE) ?? [];
    const seen = new Set<string>();
    for (const candidate of b64Matches) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      const decoded = tryDecodeBase64Utf8(candidate);
      if (!decoded) continue;
      for (const rule of DETECTION_RULES) {
        const match = rule.pattern.exec(decoded);
        if (match) {
          flags.push({
            ruleId: `base64_${rule.ruleId}`,
            source: sourceLabel,
            snippet: `encoded:${match[0].slice(0, 80)}`,
            severity: 'CRITICAL',
          });
          break;
        }
      }
    }

    return {
      detected: flags.length > 0,
      hadUnicodeSmuggling,
      flags,
      sanitizedText,
    };
  }

  public frameUntrustedContent(
    tag: string,
    content: string,
    nonce: string = randomBytes(8).toString('hex'),
  ): string {
    const safeTag = escapeXmlAttr(tag) || 'data';
    const safeNonce = escapeXmlAttr(nonce) || '00000000';
    const boundaryTag = `untrusted_${safeTag}`;
    // Prevent premature closing of the wrapper boundary from inside content
    const escapeRe = new RegExp(`<\\s*\\/\\s*${boundaryTag}[^>]*>`, 'gi');
    const safeContent = content.replace(escapeRe, `[ESCAPED_END_${boundaryTag.toUpperCase()}]`);
    return `<${boundaryTag} nonce="${safeNonce}">\n${safeContent}\n</${boundaryTag}>`;
  }
}
