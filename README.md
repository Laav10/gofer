# Gofer

Gofer is a chat app that searches the web when an answer needs current facts and cites the pages it uses. It also remembers earlier conversations: ask whether an old recommendation still holds, and it will show the original exchange, check each option again, and say what it could not verify.

Built with TypeScript, Node, React, and SQLite. Tavily is the only external tool; conversation search happens inside the app.

## Run it

You need Node 22.16+ and [Ollama](https://ollama.com/). If Ollama is not running, start `ollama serve` in another terminal. Then:

```sh
npm install
ollama pull qwen3:8b
ollama pull nomic-embed-text
cp .env.example .env
npm run dev
```

Add `TAVILY_API_KEY` to `.env` for live web search. Open the URL Vite prints, usually <http://127.0.0.1:5173>. Without a search key, Gofer still starts and clearly reports that live search is unavailable. You can use OpenAI for answers by setting `MODEL_PROVIDER=openai` and `OPENAI_API_KEY`; local embeddings still use Ollama. Keys stay on the server, and chats stay in the ignored `data/` folder.

## Try the recheck

Run `npm run demo:decision`, then `DB_PATH=./data/demo-decision-final.sqlite npm run dev`. Open **[Fixture] Budget and region decision**. The saved recommendation is recalled after a SQLite restart and rechecked against changed fixture evidence. The `.example` citations are fixtures, not live search results.

For a live example, ask for a recommendation for a named project with a budget and region. Correct the budget, then ask whether the recommendation still fits.

## Check it

```sh
npm test
npm run build
npm run eval:blind
npm run eval:decision
```

For semantic-memory retrieval results, run `npm run eval:semantic -- --set=architecture-validation` with Ollama available. [DESIGN.md](DESIGN.md) explains the architecture, measurements, and trade-offs.
