# Tickets (draft — refine with Claude in the first session)

1. **T1: Scaffold.** TS strict, eslint, vitest, `npm run check`, GitHub Actions CI.
2. **T2: Manual spike.** On the VM, `claude -p` + Playwright MCP connects with one real person by hand. Write down what worked.
3. **T3: Resolve prompt + output schema.** Validate the JSON with zod and test it against fixtures.
4. **T4: `POST /connect` endpoint.** Auth token, cap, delay, calls the runner, maps statuses.
5. **T5: Met log.** Persist every request.
6. **T6: `setup.sh` / `reset.sh` + HTTPS.** Make handing it to someone else take about 15 minutes.
7. **T7: iOS Shortcut.** Capture the query, call the endpoint, save the contact, show the result. Write the build steps in `shortcut/README.md`.
8. **T8: Confirm flow.** Handle `needs_confirmation` by having the Shortcut pick a candidate and call again.
