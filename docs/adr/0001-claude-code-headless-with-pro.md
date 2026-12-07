# 0001: Use Claude Code headless (`claude -p`) with Pro login

**Status:** accepted · **Door:** two-way

**Context:** The agent must be Claude, and the app should be free for personal use. The Pro plan includes Claude Code. API usage is billed separately.

**Decision:** The server shells out to `claude -p` signed in with the owner's Pro account. It uses Playwright MCP as the browser tool.

**Consequences:** No API costs; usage counts against Pro limits. Pro sign-in is meant for personal use, so if this ever becomes a product, switch to the Agent SDK with an API key.
