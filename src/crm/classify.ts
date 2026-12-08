/**
 * The intent router (ADR-0016, C6): decides what a free-text message asks for before anything is queued.
 *
 * Pure and regex-only, like the channel's NEW_REQUEST: instant, free and testable. The one rule is
 * that a connect costs LinkedIn budget and nothing else does, so the checks run from the cheapest
 * reading to the most expensive one, and a message that fits none of them is "unknown" (the channel
 * then asks), never "connect" by default.
 */
export type Intent = "connect" | "recall" | "note" | "unknown";

/** Optional chatter in front of the ask: "hey", "salut,", "pls", "could you", "peux-tu". */
const LEAD =
  String.raw`^\W*(?:(?:hi|hey|hello|yo|ok|okay|bonjour|salut|coucou)\b\W*)?` +
  String.raw`(?:(?:(?:could|can|would) you|please|pls|plz|peux-tu|tu peux|pourrais-tu|svp|stp)\b\W*)*`;

/** Saving a fact or promise. Anchored to the start, so "connect me with Jane, note she likes Rust" stays a connect. */
const NOTE = new RegExp(
  LEAD +
    String.raw`(?:(?:add|save|write|take|make)\s+(?:a\s+)?note|note(?:\s+(?:for|on|about|that|to self))?\b|` +
    String.raw`remember\s+(?:that|this|:)|jot\s+down|` +
    String.raw`(?:ajoute|écris|prends|fais|enregistre|garde)\s+(?:une\s+)?note|(?:pense\s+à\s+)?noter?\s+(?:pour|sur|que)|` +
    String.raw`retiens\s+(?:que|ceci|:)|` +
    String.raw`n'oublie\s+pas\s+que|souviens-toi\s+que)`,
  "iu",
);

/** Asking about the past: who, what, where with "I"/"we", or an explicit "remind me" / "tell me about". */
const RECALL = new RegExp(
  String.raw`(?:` +
    // English questions about the owner's own past.
    String.raw`\b(?:what|who|where|when|how)\b[^.?!]{0,40}\b(?:did|do|have|had)\s+(?:i|we)\b|` +
    String.raw`\bwho(?:'s| is| was)\b[^.?!]{0,30}\b(?:from|at)\b|` +
    String.raw`\b(?:remind me|tell me (?:about|more about)|what do i know|what about|find out what|look up what|` +
    String.raw`anything on|recap)\b|\b(?:any|my)\s+notes?\s+(?:on|about|for)\b|` +
    // French.
    String.raw`\b(?:qu'est-ce que|qu'est ce que|qu'ai-je|qui ai-je|qui j'ai|où ai-je|quand ai-je|de quoi)\b|` +
    String.raw`\b(?:rappelle-moi|rappelle moi|parle-moi de|parle moi de|dis-moi|dis moi|que sais-je|c'est qui|qui est|` +
    String.raw`ce que (?:je|j'ai|on)|quoi comme|on a parlé|on a discuté)\b` +
  `)`,
  "iu",
);

/** Asking for an invite. Checked after recall, so "find out what Raj said" never reaches it. */
const CONNECT = new RegExp(
  String.raw`(?:` +
    String.raw`\bconnect\s+(?:me\b|us\b|with\b|to\b)|\b(?:send|shoot)\s+(?:an?\s+)?(?:invite|invitation|request|connection)|` +
    String.raw`\binvite\b|\badd\s+(?!a\s+note|note)\S|\bfind\s+(?!out\b)\S|\blink me\b|` +
    String.raw`\bconnecte[rz]?(?:-|\s)?(?:moi|nous)\b|\bconnecte[rz]?\s+avec\b|\bme connecter\b|\b(?:ajoute|ajouter|trouve|trouver|invite|inviter)\s+\S|` +
    String.raw`\benvoie\s+(?:une\s+)?(?:invitation|demande)` +
  `)`,
  "iu",
);

/** A profile link: the clearest connect there is (the channel still validates it with canonicalUrl). */
const PROFILE_LINK = /linkedin\.com\/in\//i;

export function classify(text: string): Intent {
  const t = text.trim();
  if (t.length === 0) return "unknown";
  if (NOTE.test(t)) return "note";
  if (RECALL.test(t)) return "recall";
  if (PROFILE_LINK.test(t) || CONNECT.test(t)) return "connect";
  return "unknown";
}
