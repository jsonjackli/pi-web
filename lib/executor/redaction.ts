const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(authorization:\s*bearer\s+)[^\s"']+/gi, "$1[REDACTED]"],
  [/(api[_-]?key["']?\s*[:=]\s*["']?)[A-Za-z0-9._\-]{16,}/gi, "$1[REDACTED]"],
  [/(token["']?\s*[:=]\s*["']?)[A-Za-z0-9._\-]{16,}/gi, "$1[REDACTED]"],
  [/(secret["']?\s*[:=]\s*["']?)[^"'\s]{8,}/gi, "$1[REDACTED]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]"],
];

export function redactSecrets(value: string): string {
  return SECRET_PATTERNS.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value);
}

export function redactJson<T>(value: T): T {
  if (value === undefined || value === null) return value;
  try {
    return JSON.parse(redactSecrets(JSON.stringify(value))) as T;
  } catch {
    return redactSecrets(String(value)) as T;
  }
}
