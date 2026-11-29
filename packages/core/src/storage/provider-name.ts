/**
 * The company that stores files for an S3-compatible endpoint, for the
 * consent text and policies (each is a processor of users' face images).
 * Undefined when the host isn't recognized: set STORAGE_PROVIDER_NAME.
 */
export function s3ProviderName(endpoint: string | undefined, override?: string): string | undefined {
  if (override?.trim()) return override.trim();
  if (!endpoint) return "Amazon Web Services";
  let host: string;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    return undefined;
  }
  const known: [RegExp, string][] = [
    [/(^|\.)amazonaws\.com$/, "Amazon Web Services"],
    [/(^|\.)r2\.cloudflarestorage\.com$/, "Cloudflare"],
    [/(^|\.)supabase\.(co|com)$/, "Supabase"],
    [/(^|\.)backblazeb2\.com$/, "Backblaze"],
    [/(^|\.)digitaloceanspaces\.com$/, "DigitalOcean"],
    [/(^|\.)wasabisys\.com$/, "Wasabi"],
    [/(^|\.)storage\.googleapis\.com$/, "Google Cloud"],
  ];
  return known.find(([re]) => re.test(host))?.[1];
}
