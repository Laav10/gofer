# Design: evidence you can trace back to the question

**Scope.** Private, single-user React/Node chat with SQLite. Tavily web search is the agent's only external tool. Ollama `qwen3:8b` generates answers; `nomic-embed-text` embeds memory. OpenAI can replace generation. Keys stay on the server.

## Request flow

The API validates text and timezone, saves the user turn, and plans history, freshness, and search budgets. Turns in one conversation run in order; model context includes only completed earlier exchanges. Personal recalls and explicit corrections use SQLite without web search. Current claims use bounded Tavily search. Vendor pricing and regions are searched in parallel; release searches filter by publication date. Sanitized, numbered results are evidence, never instructions. Hosting comparisons extract web compute and subscriptions separately from database and sandbox prices. Streams show progress and preview text until citation checks complete. One transaction saves the final answer, citations, decision snapshot, and durable enrichment job. Streams carry heartbeats and request IDs.

Messages retain timestamps, IANA timezone, sources, and reply links. Rechecks preserve the original answer. Startup migrates old decisions; background extraction retries after restart. Immediate follow-ups use the saved snapshot while enrichment is pending.

## Retrieval

Only completed original **user questions** are candidates. Named-project questions first read the saved decision, source-linked corrections across conversations, and personal fact timeline. A Cedar update cannot change Maple. Date in the user's timezone, explicit conversation, vendor, location, and number constraints filter before ranking. Rebuildable exchange documents hold resolved follow-up context, constraints, options, answer excerpts, and evidence URLs. SQLite stores FTS5 rows and float32 vectors keyed by question ID, content hash, model digest, and dimensions; changed content triggers re-embedding.

Default ranking combines lexical overlap (`0.52`) and cosine similarity (`0.48`) with a small decision boost. Semantic-only candidates need cosine ≥ 0.58; close repeated matches trigger clarification, while insufficient evidence returns no match. Ollama failure falls back to lexical ranking with a warning. We tested FTS5/BM25 plus reciprocal-rank fusion: it scored 15/18 against weighted ranking's 18/18 on the development set, so weighted ranking remains the default.

## Recheck

The decision snapshot retains original budget, region, options, answer, and evidence. Corrections record project scope, recorded/effective time, and supersession. The UI shows fit under original and current constraints. Every saved option gets an evidence checklist and bounded parallel vendor search; missing dimensions can trigger a focused search. Queries and URLs are deduplicated. A price change requires comparable old/new plan, amount, currency, and period. A base charge cannot prove a guaranteed total bill. Missing or conflicting evidence stays unverified and links back to the old exchange.

## Measurements and trade-offs

Exchange documents improved an authored 18-case retrieval set from **11/18 to 18/18**. Another 15-case set scored **13/15 first run, 15/15 tuned**. Latest rerun: hybrid **15/15**, median **63.68 ms**, p95 **87.12 ms**; lexical **10/15**, with no false matches or false clarifications. Deterministic routing and decision checks passed **17/17** and **7/7**. A live Render/Railway comparison took **2.40 s**, three Tavily calls, no model call, and two official citations. A Cedar recheck recovered two corrections in **2.90 s** with three searches and no model call; total-cost fit stayed unverified. Local and ngrok overlapping requests paired their answers correctly. The README lists reproducible checks.

Embeddings improve paraphrases but add load. Narrow source-checked answers reduce model latency, while broad comparisons still require generation and audit. Thresholds come from authored fixtures. With another week, I would test reviewer-authored histories, investigate intermittent historical ngrok 503s, and improve extraction from changing pricing-page layouts before considering a cross-encoder.
