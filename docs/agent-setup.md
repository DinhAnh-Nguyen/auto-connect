# Agent setup guide

For Claude Code, when the owner says **"Set up auto-connect for me."** Do every step you can. Stop only at a `NEED_HUMAN` line. The human guide is [handoff.md](handoff.md).

## Rules

1. **Never send an invitation during setup.** Setup never sends a connection request, never searches LinkedIn and never clicks anything there. Do not do it yourself either. Do not run a test request. The owner sends the first real request from their phone, when they choose.
2. Relay every `NEED_HUMAN` instruction to the owner word for word. Then wait. Do not guess at the answer.
3. Never ask the owner to paste secrets into a place that is not their own `.env` or this terminal. Never commit `.env`.
4. Keep the Claude login as a subscription login. If `billing-env` fails, the owner has an API key variable set. Tell them to remove it. Do not remove it for them.

## Steps

1. **Get the project.** If you are not already inside the auto-connect folder:
   `git clone https://github.com/DinhAnh-Nguyen/auto-connect.git`, then `cd auto-connect`.
2. **Install what is missing.** Node 22 or newer, Git, Google Chrome (the LinkedIn login window needs it) and Claude Code.
   - Windows: `winget install OpenJS.NodeJS.LTS` and `winget install Git.Git` and `winget install Google.Chrome`.
   - Mac: `brew install node git` and `brew install --cask google-chrome`.
   - The owner must approve any admin or password prompt. Open a new terminal after installing so the tools are found.
3. **Install packages:** `npm install`.
4. **Run setup:** `npm run setup`. It asks questions when the owner is at the terminal.
   When you drive it yourself, add flags (see below), for example
   `npm run setup -- --yes --telegram-token <token>`.
5. At each `NEED_HUMAN` line, relay it, wait, then run `npm run setup -- --yes` again. Setup is safe to run again. It skips steps that are already done.
6. When the last line is `OK ready`, setup has sent "✅ auto-connect is ready" to the owner's Telegram. Run `npm run doctor` once more, then tell the owner they are done. Tell them to read the "Everyday use" part of [handoff.md](handoff.md).

## Flags

`npm run setup -- <flags>` (the `--` after `setup` is needed so npm passes the flags on):

| Flag | Meaning |
|---|---|
| `--telegram-token <token>` | The bot token from @BotFather. Without it, setup asks. |
| `--yes` | Ask nothing. Stop with `NEED_HUMAN` wherever a person is needed. |
| `--autostart yes\|no` | Start the bot at login and now. Default `yes`. With `no`, the bot stays stopped and the `healthz` check is skipped. |
| `--help` | Show the help text. |

## Output

One line per step:

- `OK <step>`: done.
- `NEED_HUMAN <step>: <instruction>`: a person must act. Relay the instruction.
- `FAIL <step>: <fix>`: something is wrong. Relay the fix, apply it if you can, and run again.

Setup exits with code 0 only when every line is `OK`.

## What each step means

| Step | What it checks | If `NEED_HUMAN` or `FAIL` |
|---|---|---|
| `node` | Node 22 or newer is installed | Install it, then run again |
| `git` | Git is installed | Install it, then run again |
| `claude-cli` | The `claude` command exists | Install Claude Code, then run again |
| `billing-env` | No API-billing variable is set, so Claude uses the subscription | Owner removes the variable named in the message |
| `claude-plan` | Claude is logged in with a paid claude.ai subscription (Pro, Max, Team or Enterprise), not an API key or the free plan | `NEED_HUMAN`: owner runs `claude`, types `/login`, then run again. `FAIL`: relay the message (log out of the API key, or upgrade the plan) |
| `telegram-token` | Telegram accepts the bot token | `NEED_HUMAN`: the owner opens Telegram, messages @BotFather, sends `/newbot` and gives you the token. Run again with `--telegram-token <token>`. `FAIL`: the token was wrong. Get it again |
| `telegram-message` | Setup read the owner's chat ID | `NEED_HUMAN`: the owner sends any message (such as "hi") to the new bot. Setup waits 5 minutes, then asks to run again |
| `linkedin-login` | The bot's own browser is logged in to LinkedIn | `NEED_HUMAN`: a browser window opens. The owner logs in there, including 2FA or a verification code, until the feed shows. Setup waits 5 minutes. Nobody should click anything else |
| `autostart` | Start-at-login is registered (Task Scheduler on Windows, launchd on Mac) | `FAIL`: run again from a normal account |
| `start` | The bot answers within 30 seconds | `FAIL`: read `auto-connect.log` in the project folder, then run `npm run doctor` |
| `claude-answers` | `claude -p` gives an answer | Owner runs `claude`, then `/login`, then run again |
| `telegram-send` | Telegram can send the owner a message | Check the token and internet, or run setup again |
| `healthz` | The bot answers on the laptop | Run `npm run start` |
| `ready` | The "✅ auto-connect is ready" message went out | `FAIL`: run `npm run doctor` to see why |

`npm run doctor` re-runs the checks without changing anything. Its steps are `node`, `git`, `claude-cli`, `billing-env`, `claude-plan`, `claude-answers`, `telegram-send`, `healthz` and `linkedin-login`.

## Other commands

| Command | Does |
|---|---|
| `npm run status` | Prints `OK bot-running` or a `FAIL` |
| `npm run start` / `npm run stop` | Start or stop the bot |
| `npm run update` | `git pull`, `npm ci`, then restart |
| `npm run reset -- --linkedin \| --data \| --all [--yes]` | Delete things. Always ask the owner first. Never use `--yes` on your own. It never touches the Claude login |

## Notes

- The bot runs only on the owner's laptop. Nothing is installed in the owner's global Claude settings. The bot uses the project's own `mcp.json` for its browser. Uninstalling means deleting the folder (and running `npm run reset -- --all` first to remove auto-start).
- The bot is for one owner. It ignores every Telegram chat except the owner's.
- Never edit `DAILY_CAP` or `SEARCH_CAP` upward for the owner. They are LinkedIn safety rails.
