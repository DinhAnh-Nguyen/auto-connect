# 0014: The chat bot replies like a person and asks follow-up questions

**Status:** accepted · **Door:** two-way

**Context:** A chat request got back only "Queued (#3)", then silence until the result. When nobody was found, the bot asked the owner to send a brand-new request. Invites always went out without a note unless the first message happened to include one.

**Decision:**
- **Instant reply.** It names the person and gives an ETA, for example "On it! Looking for Kevin Tran now. I'll be back in about a minute." The ETA adds about 1.5 min for each request ahead in the queue. Simple text rules guess the name: no Claude call, so no delay and no usage. If the rules can't find a name, the reply says "them".
- **Follow-up questions.** The bot asks in two cases:
  - Nobody confident was found: it asks for the person's company, school or where you met.
  - A match was found and no note is set yet: it asks for a note, with a "Send without note" button.

  For 30 minutes after a question, the owner's next message answers it, unless the message starts like a new request ("connect me with…", "add…", "find…").
- **API jobs** default to an empty note, so they are never asked for one.
- **New status:** `needs_note`. An empty note (`""`) means "send without a note". A null note means "not asked yet".

**Consequences:** Each chat invite now waits for the owner's answer to the note question, so the "request sent" reply comes after that answer, not about 90 s after the first message. The safety rails don't change: the cap and the "already met" check run before the note question, and the delay and the checkpoint stop run before the click. To remove the note step, have `act` treat a null note as `""`.

**Update: drafted notes.** The note question also offers **Draft one for me**. It runs one `claude -p` call with no tools on the Pro login. The prompt is limited to what the request says about how we met, and the result is cut to 200 characters, LinkedIn's limit for free accounts. The draft is shown with **Send this** and **Send without note** buttons. It is sent only after the owner taps **Send this**; replying with text replaces it.

**Update: every note is confirmed.** A typed reply to the note question is no longer sent as it is. Plain text is shown back as "I'll send this note" with **Send this**, **Draft again** and **Send without note** buttons. A reply that reads as an edit ("instead, just say…", "make it shorter") goes to Claude as an instruction, and the new draft is shown for approval. Notes over 200 characters are refused. Act is told to type the approved note exactly, between `<note>` tags. Reason: in job 4 the owner's edit instruction was passed to Act as the note itself, and only Act's own interpretation kept the instruction words out of the invite.
