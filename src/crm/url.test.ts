import { describe, expect, it } from "vitest";
import { canonicalOrSelf, canonicalUrl } from "./url.js";

const JANE = "https://www.linkedin.com/in/jane-doe/";

describe("canonicalUrl", () => {
  it.each([
    ["https://www.linkedin.com/in/jane-doe/", JANE],
    ["https://www.linkedin.com/in/jane-doe", JANE],
    ["http://www.linkedin.com/in/jane-doe", JANE],
    ["https://linkedin.com/in/Jane-Doe", JANE],
    ["linkedin.com/in/jane-doe", JANE],
    ["www.linkedin.com/in/JANE-DOE/", JANE],
    ["https://ca.linkedin.com/in/jane-doe/", JANE],
    ["https://www.linkedin.com/in/jane-doe/?utm_source=share&trk=x", JANE],
    ["https://www.linkedin.com/in/jane-doe#experience", JANE],
    ["https://www.linkedin.com/in/jane-doe/details/experience/", JANE],
    ["  https://www.linkedin.com/in/jane-doe/  ", JANE],
    ["https://www.linkedin.com/in/jos%C3%A9-p%C3%A9rez/", "https://www.linkedin.com/in/jos%C3%A9-p%C3%A9rez/"],
    ["https://www.linkedin.com/in/JOS%C3%89-P%C3%89REZ", "https://www.linkedin.com/in/jos%C3%A9-p%C3%A9rez/"],
    ["https://www.linkedin.com/in/josé-pérez", "https://www.linkedin.com/in/jos%C3%A9-p%C3%A9rez/"],
    // NFD (e + combining accent) and NFC spell the same slug.
    ["https://www.linkedin.com/in/jose\u0301-pe\u0301rez", "https://www.linkedin.com/in/jos%C3%A9-p%C3%A9rez/"],
    ["https://m.linkedin.com/in/jane-doe", JANE],
    ["https://www.linkedin.com/IN/jane-doe", JANE],
  ])("%s", (input, expected) => {
    expect(canonicalUrl(input)).toBe(expected);
  });

  it.each([
    "https://www.linkedin.com/company/shopify/",
    "https://www.linkedin.com/in/",
    "https://example.com/in/jane-doe",
    "https://notlinkedin.com/in/jane-doe",
    "https://www.linkedin.com/in/%E0%A4%A",
    "not a url at all",
    "",
    "https://linkedin.com.evil.example/in/jane-doe",
    "https://a.b.linkedin.com/in/jane-doe",
    "https://jane@www.linkedin.com/in/jane-doe",
    "https://www.linkedin.com:8443/in/jane-doe",
    "ftp://www.linkedin.com/in/jane-doe",
    "javascript:alert(1)//linkedin.com/in/jane",
    "https://www.linkedin.com/in/jane%2Fdoe",
    "https://www.linkedin.com/in/jane%20doe",
    "https://www.linkedin.com/in/jane%22%3E",
    `https://www.linkedin.com/in/${"a".repeat(101)}`,
  ])("rejects %s", (input) => {
    expect(canonicalUrl(input)).toBeNull();
  });

  it("keeps non-LinkedIn links as they are in canonicalOrSelf", () => {
    expect(canonicalOrSelf("https://example.com/in/jane")).toBe("https://example.com/in/jane");
    expect(canonicalOrSelf("linkedin.com/in/Jane-Doe")).toBe(JANE);
  });
});
