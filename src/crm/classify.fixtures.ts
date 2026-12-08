import type { Intent } from "./classify.js";

export interface IntentFixture {
  text: string;
  lang: "en" | "fr";
  intent: Intent;
}

/** Realistic owner messages and the intent each must get. Hand-labelled; edit with care. */
export const INTENT_FIXTURES: readonly IntentFixture[] = [
  // connect (en)
  { text: "connect me with the guy from Shopify", lang: "en", intent: "connect" },
  { text: "add Jane Doe from Shopify", lang: "en", intent: "connect" },
  { text: "add Raj, the PM I met at Toronto JS", lang: "en", intent: "connect" },
  { text: "https://www.linkedin.com/in/david-chen-dev", lang: "en", intent: "connect" },
  { text: "hey connect me with priya patel from wealthsimple pls", lang: "en", intent: "connect" },
  { text: "send a linkedin invite to samira from stripe", lang: "en", intent: "connect" },
  { text: "invite alex martinez on linkedin met him at react conf", lang: "en", intent: "connect" },

  // connect (fr)
  { text: "connecte-moi avec Marie du SAIT", lang: "fr", intent: "connect" },
  { text: "salut ajoute thomas berger de datadog svp", lang: "fr", intent: "connect" },
  { text: "envoie une invitation linkedin à camille dupont rencontrée au meetup python", lang: "fr", intent: "connect" },
  { text: "connecte moi avec le dev backend de chez shopify", lang: "fr", intent: "connect" },
  { text: "ajoute lucas le designer que j'ai croisé au hackathon", lang: "fr", intent: "connect" },
  { text: "peux-tu ajouter nadia benali sur linkedin svp", lang: "fr", intent: "connect" },
  { text: "coucou connecte-moi avec julien moreau de lightspeed", lang: "fr", intent: "connect" },

  // recall (en)
  { text: "find out what Raj said", lang: "en", intent: "recall" },
  { text: "what did i talk about with priya", lang: "en", intent: "recall" },
  { text: "who did i meet at toronto js?", lang: "en", intent: "recall" },
  { text: "hey remind me about jane doe", lang: "en", intent: "recall" },
  { text: "tell me about the guy from shopify", lang: "en", intent: "recall" },
  { text: "do i have any notes on david chen pls", lang: "en", intent: "recall" },
  { text: "what do i remember about samira from stripe", lang: "en", intent: "recall" },

  // recall (fr)
  { text: "qu'est-ce que j'ai dit à Marie ?", lang: "fr", intent: "recall" },
  { text: "qui ai-je rencontré au hackathon ?", lang: "fr", intent: "recall" },
  { text: "salut rappelle-moi qui est thomas berger", lang: "fr", intent: "recall" },
  { text: "on a parlé de quoi avec camille dupont", lang: "fr", intent: "recall" },
  { text: "dis-moi ce que je sais sur le gars de lightspeed", lang: "fr", intent: "recall" },
  { text: "j'ai pris quoi comme notes sur lucas svp", lang: "fr", intent: "recall" },
  { text: "rappelle moi de quoi on a discuté avec nadia", lang: "fr", intent: "recall" },

  // note (en)
  { text: "add a note for Jane", lang: "en", intent: "note" },
  { text: "note for Jane: loves Rust", lang: "en", intent: "note" },
  { text: "hey add a note for priya: send her my github repo", lang: "en", intent: "note" },
  { text: "remember that raj is moving to berlin next month", lang: "en", intent: "note" },
  { text: "save a note about david chen - hiring senior backend devs", lang: "en", intent: "note" },
  { text: "jot down that samira prefers coffee chats over zoom", lang: "en", intent: "note" },
  { text: "pls note that alex martinez is looking for a cofounder", lang: "en", intent: "note" },

  // note (fr)
  { text: "note pour Marie : aime le vélo", lang: "fr", intent: "note" },
  { text: "retiens que Paul cherche un stage", lang: "fr", intent: "note" },
  { text: "salut ajoute une note pour thomas : lui envoyer le lien du repo", lang: "fr", intent: "note" },
  { text: "note sur camille dupont elle monte une startup en IA", lang: "fr", intent: "note" },
  { text: "pense à noter que lucas déménage à montréal en septembre", lang: "fr", intent: "note" },
  { text: "enregistre une note pour nadia svp elle adore l'escalade", lang: "fr", intent: "note" },
  { text: "souviens-toi que julien travaille sur rust chez lightspeed", lang: "fr", intent: "note" },

  // unknown (en)
  { text: "what's Jane's linkedin", lang: "en", intent: "unknown" },
  { text: "Jane Doe", lang: "en", intent: "unknown" },
  { text: "Shopify", lang: "en", intent: "unknown" },
  { text: "hey thanks!", lang: "en", intent: "unknown" },
  { text: "ok cool", lang: "en", intent: "unknown" },
  { text: "hmm not sure yet", lang: "en", intent: "unknown" },
  { text: "good morning hows it going", lang: "en", intent: "unknown" },

  // unknown (fr)
  { text: "merci beaucoup", lang: "fr", intent: "unknown" },
  { text: "salut ça va", lang: "fr", intent: "unknown" },
  { text: "ok super", lang: "fr", intent: "unknown" },
  { text: "Marie Dupont", lang: "fr", intent: "unknown" },
  { text: "hackathon montréal", lang: "fr", intent: "unknown" },
  { text: "bof je sais pas trop", lang: "fr", intent: "unknown" },
  { text: "c'est quoi le linkedin de paul", lang: "fr", intent: "unknown" },
];
