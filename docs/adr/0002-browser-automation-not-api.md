# 0002: Automate LinkedIn through a real browser session

**Status:** accepted · **Door:** one-way-ish (account risk)

**Context:** LinkedIn offers no public API for connection requests. Paid services (Unipile, Linkydy and others) cost money. iOS doesn't allow automating taps in other apps.

**Decision:** Use Playwright with a persistent Chrome profile on the owner's VM. Log in once and reuse the session.

**Consequences:** It's free and zero-tap, but carries a risk of account restriction. Safety rails (cap, delays, stop on checkpoint) are required. Revisit if the account gets flagged.
