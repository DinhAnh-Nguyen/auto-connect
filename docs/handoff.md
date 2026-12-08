# Set up your own auto-connect

## 0. The fastest way

> **Open Claude Code in an empty folder and say: "Set up auto-connect for me."**

Claude does the work. It asks you to do three to five small things: approve installs, create a Telegram bot, message it, and log in to LinkedIn. If Claude asks where the project lives, tell it: `github.com/DinhAnh-Nguyen/auto-connect`.

Claude follows [agent-setup.md](agent-setup.md). It never sends a LinkedIn invitation during setup.

The rest of this guide is for setting up by hand, or for when something goes wrong.

Mac tested by: (pending)

## 1. What this is

You tell a Telegram bot who you just met. It finds them on LinkedIn and sends them a connection request for you.

**Read this first.** Automating LinkedIn breaks LinkedIn's terms of service. LinkedIn can limit or close your account. The bot lowers the risk. It sends only a few requests a day (5 by default), waits a random time before each action, and stops at the first sign of trouble. It cannot remove the risk. You use it at your own risk.

**What stays on your computer.** Everything. Your LinkedIn login, your requests, the list of people you met and your settings live in the project folder on your laptop. Nothing goes to a server of ours. Your requests do go to Claude (to read them and search) and to Telegram (to chat with you).

## 2. What you need

- A Windows or Mac laptop.
- A paid Claude plan (Pro, Max, Team or Enterprise). Setup checks this and stops if you are on the free plan or logged in with an API key.
- A LinkedIn account.
- Google Chrome on the laptop (the login window uses it).
- Telegram on your phone.
- About 20 minutes.

## 3. Install the tools

You need Node (version 22 or newer), Git and Claude Code. Open a terminal: on Windows, open PowerShell. On a Mac, open Terminal.

**Windows**

```
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

**Mac** (needs [Homebrew](https://brew.sh))

```
brew install node git
```

**Both:** install Claude Code from [claude.com/claude-code](https://claude.com/claude-code).

Close the terminal and open a new one. Then check each tool:

```
node --version
git --version
claude --version
```

- **You should see:** a version number for each. Node must start with 22 or higher.
- **⚠️ If you see "command not found" or "not recognized" instead:** you did not open a new terminal, or the install did not finish. Open a new terminal and try again. If it still fails, run the install command again and approve any prompt.

## 4. Log in to Claude

In the terminal, type `claude` and press Enter. If it asks you to log in, choose your Claude account and finish in the browser. Then type `/exit`.

- **You should see:** Claude starting without asking for a login.
- **⚠️ If you see a login screen again, or a message about an API key instead:** log in with your paid Claude account, not an API key. If you set an API key on your computer (a variable named `ANTHROPIC_API_KEY` or similar), remove it. The bot must use your plan, not bill an API account. Setup checks this for you.

## 5. Get the bot

In the terminal:

```
git clone https://github.com/DinhAnh-Nguyen/auto-connect.git
cd auto-connect
npm install
npm run setup
```

- **You should see:** setup printing one line per step. Lines start with `OK` when a step worked.
- **⚠️ If you see `FAIL <step>: ...` instead:** read the sentence after the colon. It tells you the fix. Do that, then run `npm run setup` again. Setup is safe to run again. It skips what is already done.
- **⚠️ If you see `NEED_HUMAN <step>: ...` instead:** setup is waiting for you. The next two sections cover the two big ones.

## 6. Create your Telegram bot

Setup asks for a bot token. To get one:

1. Open Telegram on your phone.
2. Search for **@BotFather** and open the chat.
3. Send `/newbot`.
4. Pick a name, then a username that ends in `bot`.
5. BotFather replies with a token (a long line with numbers, a colon and letters). Copy it.
6. Paste it into the terminal when setup asks.
7. Setup then says to message your bot. Open your new bot in Telegram and send `hi`.

- **You should see:** `OK telegram-token`, then `OK telegram-message`.
- **⚠️ If you see `FAIL telegram-token` instead:** the token was wrong. Send `/token` to @BotFather and copy it again. Check your internet.
- **⚠️ If you see "No message arrived in 5 minutes" instead:** open your new bot (not BotFather) and send it `hi`. Then run `npm run setup` again.

Only you can use your bot. It ignores every other Telegram chat.

## 7. Log in to LinkedIn

Setup opens a browser window. Log in to LinkedIn there. This is the bot's own browser. It is separate from the one you normally use.

Finish every check LinkedIn asks for: 2FA, a verification code, or an "unusual login" prompt. Wait until you see your LinkedIn feed. Do not click anything else. Setup waits up to 5 minutes.

Setup never sends an invitation, never searches LinkedIn and never clicks in that window.

- **You should see:** `OK linkedin-login`, then `OK autostart`, `OK start`, and at the end `OK ready`. Your phone gets the message "✅ auto-connect is ready".
- **⚠️ If you see "LinkedIn did not reach your feed in time" instead:** finish the login or the check in the window, then run `npm run setup` again.
- **⚠️ If you see `FAIL autostart` instead:** run setup again from your normal user account. You can also start the bot yourself with `npm run start`.

## 8. First test

On your phone, send your bot a request. Use a real person you want to meet, or someone you know.

> Connect me with Jane Doe, she's a SAIT student, we met at the hackathon

- **You should see:** "On it! Looking for Jane Doe now. I'll be back in about a minute." A request takes about 90 seconds.

What the replies mean:

| The bot says | What it means |
|---|---|
| "On it! Looking for ... now" | Your request is in the queue |
| "Not sure who you mean by ... Which one?" and buttons | It found more than one possible person. Tap the right one |
| "I couldn't find ... yet. Which company or school are they at...?" | Reply with more detail, or paste the person's LinkedIn link |
| "Found ... Want to add a note to the invite?" | Tap **Draft one for me** or **Send without note**, or type your own note |
| "Done! Invitation sent to ..." | The request went out |
| "Already connected: ..." | You are already connected |
| "Invitation sent, waiting for them to accept: ..." | You asked before, and they have not accepted yet |

- **⚠️ If you see no reply at all instead:** run `npm run doctor`. See section 10.

## 9. Everyday use

**How to ask.** Send a name and any detail that helps: where they work or study, where you met. Or send a LinkedIn profile link. Examples:

- Connect me with Jane Doe, a SAIT student I met at a hackathon
- Add https://www.linkedin.com/in/jane-doe

French works too.

**Notes and drafts.** When the bot finds a person, it asks if you want a note. You have three choices:

- **Draft one for me:** the bot writes a short note. LinkedIn allows 200 characters. The bot shows you the draft.
- **Send this:** sends the draft you see.
- **Send without note**, or **Draft again**.

You can also type your own note. The bot shows it back to you first. Nothing is sent until you tap **Send this**.

**Confirming people.** When the bot is not confident, it shows up to three people as buttons. It connects only after you tap one.

**The daily cap.** The bot sends 5 requests a day and runs 15 LinkedIn searches a day. These limits protect your account. Past the limit, the bot says "Daily cap reached. This request will wait for tomorrow."

**Commands.** Send these in Telegram:

- `/status`: shows whether the bot is paused or running, today's connections and searches against the caps, and how many requests are queued.
- `/resume`: restarts the bot after a pause.
- `/help`: shows example requests.

**⚠️ Your laptop must be on.** The bot runs on your laptop. When you turn it off, put it to sleep or close the lid, the bot pauses. Messages you send meanwhile are not lost. The bot handles them when the laptop wakes up, as long as that happens within 24 hours (Telegram's limit).

**Pauses.** The bot stops by itself when something needs you. It sends you a Telegram message that says what to do. See section 10.

## 10. When something goes wrong

First run this in the terminal, in the project folder:

```
npm run doctor
```

It checks everything and changes nothing. Each problem comes with a one-line fix.

| The bot says | What to do |
|---|---|
| "URGENT: LinkedIn showed a checkpoint or captcha. The queue is paused. On the laptop, run `npm run setup` (it opens LinkedIn in the bot's own window), solve the check there, then send /resume." | LinkedIn wants to check that you are a person. The bot's browser is hidden, so you cannot solve it there while the bot runs. On the laptop, open a terminal in the project folder and run `npm run setup`. It opens LinkedIn in the bot's own window. Finish the check in that window and wait for your feed. Then send `/resume` |
| "Claude is logged out, so the queue is paused. To fix it: open a terminal, run `claude`, type /login and sign in, then send /resume here." | Do exactly that |
| "Claude's usage limit is reached. I will retry later on my own, so no action is needed." | Wait. The bot tries again later |
| "Daily cap reached. This request will wait for tomorrow." | Wait until tomorrow. The cap protects your account |
| "The queue is paused, so this request is waiting." | Find the earlier pause message and fix that. Then send `/resume` |
| "Something went wrong with request #N." | Send the request again. If it keeps happening, run `npm run doctor` |
| "I couldn't find ... yet." | Add a company, school or place, or paste the LinkedIn link |

If you send `/resume` and the bot says "The queue wasn't paused.", the bot was not paused. Run `npm run doctor`.

**The bot is not answering at all.** Run `npm run status`. If it says `FAIL bot-running`, run `npm run start`. If it will not start, open `auto-connect.log` in the project folder and read the last lines.

## 11. Update, stop, reset, uninstall

Run these in the project folder.

| You want to | Run |
|---|---|
| Update | `npm run update` (pulls the newest version, installs, restarts) |
| Stop the bot | `npm run stop` |
| Start it again | `npm run start` |
| Check it | `npm run status` |
| Log LinkedIn out and wipe the bot's browser profile | `npm run reset -- --linkedin` |
| Delete the job list and the list of people you met | `npm run reset -- --data` |
| Delete all of that, plus your settings (`.env`), and remove start-at-login | `npm run reset -- --all` |

Reset always asks you to confirm. It never touches your Claude login. To log out of Claude, run `claude`, then type `/logout`.

**Uninstall.** Run `npm run reset -- --all`. Then delete the project folder. The bot added nothing to your global Claude settings. It uses the project's own browser config, so deleting the folder removes everything. You can also delete your Telegram bot in @BotFather with `/deletebot`.

## 12. FAQ

**Can my friends use my bot?** No. The bot answers only you. Each friend must set up their own copy, with their own Claude plan, LinkedIn account and Telegram bot. Send them this guide.

**Does it cost money?** No, beyond your Claude plan. The bot uses your plan. There is no API bill.

**Can I use my work Claude account (Team or Enterprise)?** It works, but the account belongs to your employer. Its admins can see the usage, and using it to run your personal LinkedIn may break company policy. Use a personal Pro or Max plan if you can.

**Is my data shared?** No. It stays on your laptop. See section 1 for what goes to Claude and Telegram.

**What happens when my laptop is off?** The bot pauses. It handles your messages when the laptop is back on, within 24 hours.

**Does it work on Linux?** It probably does, but it is not promised.

**Can LinkedIn ban me?** Automation breaks LinkedIn's terms of service, so yes, it can. Keep the caps low. Do not raise them.
