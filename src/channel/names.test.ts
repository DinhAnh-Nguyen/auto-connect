import { describe, expect, it } from "vitest";
import { guessName } from "./names.js";

describe("guessName", () => {
  it.each([
    ["Hi, could you connect me on LinkedIn with Jane Doe? She is a SAIT student", "Jane Doe"],
    ["connect me with Kevin Tran from Shopify", "Kevin Tran"],
    ["Kevin from SAIT, we met at the hackathon", "Kevin"],
    ["Please add Marie Curie, rencontrée à Paris", "Marie Curie"],
    ["Connecte-moi avec Élodie Martin de HEC", "Élodie Martin"],
    ["someone at IBM I met yesterday", null],
  ])("%s -> %s", (text, name) => {
    expect(guessName(text)).toBe(name);
  });
});
