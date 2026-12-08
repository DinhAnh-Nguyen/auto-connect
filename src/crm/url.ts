/**
 * A LinkedIn profile URL in its one canonical form: https://www.linkedin.com/in/<slug>/.
 * The brand makes the compiler reject a raw string where a canonical URL is required,
 * so "did someone forget to normalise this?" is caught at build time, not in the data.
 */
export type ProfileUrl = string & { readonly __brand: "ProfileUrl" };

const LINKEDIN_HOST = /^(?:[a-z0-9-]+\.)?linkedin\.com$/i;
const PROFILE_PATH = /^\/in\/([^/?#]+)\/?/;

/**
 * Normalises any spelling of a profile link (case, http, missing www, country subdomain, trailing slash,
 * query string, fragment, percent-encoding) to one key. Returns null for anything that is not a /in/ profile,
 * and lets the caller decide what that means.
 */
export function canonicalUrl(input: string): ProfileUrl | null {
  const raw = input.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!LINKEDIN_HOST.test(url.hostname)) return null;
  const slug = PROFILE_PATH.exec(url.pathname)?.[1];
  if (!slug) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    return null;
  }
  const clean = decoded.normalize("NFC").toLowerCase();
  if (!clean.trim()) return null;
  return `https://www.linkedin.com/in/${encodeURIComponent(clean)}/` as ProfileUrl;
}

/** The canonical form when the input is a profile link; otherwise the input unchanged (e.g. demo example.com links). */
export function canonicalOrSelf(input: string): string {
  return canonicalUrl(input) ?? input;
}
