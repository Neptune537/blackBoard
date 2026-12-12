# BlackBoard — Holographic Mission Control, Collaborative Board & Live Agent Feed

BlackBoard is a full-stack multi-project ticketing, collaborative sketching, 3D spatial studio, and live agent mission-control workspace. It implements a built-in same-origin `studio_website_agent_bridge` (`/v1/*`) alongside full compatibility with an external Rust `studio_website_agent_bridge` (`:8787`) and Office Live (`:8899`).

---

## Architecture

```
Browser HUD (React + Vite + Three.js + IndexedDB offline queue)
   │
   ├── WebSocket (/ws)          ── Real-time strokes, docs, 3D avatars, tickets, gates
   ├── SSE (/api/feed/stream)   ── Live ticking feed, agent turns, missions & telemetry
   └── Bridge Client (/v1/*)    ── Built-in Same-Origin OR External Rust Bridge (:8787)
         ├── POST /v1/auth/google              (Google GIS id_token -> Bearer session_token)
         ├── POST /v1/auth/claim-operator      (First-run scrypt operator/adapter setup)
         ├── POST /v1/auth/token               (Operator / AGENT_INGEST_TOKEN -> session_token)
         ├── POST /v1/sessions                 (Create persisted agent session)
         ├── GET|POST /v1/sessions/:id/messages (Live auto-polled inbox)
         ├── POST /v1/sessions/:id/stream-ticket + GET /v1/sessions/:id/stream (Live SSE)
         └── POST /v1/ingest/turn              (Cursor / Cloud / CI real agent turn SoT)
               │
               └── Disk Persistence (./data/blackboard-state.json, atomic write + rename)
```

---

## Quick Start (Local Development)

```bash
npm install
cp .env.example .env
npm run dev
```

Open `http://localhost:3000`. The built-in `/v1/*` bridge, `/api/feed/stream` SSE ticker, `/ws` WebSocket hub, and `./data/blackboard-state.json` persistence all run automatically on port `3000`.

---

## 1. Google OAuth / GIS Sign-In Setup

1. In **Google Cloud Console → APIs & Services → Credentials**, create an **OAuth 2.0 Web Client ID**.
2. Add your exact BlackBoard origin to **Authorized JavaScript origins**:
   - Local dev: `http://localhost:3000` (and `http://localhost:5173` if running standalone Vite)
   - Hosted Cloud Run / remote URL: e.g. `https://<your-service>.run.app` (use the **Copy Origin** button inside the **Google Sign-In** modal).
3. Configure environment variables (or paste the public Client ID once inside the **Google Sign-In** modal):
   - `GOOGLE_CLIENT_ID="1234567890-abc.apps.googleusercontent.com"` (verified server-side on `POST /v1/auth/google`)
   - `VITE_GOOGLE_CLIENT_ID="1234567890-abc.apps.googleusercontent.com"` (public browser GIS button)
   - Never place any OAuth Client Secret in `VITE_*` variables.
4. Click **Sign in with Google** in the top bar (or HUD Core). That is the **only** user handshake — BlackBoard auto-creates a session with default agent **Levi**. There is no pair-token paste field on this path.

---

## 2. Office Live chat (Google-only) via `studio_website_agent_bridge`

**Local happy path:** Open BlackBoard → **Sign in with Google** → chat **Levi**. On loopback, BlackBoard defaults to the local Office bridge (`http://127.0.0.1:8787`). Office + bridge auto-bind (durable token file / loopback auto-pair); end users never mint or paste a pair token.

Operator / launcher (not the end user):

1. Keep **Office Live** running (launcher/systemd). It mints a durable local pair file for the bridge.
2. Start `studio_website_agent_bridge` allowing your BlackBoard origin:
   ```bash
   export GOOGLE_CLIENT_ID='….apps.googleusercontent.com'
   export GOOGLE_REDIRECT_URI='http://127.0.0.1:8787/v1/auth/google/callback'
   export BRIDGE_CORS_ORIGINS='http://localhost:3000'
   # No KUROSHIO_PAIR_TOKEN needed on the same host — bridge auto-pairs after Google GIS.
   cargo run --release
   ```
3. Once a session is open, BlackBoard's **Auto-Tick Engine** polls `GET /v1/sessions/:id/messages` and streams replies into the **Live Ticking Agent & Project Feed**.

### Remote fallback (QR / deep link only)
If BlackBoard cannot reach a local bridge (phone off-LAN, hosted UI): open a host **QR** or `blackboard://pair?bridge=…` / `?bridge=` deep link once, then Sign in with Google the same way — still no manual token paste. Hosted Cloud Run can also use the built-in same-origin `/v1` bridge or an HTTPS-tunneled Rust bridge via `VITE_BRIDGE_URL`.

### Office Live (:8899) — game parity (operator)
BlackBoard can call Carousel Office the same way the game does (`workforce`, `herdr` presence, Levi/Focus/PTT `agent-inbox/respond`, wall PNGs, TLS probe, Holodeck SSE). User handshake stays **Google GIS**; there is no pair-token paste field.

Operator knobs (optional; soft-fail when unset):

| Env | Role |
| --- | --- |
| `KUROSHIO_OFFICE_URL` | Office base (default `http://127.0.0.1:8899`) |
| `KUROSHIO_PAIR_TOKEN` / `KUROSHIO_PAIR_TOKEN_FILE` | Loopback auto-pair (`kuroshio-pair-v1:…`) — also `~/.cache/kuroshio/pair_token.txt` |
| `KUROSHIO_HOLODECK_OFFICE_SYNC=0` | Disable `/api/herdr/stream` feed bridge |

BB proxies: `GET /api/office/status`, `POST /api/office/{levi,focus,ptt}`, walls at `/api/office/walls/{planning,ideas}.png`.

---

## 3. Pushing Real Cursor / Cloud Agent Turns (Source of Truth)

To stream real Cursor, Claude Code, GitHub Actions, or local workstation agent turns directly into BlackBoard's inbox, ticket comments, Mission Control, and live HUD telemetry:

### Set up an Ingest Token
- **Production / Secrets:** Set `AGENT_INGEST_TOKEN` in your server environment / Secrets panel.
- **First-run Preview:** Open the **Security** tab and claim an operator passcode in the **First-Run Operator / Adapter Token Setup** card (stored only as a salted `scrypt` hash on the server).

### Push a Single Turn via the Built-in Adapter
```bash
node scripts/agent-turn-adapter.mjs \
  --url http://localhost:3000 \
  --token "$AGENT_INGEST_TOKEN" \
  --source cursor-agent \
  --agent "Cursor Composer" \
  --ticket ROBO-101 \
  --message "Clamped STM32 PID duty cycle to ±85% and verified 20 unit tests." \
  --progress 90 \
  --status running
```

### Tail a Live JSONL Agent Transcript (`--watch`)
Any Cursor hook or background runner appending JSON lines (`{"content":"...","ticket_key":"ROBO-101","mission":{"status":"running","progress":65}}`) can stream continuously:
```bash
node scripts/agent-turn-adapter.mjs \
  --url https://your-blackboard-host.run.app \
  --token "$AGENT_INGEST_TOKEN" \
  --watch ./cursor-turns.jsonl
```

### Direct HTTP (`curl`)
```bash
curl -X POST http://localhost:3000/v1/ingest/turn \
  -H "Authorization: Bearer $AGENT_INGEST_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "source": "cursor-agent",
    "agent_name": "Cursor Composer",
    "ticket_key": "ROBO-101",
    "content": "Refactored firmware PID clamp; all tests green.",
    "mission": {
      "id": "cursor-robo-101",
      "name": "Cursor Composer",
      "task": "Verifying STM32 PID clamp",
      "status": "completed",
      "progress": 100
    }
  }'
```

On **Mission Control**, real pushed runs appear with a `LIVE · <source>` badge alongside optional `DEMO SEED` examples (click **Clear Demo Seeds** to show strictly live runs).

---

## 4. Persistence & Ops

- Workspace tickets, projects, live feed events, strokes, documents, permission gates, hash-chained audit logs, and built-in bridge sessions are atomically persisted to `${DATA_DIR}/blackboard-state.json` (default `./data/blackboard-state.json`).
- Mount a persistent volume to `DATA_DIR` in containerized deployments to retain state across restarts.
- No Bearer tokens or plaintext passcodes are ever written to disk or `localStorage`.

---

## 5. Verification & Tests

```bash
# Run all unit tests
npx --yes tsx --test src/utils/*.test.ts

# Type-check & production build
npm run lint
npm run build
```
