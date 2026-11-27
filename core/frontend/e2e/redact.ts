// Failure text never carries a credential (#267, condition c). Same patterns as
// tests/e2e/lib.mjs. The last one covers invite links, which carry their claim
// token in the URL (`/join#invite=…`, before #368 `?invite=…`): a failed
// navigation prints the whole URL.
export function redact(text: string): string {
  return text
    .replace(
      /("[^"]*(?:token|password|secret)[^"]*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi,
      '$1"[redacted]"',
    )
    .replace(/Bearer\s+[\w.~+/-]+=*/g, "Bearer [redacted]")
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[redacted]")
    .replace(/(\w+:\/\/[^:/\s@]+:)[^@\s]+@/g, "$1[redacted]@")
    .replace(/([?&#](?:invite|token)=)[^&#\s"'<>]+/gi, "$1[redacted]");
}
