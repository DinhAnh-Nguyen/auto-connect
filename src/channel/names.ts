/**
 * Best-effort guess at the person's name in a free-text request, for the instant reply only.
 * Claude still does the real extraction in Resolve; null means "say them".
 */
/** 1-3 capitalised words; all-caps words (SAIT, IBM) are orgs, not names. */
const WORD = "\\p{Lu}\\p{Ll}[\\p{L}'\\-]*";
const NAME = `${WORD}(?:\\s+${WORD}){0,2}`;
const LEAD = new RegExp(
  `(?:[Cc]onnect(?:\\s+me)?\\s+(?:with|to)|[Aa]dd|[Ff]ind|[Rr]each|[Ll]ook\\s+up|[Mm]eet|[Mm]et|avec|[Aa]jouter|[Tt]rouver|rencontré)\\s+(${NAME})`,
  "u",
);
const ANY = new RegExp(`(?:^|[\\s,(])(${NAME})`, "gu");

/** Words that start a capitalised run but are not names. */
const STOP = new Set([
  "hi", "hey", "hello", "please", "could", "can", "would", "will", "i", "we", "she", "he", "they", "my", "the",
  "linkedin", "thanks", "thank", "bonjour", "salut", "merci", "pourrais", "peux", "je", "nous", "elle", "il", "est",
  "she's", "he's", "at", "from", "connect", "add", "find",
]);

function clean(run: string): string | null {
  const words = run.split(/\s+/);
  while (words.length > 0 && STOP.has((words[0] ?? "").toLowerCase())) words.shift();
  return words.length > 0 ? words.join(" ") : null;
}

export function guessName(text: string): string | null {
  const lead = LEAD.exec(text)?.[1];
  if (lead) return clean(lead);
  for (const m of text.matchAll(ANY)) {
    const name = m[1] ? clean(m[1]) : null;
    if (name) return name;
  }
  return null;
}
