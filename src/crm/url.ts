/**
 * A LinkedIn profile URL in its one canonical form: https://www.linkedin.com/in/<slug>/.
 * The brand makes the compiler reject a raw string where a canonical URL is required,
 * so "did someone forget to normalise this?" is caught at build time, not in the data.
 */
export type ProfileUrl = string & { readonly __brand: "ProfileUrl" };

/** www, the mobile site, or a two-letter country site such as ca.linkedin.com. Nothing deeper. */
const LINKEDIN_HOST = /^(?:(?:www|m|[a-z]{2})\.)?linkedin\.com$/i;
const PROFILE_PATH = /^\/in\/([^/?#]+)\/?/i;
/** A decoded slug: letters (any script, with accents), digits, hyphen, underscore. LinkedIn caps it at 100. */
const SLUG = /^[\p{L}\p{M}\p{N}_-]{1,100}$/u;
/** Longer input is not a profile link, whatever it contains. */
const MAX_INPUT = 2048;

/**
 * Normalises any spelling of a profile link (case, http, missing www, country subdomain, trailing slash,
 * query string, fragment, percent-encoding) to one key. Returns null for anything that is not a /in/ profile,
 * and lets the caller decide what that means.
 */
export function canonicalUrl(input: string): ProfileUrl | null {
  const raw = input.trim();
  if (!raw || raw.length > MAX_INPUT) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  // Credentials or a port mean someone is dressing another target up as LinkedIn.
  if (url.username !== "" || url.password !== "" || url.port !== "") return null;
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
  // Rejects encoded slashes, spaces, quotes and control characters smuggled in via percent-encoding.
  if (!SLUG.test(clean)) return null;
  return `https://www.linkedin.com/in/${encodeURIComponent(clean)}/` as ProfileUrl;
}

/** The canonical form when the input is a profile link; otherwise the input unchanged (e.g. demo example.com links). */
export function canonicalOrSelf(input: string): string {
  return canonicalUrl(input) ?? input;
}
