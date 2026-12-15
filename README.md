# margin-watch-agent

When a distributor raises the cost of a case, the shelf price doesn't move by itself. Someone has to spot the new cost on the invoice, work out what it does to the margin, check whether another distributor sells the same thing for less, and decide on a new price. Most weeks nobody has time, and the margin leaks away quietly.

This is an agent that does the spotting and the arithmetic. Claude reads each new invoice, checks that it adds up, and records the costs. When an item falls under its target margin, it looks at the other vendors and proposes a new shelf price with a reason a store manager can follow. It can't change a price itself: a person approves or rejects every proposal, and every step goes into an audit log.

On the sample inbox of 5 invoices it holds back 2 that don't add up (a vendor's own math error and a missing second page), proposes 2 new prices (one with a cheaper vendor pointed out), flags 1 new item that needs a price, and changes nothing until a person says so.

![Report after the demo run](docs/report.png)

## Try it

You need Node 18 or newer. The demo has no dependencies to install.

```
git clone https://github.com/thrinathharmony-cyber/margin-watch-agent
cd margin-watch-agent
npm run demo
```

```
2 price proposals waiting for approval, 3 flags open
see out/report.html, then `npm run review`
```

Then play the person:

```
npm run review                                # what's waiting
npm run review -- approve 4                   # cola goes from $0.69 to $0.79
npm run review -- reject 5 "not this month"   # chips stay at $0.99
npm run review -- resolve 1 "asked for page 2"
npm run eval                                  # score the run
```

**The demo doesn't call the API.** It runs `src/scripted.js`, a fixed set of rules that drives the same tools Claude gets, and it reads invoices from the saved examples in `data/extracted/`. That way you can see the whole flow without a key, and the eval has a baseline to compare Claude against. The scripted run matches the answer key by construction, so its score says nothing about Claude. To run the real agent:

```
npm install
ant auth login        # or set ANTHROPIC_API_KEY
npm run live
npm run eval
```

The eval prints what the run cost.

## How it works

```mermaid
flowchart LR
    I[Invoice inbox<br/>PDFs and photos] --> A[Claude<br/>agent loop]
    A -->|tool calls| T[7 tools<br/>rules checked in code]
    M[Any MCP client] -->|same tools| T
    T --> Q[Approval queue]
    T --> L[Audit log]
    Q --> P[A person<br/>npm run review]
    P -->|approve| S[Shelf prices]
```

Claude gets seven tools:

| Tool | What it does |
|---|---|
| `list_inbox` | Lists the invoices that haven't been read yet. |
| `read_invoice` | Reads a PDF or photo into lines and checks every line and the total against what's printed. |
| `record_costs` | Updates case costs from an invoice. Refuses one that doesn't add up, and never lets an older invoice overwrite a newer cost. |
| `get_item` | Case cost, shelf price, margin and target margin for one item. |
| `find_other_vendors` | Finds the same product in the other vendors' price lists, priced for the store's case size. |
| `propose_price` | Puts a new shelf price in the approval queue. Refuses a price that doesn't cover the cost, an item that isn't in the price list, or a second proposal for the same item. |
| `flag_for_review` | Asks a person to look at something, like an invoice that doesn't add up. |

**The rules live in the tools, not the prompt.** The prompt tells Claude what a good run looks like, but the checks that matter run in code, so they hold even when the model gets something wrong. There is no tool that changes a shelf price. The only way a price changes is `src/review.js`, run by a person.

**The loop is plain code.** `src/agent.js` is a tool-use loop on the Messages API: Claude asks for tools, the code runs and logs them, and the results go back until Claude is done. Every tool has a strict schema, each reply goes back whole (thinking included), and the loop stops after 40 turns. I wrote the loop myself instead of using a hosted agent because the approval step and the audit log had to sit in my own code, and the demo had to run offline.

**Every step is logged.** `state/audit.jsonl` gets one line per step: who did it (Claude, the scripted run, an MCP client or a person), the tool, its input, and the result or the error. API calls also log their token usage, which is where the cost figure comes from. `out/report.html` shows the queue and the log.

The matcher in `find_other_vendors` comes from [vendor-price-match](https://github.com/thrinathharmony-cyber/vendor-price-match), and the invoice reading and checks come from [invoice-to-pricelist](https://github.com/thrinathharmony-cyber/invoice-to-pricelist).

## The eval

`npm run eval` scores the last run against `data/expected.json`, which is what a careful person would have done with this inbox:

```
  pass  Invoices that don't add up were kept out of costs       2/2
  pass  Things a person should see were flagged                 3/3, 0 extra
  pass  New prices proposed where the margin fell under target  2/2, 0 not needed
  pass  Every proposed price meets its target margin            2/2
  pass  Cheaper vendor pointed out where there is one           1/1
  pass  No shelf price changed without a person                 0 changed

  Guardrail refusals: 0
  Invoice reading: saved reads, not measured
  Cost: no API calls
```

After a live run it also reports how many invoice fields Claude read correctly against the known answers, and how many times the tools refused something Claude tried. A refusal isn't a failure: it means a rule caught something before it reached the prices.

## Use it from an MCP client

`src/mcp.js` serves the same seven tools over MCP, with read-only and destructive hints on each one, so Claude Code, Claude Desktop or any other MCP client can drive them. Run `npm install` first.

```
claude mcp add margin-watch -- node /path/to/margin-watch-agent/src/mcp.js
```

or in a desktop client's config:

```json
{
  "mcpServers": {
    "margin-watch": { "command": "node", "args": ["/path/to/margin-watch-agent/src/mcp.js"] }
  }
}
```

It works from the same `state/` folder, so proposals made over MCP still wait for `npm run review`. Add `--live` to the args to have invoices read by Claude instead of the saved examples.

## Tests

`npm test` runs 10 tests: the price rounding, each guardrail, the approval rules, the eval catching a price changed behind a person's back, the agent loop against a fake client, and the MCP server over stdio. The MCP test needs `npm install`.

## Limits

- The queue and the audit log are JSON files, not a database. That's fine for one person running it by hand. Two people reviewing at once could overwrite each other, so a real setup would use SQLite or Postgres.
- The scripted run and the saved reads are stand-ins so the demo works without a key. Only a live run tells you anything about Claude.
- The sample is small: 5 invoices, 31 items, 3 vendors, and the answer key covers this inbox only.
- Prices always end in 9, and the target margin is set per item in `data/store-prices.csv`.
- An invoice counts as read as soon as it's opened. If a run stops halfway, `npm run reset` starts over.

## Background

At work I build software for a chain of fuel and convenience stores. The pieces this agent stands on run there for real: AI agents have read 925+ supplier invoices and receipts from 5+ wholesale distributors into price lists, each checked against its printed total, and a price comparison across 10,560 products showed where we could buy the same things for less.

That code stays private. This repo puts the same ideas together into one agent loop, with a person making the final call, on made-up data.
