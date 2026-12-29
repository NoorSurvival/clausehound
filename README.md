# ClauseHound 🔎

**The agent that sniffs out the clauses that cost you money — so deadlines never ambush you.**

A personal agent for Fly.io Hack-mas 2026 (built 26 Dec 2026 – 1 Jan 2027),
living on a Fly.io Sprite. It watches the **Box** folder everyone ignores —
contracts, invoices, renewal notices, receipts, screenshots, voice-note
transcripts — remembers every obligation hiding inside (auto-renewals,
cancel-by windows, amounts due, deadlines, promises), briefs you proactively,
answers questions with the exact source line quoted, and writes an action
pack back into Box.

**$0.05 a request.** Scan 5¢ · ask 5¢ · action pack 25¢. No subscription —
one missed cancel window costs more than 2,000 asks. Every visitor gets
their own session: balance starts at $0.00 (nobody deposited anything) with
20 clearly-labelled free trial requests, then $0.05/request. Landing is an
empty state — connect Box or explicitly try sample data, which is labelled
SAMPLE everywhere and never presented as your history.

Live: https://paper-trail-b63nd.sprites.app
*(Sprite keeps its original `paper-trail` id — ClauseHound is the product name;
renaming is one config line, `AGENT_NAME`, and never breaks the Box loop.)*

## What makes it an agent, not a scanner

- **Watcher** — rescans Box every 5 minutes, diffs against memory, flags new
  and escalating obligations (`/api/status`).
- **Memory** — every obligation remembered with its evidence line; briefings
  lead with overdue items, the next 7 days, closing cancel windows, and the
  money landing in the next 30 days.
- **Conversation** — ask "what renews in January?", "what can I still
  cancel?", "how much is due in total?" Answers cite the document and quote
  the line. It only answers from your archive — no invented deadlines.
- **Action** — one click writes the action pack back into Box.
- **Meter** — per-request pricing shown on every answer.

## Why Box is load-bearing

- Source documents are listed/downloaded from Box (`GET /2.0/folders/0/items`,
  `GET /2.0/files/:id/content`); the action pack is uploaded back
  (`POST upload/files/content`).
- Every call goes through the **Sprites connector gateway**
  (`GET https://api.sprites.dev/v1/gateway/list` for discovery). No
  `Authorization` header, Box token never enters the Sprite — `/connected`
  on the live Sprite proves it: connector discovered, zero token-like env keys.
- Verified live 27 Dec 2026: Box granted (root_readwrite), timeline source
  `box`, 6 documents, 14 obligations, action pack uploaded (HTTP 201).
- No Box? Clearly-labelled synthetic demo documents in `demo/` keep it
  demoable with zero personal data. UI/API always state the source.

## Run

```sh
npm test    # 4 tests, zero dependencies, Node ≥ 20
npm start   # http://localhost:8080
```

Endpoints: `/` agent UI · `/api/timeline` · `POST /api/ask` ·
`POST /api/action-pack` · `/api/status` (watcher + memory + meter) ·
`/connected` · `/health`

## Design notes

Extraction is deterministic (dates, amounts, obligation cues, evidence kept)
so ClauseHound works with no model credits and every claim traces to its line.
A model connector can layer on for summarising; nothing depends on it.
Code: `src/agent.mjs` (conversation/memory/watcher/meter),
`src/extract.mjs` (obligations), `src/box.mjs` (gateway), `src/server.mjs`.

## Judge gate

No ship without `npm run judge` passing: stranger journeys (first visit, upload, paste, sample, chat, balance integrity, session isolation, money consistency, cards, mobile screenshot, live Box) scored 0–10 with pass/fail gates. Latest report: JUDGE.md.
