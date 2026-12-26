# Lattice: Graph-Aware Agentic RAG

Upload your documents and ask questions about them. A **LangGraph.js agent** decides whether to search the documents, the knowledge graph or the web, checks what it found, writes a cited answer and then verifies that answer. Each step is streamed live to the UI.

Built with the MERN stack in plain JavaScript.

## Features

- **Agentic retrieval:** routes each question to document search, knowledge graph or web search.
- **Hybrid search:** dense embeddings plus BM25-style keyword vectors in Qdrant, merged with Reciprocal Rank Fusion.
- **Knowledge graph:** LLM-based entity and relation extraction, 2-hop traversal and an interactive graph view.
- **Self-correction:** relevance grading, query rewriting, web fallback and a grounding check on the answer.
- **Follow-up questions:** recent chat history is used to turn a follow-up into a standalone question.
- **Clickable citations:** opens the passage used, next to the original file at that page.
- **Evaluation dashboard:** compares the agent with a plain vector-RAG baseline on accuracy and response time.
- **Accounts and isolation:** JWT auth, per-user data filtering and optional rate limiting.

## How the agent works

```mermaid
flowchart LR
  Q[Question] --> C[Condense follow-up] --> R{Router}
  R --> V[Hybrid search]
  R --> G[Knowledge graph]
  R --> W[Web search]
  V --> D{Grade passages}
  G --> D
  D -->|relevant| A[Generate answer]
  D -->|nothing useful| RW[Rewrite question] --> R
  D -->|rewrites used up| W
  W --> A
  A --> K{Grounding check}
  K -->|pass or retry limit| OUT[Cited answer]
  K -->|fail| A
```

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite, Redux Toolkit, Tailwind CSS |
| Backend | Node.js, Express, Server-Sent Events |
| Agent | LangChain.js, LangGraph.js, Zod |
| Vector database | Qdrant (dense and sparse vectors, graph payloads) |
| Database | MongoDB Atlas (accounts and ingestion job state) |
| File storage | Cloudinary |
| Models | Groq (chat), Google Gemini (embeddings) |
| Optional | Tavily (web search), Upstash Redis (rate limit and embedding cache) |

## Getting started

### Requirements

Node.js 20 or newer, and accounts for MongoDB Atlas, Qdrant Cloud, Cloudinary, Groq and Google AI Studio. Tavily and Upstash are optional.

### Backend

```powershell
cd server
npm install
Copy-Item .env.example .env   # macOS/Linux: cp .env.example .env
npm run dev                   # http://localhost:5000
```

Fill in these values in `.env`: `MONGODB_URI`, `JWT_SECRET`, `QDRANT_URL`, `QDRANT_API_KEY`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `GROQ_API_KEY`, `GOOGLE_API_KEY`.

| Setting | Purpose |
|---|---|
| `QDRANT_COLLECTION_NAME` | Use a new name if an older collection has no keyword vector, then upload the documents again |
| `GROQ_CHAT_MODEL` | Writes answers (default `openai/gpt-oss-20b`) |
| `GROQ_STRUCTURED_MODEL` | Routing, grading, graph extraction and judging, e.g. `openai/gpt-oss-120b` |

To open cited PDFs, Cloudinary may need **PDF and ZIP file delivery** enabled under Settings → Security.

### Frontend

```powershell
cd client
npm install
npm run dev                   # http://localhost:5173
```

### Try it

Register, upload the PDFs from `server/test-docs` on the **Documents** page, wait for *Ready*, then ask:

- "Which cloud provider hosts NimbusFlow?"
- "Who is its CTO?" (a follow-up)

## Tests

```powershell
cd server
npm test

cd ../client
node --test
```

## Evaluation

The dataset is `server/eval/questions.json` (15 questions: factual, multi-hop and unanswerable). Upload the test documents first.

```powershell
cd server
$env:EVAL_EMAIL="you@example.com"   # macOS/Linux: export EVAL_EMAIL=you@example.com
npm run eval
```

Reports are saved in `server/eval/reports/` and shown on the **Evaluation** page. The baseline is dense-only vector search followed by generation.

If a model rate limit is reached, progress is saved in `server/eval/progress.json`. Run `npm run eval` again later to continue with the remaining questions.

Correctness is judged by an LLM, not by a human. The dashboard compares both systems only on questions where both were scored, and says when a run is incomplete. A run makes many model calls, so check your Groq daily limits first.

## Deployment

- **Backend (Render or Railway):** root `server`, build `npm install`, start `npm start`. Add the `.env` values and set `CLIENT_URL` to the frontend address. Health check: `/health`.
- **Frontend (Vercel or Netlify):** root `client`, build `npm run build`, output `dist`. Set `VITE_API_URL` to `<backend address>/api`.
- **MongoDB Atlas:** allow the backend's outbound IP.

## Project structure

```
server/src
  agent/        LangGraph state, nodes and workflow
  retrievers/   hybrid, graph and web search
  ingestion/    text extraction, chunking, graph building
  routes/       auth, documents, chat, graph, eval
client/src
  pages/        chat, documents, graph, evaluation
  components/   messages, agent trace, source viewer
  store/        Redux slices and SSE streaming
```

## Known limitations

- Scanned (image-only) PDFs are not supported, as there is no OCR.
- Ingestion runs inside the server process, so a restart during indexing leaves the document unfinished.
- Graph extraction samples up to `MAX_GRAPH_CHUNKS` (40) chunks per document.
- Graph search needs entity names to match exactly.
- Chat history is stored in the browser and is not synced between devices.