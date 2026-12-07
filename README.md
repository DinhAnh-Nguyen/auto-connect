# auto-connect

Say a name, and Claude connects with that person for you.

> "Connect with Jane Doe, PM at Shopify, met at the Calgary tech meetup."

An iOS Shortcut sends the request to a small server. The server runs **Claude Code** in headless mode (`claude -p`) with a **Playwright** browser. Claude finds the right person, sends the LinkedIn connection request, and returns their details so the Shortcut can save the contact.

This is a personal fun project, built for one person per server. It's free to run if you have Claude Pro and use a free cloud VM.

## How it works

```
iPhone Shortcut ──HTTPS + token──▶ server (Oracle free VM)
                                     └─ claude -p  (Pro login)
                                          ├─ web search → find the profile
                                          └─ Playwright MCP → LinkedIn "Connect"
                ◀── JSON {name, title, url, status} ──
Shortcut saves the contact and shows "✅ Connected"
```

## Status

Pre-build. See `docs/spec.md` and `docs/tickets/`.

## Handing it to someone else

1. They create their own VM.
2. They run `scripts/setup.sh` and log in to their own Claude and LinkedIn accounts.
3. They install the Shortcut and enter their server URL and token.

`scripts/reset.sh` wipes all logins and the log of people you've met.

## ⚠️ Heads-up

Automating LinkedIn is against LinkedIn's terms of service. Keep the volume low (the defaults cap it at a few connection requests a day). The app stops and sends you the profile link whenever LinkedIn shows a verification check.
