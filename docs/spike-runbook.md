# T2 spike runbook

Goal: by hand, prove that `claude -p` + Playwright MCP on the VM can **resolve** one real person and **act** (send one connection request). Record everything in `docs/spike-notes.md`.

Rules for the spike:
- **One** real person you actually met. One connect, max. No retries on the same profile.
- On any checkpoint or captcha: stop, screenshot, write it down, wait 24 h.
- Time each phase (`time` prefix).
- Where a step says *verify*, the flag or behavior is not confirmed. Discovering the right answer is part of the spike, and it goes in the notes.

## 0. VM baseline
```bash
ssh <your-vm>
uname -m                      # aarch64 (Ampere A1) or x86_64; affects step 3
cat /etc/os-release | head -2
free -h; df -h /
```

## 1. Node 22
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v                        # expect v22.x
```

## 2. Claude Code, logged in with Pro
```bash
sudo npm i -g @anthropic-ai/claude-code
claude                         # interactive once: /login, pick the Claude Pro account. On a headless box it prints a URL; open it on your laptop and paste the code back.
claude -p "say ok" --output-format json | head -c 300   # expect a JSON result object
```
Note in spike-notes: does the login survive logout/reboot? Where are credentials stored (`ls ~/.claude`)? Never paste their contents.

## 3. Browser + Playwright MCP
```bash
npx -y playwright install --with-deps chromium
npx -y @playwright/mcp@latest --help | head -40     # verify flag names: --user-data-dir, --headless, --browser
```
Google Chrome has no linux/arm64 build. On aarch64, *verify* which `--browser` value uses Playwright's bundled Chromium.

Register it for Claude, with a persistent profile:
```bash
mkdir -p ~/auto-connect/.browser-profile
claude mcp add playwright -- npx -y @playwright/mcp@latest \
  --user-data-dir ~/auto-connect/.browser-profile --headless   # plus --browser <value> per --help
claude mcp list                # expect playwright: connected
```

## 4. One-time LinkedIn login (headed, via VNC over SSH)
The profile needs a human login once. You need a visible browser on the VM:
```bash
sudo apt-get install -y xvfb x11vnc
Xvfb :99 -screen 0 1280x800x24 & export DISPLAY=:99
x11vnc -display :99 -localhost -nopw -once &
# On your laptop: ssh -L 5900:localhost:5900 <your-vm>, then open a VNC viewer on localhost:5900
npx -y playwright open --user-data-dir ~/auto-connect/.browser-profile https://www.linkedin.com/login   # verify: may need a small script with launchPersistentContext instead
```
Log in by hand and complete any 2FA. Close the browser, then kill x11vnc and Xvfb.
Check that it persisted (headless, no clicks):
```bash
claude -p "Use the playwright browser to open https://www.linkedin.com/feed/ and tell me only whether I am logged in (yes/no) and the page title." \
  --allowedTools "mcp__playwright__*" --output-format json
```

## 5. Resolve (no browser actions)
```bash
time claude -p "Find the LinkedIn profile of: <QUERY, e.g. 'Jane Doe, PM at Shopify, met at Toronto JS meetup'>. Use web search. Return JSON: {candidates:[{name,title,company,linkedinUrl,evidence}]} with up to 3 candidates. Do not open LinkedIn." \
  --allowedTools "WebSearch" --output-format json > resolve.json
```
Note: did the right person come first? How many candidates? Tokens/time (in the JSON `usage`/`duration_ms`)?

## 6. Act (the single real connect)
Wait a random 20–90 s first (`sleep $((RANDOM % 71 + 20))`).
```bash
time claude -p "Using the playwright browser: open <LINKEDIN_URL>. If you see any verification, captcha or security page, stop immediately and reply CHECKPOINT. If already connected or pending, reply that and stop. Otherwise click Connect (it may be under 'More'), choose 'Send without a note', and reply with the final button state. Take a screenshot at the end." \
  --allowedTools "mcp__playwright__*" --output-format json > act.json
```
Check by hand on your phone that the invite shows under My Network → Sent.

## 7. Bring back
Paste into the chat, or fill in `docs/spike-notes.md`. Trim the JSON to the `result`, `duration_ms` and `usage` fields, and leave out anything from `~/.claude`.
