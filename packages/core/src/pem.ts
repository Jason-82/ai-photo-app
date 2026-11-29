/**
 * Read PEM text from an environment variable. Accepts the PEM itself (real
 * newlines, or "\n" escapes as some dashboards store them) or the whole PEM
 * base64-encoded on one line, which survives any copy and paste.
 */
export function pemFromEnv(value: string): string {
  const v = value.trim();
  if (v.includes("-----BEGIN")) return `${v.replace(/\\n/g, "\n").replace(/\r\n/g, "\n")}\n`;
  const decoded = Buffer.from(v.replace(/\s+/g, ""), "base64").toString("utf8");
  if (!decoded.includes("-----BEGIN")) throw new Error("Expected PEM text (-----BEGIN ...) or the PEM base64-encoded");
  return decoded.endsWith("\n") ? decoded : `${decoded}\n`;
}
