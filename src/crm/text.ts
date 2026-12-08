/** Lowercase, accents removed, spaces squeezed: "  André  Côté" -> "andre cote". Used for name lookups. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}
