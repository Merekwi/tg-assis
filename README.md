# TG Assis

Telegram AI assistant with a **standard Telegram Bot mode that does not require Telegram Premium** and an optional Telegram Business integration.

## Modes

### 1. Standard bot mode (no Premium)
- A user starts the bot in a normal private chat and can talk to their AI assistant there.
- A group administrator can add the bot as an administrator and send `/bind` to attach that group to their assistant profile.
- Once bound, the assistant can reply to text messages in that group.
- The bot should be added as a group administrator. This lets it receive group messages and verify that only a group administrator can claim the chat with `/bind`.
- Start the bot in a private chat with `/start` before using approval notifications.

The standard Bot API does **not** let a bot read a user's unrelated private conversations or send messages as that user. It can only act in chats where the bot itself is present.

### 2. Optional Secretary Mode (connected bot)

Secretary Mode lets the user connect the bot to selected private chats. It does not require the user to buy Telegram Premium: Telegram explicitly makes connected bots available to non-Premium users. The Telegram Bot API still names the underlying update objects and rights `BusinessConnection` / Business Bot; that is API terminology, not a paid TG Assis tier.

1. Open @BotFather and send `/mybots`.
2. Select the exact bot whose token is configured for TG Assis.
3. Open **Bot Settings → Secretary Mode → Turn on**.
4. In Telegram settings, open the connected bots / Secretary section and connect that same bot.
5. Grant access to the chats you want it to manage and enable permission to reply (`can_reply`).

The Telegram error **“This bot doesn't support Secretary Mode yet”** means step 3 has not been enabled for that bot. The backend cannot switch this BotFather capability on. After enabling it, the backend checks `getMe.can_connect_to_business` and exposes the state at `/health`. It also stores the granted Business rights and will not attempt to reply without `can_reply`.

Secretary Mode is optional: standard bot mode in the bot's own private chat and in groups works independently of it. The Mini App's menu button is configured through the Bot API; a separate **Main Mini App** launch button on the bot profile must be enabled in @BotFather.

## Stack
- Node.js 22 + TypeScript + Fastify
- Neon PostgreSQL
- Telegram Bot API
- OpenRouter for model routing

## Telegram Mini App

The static Mini App frontend is in `frontend/` and is deployed with GitHub Actions to GitHub Pages. Expected URL: `https://merekwi.github.io/tg-assis/`.

The frontend is already configured to call the production Neon Function. The backend allows requests from `https://merekwi.github.io`, verifies Telegram's signed `initData` on the server, and only lists chats already connected to the user's account.

The static frontend is published at `https://merekwi.github.io/tg-assis/`. The backend deployment sets `MINI_APP_URL` automatically, and the bot's `/start` button and menu button use this address. The frontend does not replace the backend: the API is required for Telegram webhooks, `initData` verification, database access, and OpenRouter requests.

The backend is deployed as Neon Function `tgassis` on the `main` branch. The current production deployment passed the GitHub Actions health check, including the Neon database connection and Telegram webhook/menu setup. Keep the three GitHub Actions repository secrets configured at [Settings → Secrets and variables → Actions](https://github.com/Merekwi/tg-assis/settings/secrets/actions): `NEON_API_KEY`, `TELEGRAM_BOT_TOKEN`, and `OPENROUTER_API_KEY`. The webhook secret is derived on the server from the bot token, so no fourth secret is needed. Neon injects `DATABASE_URL` automatically; do not add it to GitHub secrets.

Each chat has an independent AI persona: display name, role/context, topic, goal, personality, writing style, language, autonomy, and enabled state. Migration `004_private_chats_and_memory.sql` adds separate private/group chat typing and the rolling-memory checkpoint; it has already been applied to the production database.

## Current MVP
- Telegram webhook with secret-token validation
- Standard private bot chat and bound group chat support
- Optional Business connection state tracking and message handling
- Per-owner assistant profile and recent chat context
- OpenRouter chat completions
- Mixed autonomy with owner approval for messages flagged as sensitive
- Telegram commands: `/start`, `/help`, `/status`, `/pause`, `/resume`, and group-only `/bind`

## Local development
1. Copy `.env.example` to `.env` and fill in local development credentials.
2. Install dependencies: `npm install`.
3. Run locally: `npm run dev`.
4. For group replies, add the bot as a group administrator, then send `/bind` from an administrator account.

## Deploy the Neon backend

The target API is Neon Function `tgassis` on project `falling-rain-81241481`, branch `main`. Neon injects `DATABASE_URL` and the Function URL metadata at runtime. The GitHub Pages frontend already points to that Function URL.

To deploy backend changes automatically on pushes to the backend source, keep these repository secrets in **Settings → Secrets and variables → Actions**:

- `NEON_API_KEY` — preferably a project-scoped Neon API key for `ai-telegram-assistant`.
- `TELEGRAM_BOT_TOKEN` — a newly generated token from @BotFather. Revoke any token previously shared in chat.
- `OPENROUTER_API_KEY` — a dedicated OpenRouter key for this app.

The workflow checks the TypeScript build, bundles and deploys the Neon Function, calls the health endpoint, and thereby verifies the database and registers the Telegram webhook and Mini App menu button. It can also be started manually from **Actions → Deploy TG Assis backend → Run workflow**. Do not put secrets in source files, frontend config, commits, or chat messages.

## Environment
See `.env.example`. Never commit real tokens, database URLs, or OpenRouter keys.

## Safety
- The assistant must be transparent that it is automated when asked.
- It must not impersonate a human or conceal automation.
- Respect chat permissions and opt-outs.
- Mixed/manual approval is required for potentially sensitive or high-impact messages.
- Do not use the assistant for spam, unsolicited mass messaging, or evading platform limits.

## Deployment
The production backend is deployed as a Neon Function through GitHub Actions. Neon injects the database connection string at runtime.
