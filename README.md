# TG Assis

Telegram AI assistant with a **standard Telegram Bot mode that does not require Telegram Premium** and an optional Telegram Business integration.

## Modes

### 1. Standard bot mode (no Premium)
- A user starts the bot in a normal private chat and can talk to their AI assistant there.
- A user can add the bot to a group and send `/bind` to attach that group to their assistant profile.
- Once bound, the assistant can reply to text messages in that group.
- To receive all ordinary group messages, disable Group Privacy for the bot in @BotFather or make the bot an administrator. With privacy enabled, Telegram limits which group messages the bot receives.
- Start the bot in a private chat with `/start` before using approval notifications.

The standard Bot API does **not** let a bot read a user's unrelated private conversations or send messages as that user. It can only act in chats where the bot itself is present.

### 2. Optional Telegram Business mode
Business connections are an additional integration for users who want the bot to handle eligible chats on their behalf. This depends on Telegram's Business features, account eligibility, and the permissions granted by the account owner. It is not required for standard bot mode.

## Stack
- Node.js 22 + TypeScript + Fastify
- Neon PostgreSQL
- Telegram Bot API
- OpenRouter for model routing

## Telegram Mini App

The static Mini App frontend is in `frontend/` and is deployed with GitHub Actions to GitHub Pages. Expected URL: `https://merekwi.github.io/tg-assis/`.

Before using it, set `window.TG_ASSIS_API_BASE` in `frontend/config.js` to the public HTTPS URL of the backend (no trailing slash). The backend must allow CORS from `https://merekwi.github.io`. The Mini App verifies Telegram's signed `initData` on the server and only lists chats already connected to the user's account.

After enabling Pages with **Settings → Pages → Build and deployment → Source: GitHub Actions**, the frontend is published at `https://merekwi.github.io/tg-assis/`. Set `MINI_APP_URL=https://merekwi.github.io/tg-assis/` in the backend environment; the bot's `/start` button uses this URL. You can also set the bot menu button URL to the same address in @BotFather. The static frontend does not replace the Node backend: the backend is still required for Telegram webhooks, `initData` verification, database access, and OpenRouter requests.

The backend runs as a Neon Function on the `main` branch. To deploy it, add these GitHub Actions repository secrets at [Settings → Secrets and variables → Actions](https://github.com/Merekwi/tg-assis/settings/secrets/actions): `NEON_API_KEY`, `TELEGRAM_BOT_TOKEN`, and `OPENROUTER_API_KEY`. The deploy workflow generates a fresh `TELEGRAM_WEBHOOK_SECRET`, deploys the function, registers the Telegram webhook, and sets the bot's Mini App menu button. Neon injects `DATABASE_URL` automatically; do not add it to GitHub secrets.

Each chat has an independent AI persona: display name, role/context, topic, goal, personality, writing style, language, autonomy, and enabled state. Apply database migration `003_chat_personas.sql` before using the Mini App.

## Current MVP
- Telegram webhook with secret-token validation
- Standard private bot chat and bound group chat support
- Optional Business connection state tracking and message handling
- Per-owner assistant profile and recent chat context
- OpenRouter chat completions
- Mixed autonomy with owner approval for messages flagged as sensitive
- Telegram commands: `/start`, `/help`, `/status`, `/pause`, `/resume`, and group-only `/bind`

## Setup
1. Create a Telegram bot with @BotFather.
2. Set up a Neon database and run `db/schema.sql` (or apply the migrations in order).
3. Copy `.env.example` to `.env` and fill in secrets.
4. Install dependencies: `npm install`.
5. Run locally: `npm run dev`.
6. Set Telegram webhook to `https://YOUR_HOST/webhook/telegram`, including the secret token.
7. For group-wide replies, disable Group Privacy in @BotFather or make the bot an administrator, then add it to the group and send `/bind`.

## Deploy the Neon backend

The production API runs as Neon Function `tgassis` on project `falling-rain-81241481`, branch `main`. Neon injects `DATABASE_URL` and the Function URL metadata at runtime. The GitHub Pages frontend already points to that Function URL.

To deploy backend changes, add these repository secrets in **Settings → Secrets and variables → Actions**:

- `NEON_API_KEY` — a project-scoped Neon API key for this project.
- `TELEGRAM_BOT_TOKEN` — the current bot token from @BotFather.
- `OPENROUTER_API_KEY` — the OpenRouter API key.

Then open **Actions → Deploy TG Assis backend → Run workflow**. The workflow type-checks the code, deploys the Neon Function and checks its health endpoint. The webhook and Telegram Mini App menu button are registered automatically on the first request after deployment. Do not put secrets in source files, frontend config, commits, or chat messages.

## Environment
See `.env.example`. Never commit real tokens, database URLs, or OpenRouter keys.

## Safety
- The assistant must be transparent that it is automated when asked.
- It must not impersonate a human or conceal automation.
- Respect chat permissions and opt-outs.
- Mixed/manual approval is required for potentially sensitive or high-impact messages.
- Do not use the assistant for spam, unsolicited mass messaging, or evading platform limits.

## Deployment
Deploy the Node service to a host that supports persistent HTTP webhooks. Configure environment variables and register the Telegram webhook. Keep the Neon connection string and all API keys in the host's secret manager.
