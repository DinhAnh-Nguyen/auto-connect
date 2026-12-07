# 0004: Confidence computed from a Claude-filled rubric

**Status:** accepted · **Door:** two-way

**Context:** A raw LLM confidence number is not deterministic and can't be tested. Auto-connecting to the wrong person is the main failure we want to avoid.

**Decision:** Claude returns a zod-validated rubric for each candidate (name match, company match, title/context match, unique result). A pure function `score(rubric) → 0..1` computes confidence, and fixtures test it with vitest. `CONFIDENCE_THRESHOLD` defaults to 0.85 and is set in `.env`.

**Consequences:** We can tune the weights and the threshold with tests instead of vibes. The rubric fields go into the prompt contract, so changing them means updating both the prompt and the fixtures.
