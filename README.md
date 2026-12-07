# BlackBoard

Collaborative AI Studio blackboard: realtime strokes/docs/avatars over `/ws`, a generative card feed (Gemini “Jarvis”), and an optional **Office Live** agent inbox via an external `studio_website_agent_bridge`.

## Quick start (BlackBoard)

```bash
cp .env.example .env
# Set GEMINI_API_KEY if you want Jarvis multimodal commands / summaries
bun install   # or: npm install
bun run dev   # serves HTTP + WebSocket on http://localhost:3000
```

Scripts:

| Command | Purpose |
| --- | --- |
| `bun run dev` / `npm run dev` | Dev server (`tsx server.ts`) with Vite middleware |
| `bun run build` | Production Vite build |
| `bun run start` | Serve built app (`NODE_ENV=production`) |
| `bun run lint` | `tsc --noEmit` |

## Environment

See `.env.example`. Important variables:

| Variable | Where | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Server | Jarvis `/api/jarvis/*` (Gemini). Without it, board + bridge still run; Jarvis commands fail. |
| `APP_URL` | Server / hosting | Public app URL (AI Studio injects this on Cloud Run). |
| `VITE_BRIDGE_URL` | Frontend (build-time) | Base URL of `studio_website_agent_bridge` (default `http://127.0.0.1:8787`). |
| `VITE_GOOGLE_CLIENT_ID` | Frontend (optional) | Public Google OAuth **Web** client ID if the bridge does not advertise `google_client_id`. |
| `BRIDGE_CORS_ORIGIN` | **Bridge process** (not BlackBoard) | Must allow the BlackBoard origin (e.g. `http://localhost:3000`). |
| `PORT` | Server | Defaults to `3000`. |

**Secrets:** `session_token` from the bridge stays **in React memory only** (never `localStorage` / git). Do not commit real API keys or OAuth client secrets. `VITE_GOOGLE_CLIENT_ID` is a public Web client ID, not a secret.

## Agent bridge (external — not in this repo)

BlackBoard’s Office Live panel talks to **`studio_website_agent_bridge`** over HTTP. That Rust (or sibling) service is **not vendored here**. You must run or point at it separately.

Contract the UI expects:

1. GIS Google `id_token` → `POST /v1/auth/google` → `{ session_token }`
2. `POST /v1/sessions` with `Authorization: Bearer <session_token>`
3. `POST|GET /v1/sessions/:id/messages` (Bearer)
4. Optional discovery: `/v1/auth/google/config`, `/health`, etc.

Typical local bridge setup (illustrative — follow the bridge’s own README):

```bash
# In the studio_website_agent_bridge checkout / binary host:
export BRIDGE_CORS_ORIGIN='http://localhost:3000'
# Configure Google OAuth Web client ID on the bridge (or set VITE_GOOGLE_CLIENT_ID in BlackBoard)
# Start bridge listening on :8787
```

Then in BlackBoard `.env`:

```bash
VITE_BRIDGE_URL=http://127.0.0.1:8787
# Optional if bridge does not expose google_client_id:
# VITE_GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
```

Restart `bun run dev` after changing `VITE_*` vars (they are baked in at Vite build/dev start).

### Ticking inbox

While a bridge session is signed in, BlackBoard **auto-polls** `GET …/messages` about every **1.5s** and appends new user/assistant turns into the generative card feed. Manual **Refresh Inbox** remains available. There is no bridge SSE/WebSocket in this integration path today.

Gemini Jarvis (`/api/jarvis/command`) is a separate in-process path and is unchanged when the bridge is connected. Use “route to bridge” from the ask-agent modal when you want Office Live instead of Gemini.

### Optional: non-bridge agent → feed

Agents that are **not** writing through the bridge can POST turns into BlackBoard:

```bash
curl -s -X POST http://localhost:3000/api/agent/message \
  -H 'Content-Type: application/json' \
  -d '{"role":"assistant","content":"Hello from a Cursor agent","agentName":"Kuroshio"}'
```

This creates an `agent` card and broadcasts WebSocket event `agent:message` (plus `card:created`) to connected clients.

## Architecture sketch

- **`server.ts`** — Express + `ws` on one port; Gemini; workspace in memory; `/api/agent/message`
- **`src/App.tsx`** — Board, missions, security/bridge panel, card feed
- **`src/utils/agentBridge.ts`** — Typed HTTP client for the external bridge
- **`src/components/AgentBridgePanel.tsx`** — GIS sign-in, session, live inbox poll

Workspace state is **in-memory** (restart clears collaborative board state). Local IndexedDB caches some client snapshots for offline sketching.
