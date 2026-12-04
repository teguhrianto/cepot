# Cepot

**Cepot: your free personal AI agent on Telegram.**
It remembers, plans, researches and reminds, for $0, on your own Cloudflare account.

> 🚧 Work in progress. Cepot now chats with free AI models, remembers facts, and asks you questions with buttons. Content and customer tools arrive in the next milestones.

## What it does today

- **Chats** using free models (Workers AI and OpenRouter `:free` models), with an ordered fallback: if one model is busy or out of quota, Cepot tries the next.
- **Remembers** facts and preferences across days, and can search your past conversation.
- **Asks you** with option buttons when a request is ambiguous, and asks for approval before deleting a memory.
- **Free by default.** Paid models are refused unless you set `ALLOW_PAID_MODELS=true`.

Commands: `/help`, `/memory`, `/forget <id>`, `/usage`, `/model`, `/reset`. Only the owner can change models (`/model chat openrouter/some/model:free, workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast`; `/model reset` restores the defaults).

Cloudflare's free plan allows about 50 outgoing requests per Durable Object wake-up and 10,000 Workers AI "neurons" a day. OpenRouter's free models allow about 50 requests a day. Cepot counts every call, spreads work across wake-ups, and tells you when the daily quota is used up (it resets at 07:00 WIB).

## Quick start (developers)

You need:

- **Node.js 22.12 or newer.** With nvm, run `nvm use` in this folder; it reads `.nvmrc`.
- **A free Cloudflare account.**
- **A Telegram account.**

Then:

0. **New Cloudflare account?** Open the Cloudflare dashboard → **Workers & Pages** once and choose your `workers.dev` subdomain. Setup can't do this step for you.
1. **Create a bot.** On Telegram, message [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the token it gives you.
2. **Find your user ID.** Message [@userinfobot](https://t.me/userinfobot) and note the number it replies with.
3. **Press Start.** Open your new bot from your own account and press **Start**. Telegram only lets bots message people who did this.
4. **Install and log in:**
   ```bash
   npm install
   npx wrangler login
   ```
5. **Run setup:**
   ```bash
   npm run setup
   ```
   It asks for the bot token, your user ID, optional helper IDs and an optional [OpenRouter](https://openrouter.ai) key (press Enter to skip; the free Workers AI models work without it). Then it:
   - deploys the Worker to your account
   - uploads the secrets
   - registers the Telegram webhook
   - sends you "Cepot sudah terpasang ✅"

Other providers are optional secrets, set with `npx wrangler secret put <NAME>`: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, and `OPENAI_COMPATIBLE_BASE_URL` (with `OPENAI_COMPATIBLE_API_KEY` and `OPENAI_COMPATIBLE_FREE`). Paid providers are only used when `ALLOW_PAID_MODELS` is `true`. `OPENROUTER_DAILY_CAP` defaults to 50 (use 1000 after a purchase of $10 or more on OpenRouter). See `.dev.vars.example`.

Only the owner and helpers you list get replies, and only in private chats. Everyone else is ignored.

## Development

```bash
npm test           # Vitest inside the Workers runtime
npm run typecheck
npm run types      # regenerate worker-configuration.d.ts after changing wrangler.jsonc
```

Licence: MIT.
