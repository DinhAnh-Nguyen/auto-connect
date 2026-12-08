# 0015: Each person runs their own copy on their own laptop

**Status:** accepted · **Door:** two-way

**Context:** The first plan for sharing the project was a free cloud VM with HTTPS (T8). That is too much for a small personal project, and a non-developer can't run it. The owner wants anyone who can paste commands to run their own copy in about 20 minutes, using only Telegram.

**Decision:**
- **Laptop only.** The bot runs on the person's own Windows or Mac laptop, with their own Claude plan, LinkedIn account and Telegram bot. It starts at login (Task Scheduler on Windows, launchd on Mac). Linux probably works but isn't promised.
- **One setup script for both paths.** `npm run setup` prints one parseable line per step (`OK`, `NEED_HUMAN`, `FAIL`). A person can run it by hand ([handoff.md](../handoff.md)). Their Claude can drive it ([agent-setup.md](../agent-setup.md)) after the user says "Set up auto-connect for me."
- **Browser config stays in the repo.** `claude -p` gets Playwright from the repo's `mcp.json` with `--strict-mcp-config`. Nothing is added to the user's global Claude settings, and uninstalling means deleting the folder.
- **The HTTP API listens on `127.0.0.1` only.** `HOST=0.0.0.0` is an advanced option and isn't documented in the guide.
- **Telegram carries the controls:** `/resume`, `/status` and `/help`. Every pause sends a message that says how to fix it.
- **Deferred:** the cloud VM, the iOS Shortcut (T9), Docker and desktop installers.

**Consequences:** Turning off, sleeping or closing the laptop pauses the bot. Telegram keeps messages for 24 hours, so they are handled when the laptop wakes within that time. Friends can't use your bot. They must set up their own. Reversing this means adding a hosted mode later, and nothing here blocks that.
