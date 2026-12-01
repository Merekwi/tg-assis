# TG Assis

Telegram AI assistant with two operating modes:
- Personal assistant for the owner's Telegram Business-connected account.
- Multi-user service where each user configures their own assistant profile.

## Stack
- Node.js 22 + TypeScript + Fastify
- Neon PostgreSQL
- Telegram Bot API (Business connections)
- OpenRouter for model routing

## Current MVP
- Telegram webhook with secret-token validation
- Business connection state tracking
- Incoming Business message handling
- Per-owner profile and per-chat memory
- OpenRouter chat completions
- Mixed autonomy: routine replies can be sent automatically; sensitive/ambiguous replies are queued for owner approval
- Telegram commands for status and pause/resume

## Setup
1. Create a Telegram bot with @BotFather.
2. Enable Business Mode for the bot in BotFather, if available for your bot.
3. Set up a Neon database and run `db/schema.sql`.
4. Copy `.env.example` to `.env` and fill in secrets.
5. Install dependencies: `npm install`.
6. Run locally: `npm run dev`.
7. Set Telegram webhook to `https://YOUR_HOST/webhook/telegram`, including the secret token.
8. In Telegram Business settings, connect the bot and grant only the chat access needed.

## Environment
See `.env.example`. Never commit real tokens, database URLs, or OpenRouter keys.

## Safety
- The assistant must be transparent that it is automated when asked.
- It must not impersonate the account owner or conceal automation.
- Respect Telegram's connected-chat permissions and opt-outs.
- Approval is required for financial commitments, sharing personal data, meeting arrangements, legal/medical advice, emotionally sensitive conversations, and ambiguous/high-impact messages.
- Do not use the assistant for spam, unsolicited mass messaging, or evading platform limits.

## Deployment
Deploy the Node service to a host that supports persistent HTTP webhooks. Configure the environment variables and then register the Telegram webhook. Keep the Neon connection string and all API keys in the host's secret manager.
