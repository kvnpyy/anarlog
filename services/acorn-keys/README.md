# acorn-keys

Cloudflare Worker that holds Acorn's third-party API keys so the desktop app no
longer ships them. The app talks to this Worker for hosted Claude, hosted
Deepgram transcription, share-invite email, Pro invite redemption, and the
Google Calendar token exchange. Users who bring their own keys never touch it.

```
desktop app ──(install token)──▶ keys.useacorn.app ──(real key)──▶ Anthropic / Deepgram / Resend / Google
```

## Routes

| Route                                   | Purpose                                                  |
| --------------------------------------- | -------------------------------------------------------- |
| `POST /v1/installs`                     | Register an install, returns `{ install_id, token }`     |
| `GET /v1/me`                            | Pro status and usage for the calling install             |
| `POST /v1/llm/anthropic/v1/messages`    | Anthropic Messages proxy (JSON and SSE streaming)        |
| `GET /v1/stt/deepgram/listen` (WS)      | Deepgram live websocket bridge                           |
| `POST /v1/stt/deepgram/listen`          | Deepgram pre-recorded upload                             |
| `POST /v1/pro/invites/redeem`           | One-time Pro invite codes                                |
| `POST /v1/share/register`, `/invites`   | Share codes and invite emails                            |
| `POST /v1/share/verify/request|confirm` | Work-email OTP for share redemption                      |
| `GET /v1/share/status`                  | Share progress                                           |
| `POST /v1/google/token`                 | Google OAuth code exchange / refresh (adds client secret) |
| `POST /v1/telemetry/heartbeat`          | Install heartbeat (version/platform; updates `installs.last_seen`) |
| `POST /v1/telemetry/events`             | Batch privacy-safe product analytics for one install     |
| `GET /v1/telemetry/summary`             | Operator metrics (`Authorization: Bearer $ANALYTICS_ADMIN_TOKEN`) |
| `GET /healthz`                          | Liveness                                                 |

Everything except `/healthz`, `/v1/installs`, and `/v1/telemetry/summary` needs
`Authorization: Bearer <install token>` (Deepgram-style `Token <install token>`
also works so the existing STT client can be pointed here unchanged).

## Install tokens

An install token is `acn1.<install_id>.<HMAC-SHA256(INSTALL_TOKEN_SECRET, install_id)>`.
The Worker verifies it without a database lookup. The app stores it in its data
directory and re-registers automatically if the Worker answers `invalid_token`.

- Anyone can register, so this is not proof of a paying user. It gives every
  install its own budget and lets abuse be blocked per install.
- New registrations are limited per client network (IPv4 address or IPv6 /64)
  and globally per day, so minting thousands of fresh budgets is slow, and the
  global spend caps bound the total cost regardless.
- Block an install: `wrangler kv key put --binding REVOKED <install_id> "reason" --remote`.
- Rotating `INSTALL_TOKEN_SECRET` invalidates every token. Apps re-register on
  their own, but every install starts a fresh budget and loses its server-side
  Pro status, so rotate only for a leak.

## Limits

Defaults are in `wrangler.jsonc` (`vars.LIMITS`) and `src/config.ts`. Spend is
in micro-USD (1,000,000 = $1); transcription is in Deepgram-billed seconds
(stereo mic + system audio counts twice).

| Budget                      | Free install     | Pro install       | Everyone (global) |
| --------------------------- | ---------------- | ----------------- | ----------------- |
| Claude spend / day          | $1               | $3                | $100              |
| Claude spend / month        | $10              | $30               |                   |
| Claude requests             | 20/min, 300/hour | same              |                   |
| Transcription / day         | 4 h              | 8 h               | 200 h             |
| Transcription / month       | 40 h             | 80 h              |                   |
| STT connections / hour      | 60               | same              |                   |
| Emails / day                | 15               | same              | 90                |
| Invite redeem attempts      | 10/hour          | same              |                   |
| Google token calls          | 60/hour          | same              |                   |
| New installs per network    | 10/day           |                   | 5000/day          |

Minute and hour limits answer `429` with `Retry-After`; daily and monthly caps
answer `402 quota_exceeded` so clients stop instead of retrying. Messages tell
the user to try later or add their own key.

"Pro" here means Pro the server knows about: a redeemed invite code or a share
grant made through this Worker. Pro that was only set locally in the app (the
LinkedIn grant, older invite redemptions) gets free-tier caps.

Callers are restricted to:

- **Claude**: `claude-haiku-4-5` and `claude-sonnet-5-5`, `max_tokens` ≤ 8192,
  no Anthropic server tools, MCP, containers, priority tier, or 1M-context betas.
- **Deepgram**: Nova models; query parameters are rebuilt from an allowlist
  (no `callback`, no paid add-ons).
- **Email**: only the two built-in templates (share invite, share OTP), only to
  the recipients of that flow, at most 5 invites per request.
- **Google**: only `authorization_code` with PKCE and a loopback redirect, or
  `refresh_token`.

## Deploy

All commands run from `services/acorn-keys`.

```bash
pnpm install

# One-time resources. Paste the printed ids into wrangler.jsonc.
pnpm exec wrangler d1 create acorn-keys
pnpm exec wrangler kv namespace create REVOKED

# Secrets (each prompts for the value; never commit them).
openssl rand -base64 48 | pnpm exec wrangler secret put INSTALL_TOKEN_SECRET
pnpm exec wrangler secret put ANTHROPIC_API_KEY     # new Anthropic key
pnpm exec wrangler secret put DEEPGRAM_API_KEY      # new Deepgram key
pnpm exec wrangler secret put RESEND_API_KEY        # new Resend key (sending access only)
pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET  # client secret for the Desktop OAuth client

# Schema and the invite codes that shipped in the app.
pnpm exec wrangler d1 migrations apply acorn-keys --remote

pnpm exec wrangler deploy
curl https://keys.useacorn.app/healthz
```

The custom domain `keys.useacorn.app` needs the `useacorn.app` zone on the same
Cloudflare account. Use `workers_dev` (`acorn-keys.<account>.workers.dev`) for a
dry run first; point a local app build at it with
`ACORN_KEYSERVER_URL=https://acorn-keys.<account>.workers.dev`.

Watch logs with `pnpm exec wrangler tail`. Limits can be changed by editing
`vars.LIMITS` and redeploying.

## Pro invite codes

Codes are stored as the SHA-256 of the normalized code (uppercase, letters and
digits only), the same hash the app used before. To add one:

```bash
HASH=$(printf '%s' 'ACORNNEWCODE2027' | shasum -a 256 | cut -d' ' -f1)
pnpm exec wrangler d1 execute acorn-keys --remote \
  --command "INSERT INTO invite_codes (hash, note) VALUES ('$HASH', 'for ...')"
```

## Retiring the old GitHub ledger

Builds before this change record redemptions in the `kvnpyy/acorn-pro-invites`
repo with a deploy key embedded in the app. Until that key is revoked, the
Worker also checks the public `redeemed.json` (`LEGACY_INVITE_LEDGER_URL`) so a
code redeemed by an old build can't be redeemed again here. After revoking the
deploy key:

```bash
node scripts/import-legacy-ledger.mjs > /tmp/legacy.sql
pnpm exec wrangler d1 execute acorn-keys --remote --file /tmp/legacy.sql
```

Then delete `LEGACY_INVITE_LEDGER_URL` from `wrangler.jsonc` and redeploy.

## Privacy-safe telemetry

Desktop builds POST heartbeats and allowlisted product events to
`/v1/telemetry/*` using the normal install token. Operator metrics are at
`GET /v1/telemetry/summary` and need the `ANALYTICS_ADMIN_TOKEN` Worker secret
(not committed).

Deploy after merging a release that depends on telemetry:

```bash
pnpm exec wrangler d1 migrations apply acorn-keys --remote
pnpm exec wrangler secret put ANALYTICS_ADMIN_TOKEN --remote
pnpm exec wrangler deploy
```

Apply the D1 migration before or with the deploy that serves the new routes.
Ship a desktop release that sends telemetry only when the user leaves **Share
usage data** enabled.

## Develop

```bash
pnpm test        # vitest in the Workers runtime (local D1, KV, Durable Objects)
pnpm typecheck
cp .dev.vars.example .dev.vars && pnpm dev   # local server on :8787
```

Upstream calls are mocked in tests; nothing reaches Anthropic, Deepgram,
Resend, or Google.
