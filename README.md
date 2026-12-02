# Cepot

**Cepot: your free personal AI agent on Telegram.**
It remembers, plans, researches and reminds, for $0, on your own Cloudflare account.

> 🚧 Work in progress. Today Cepot only echoes your messages back. The AI agent arrives in the next milestones.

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
   It asks for the bot token, your user ID and optional helper IDs. Then it:
   - deploys the Worker to your account
   - uploads the secrets
   - registers the Telegram webhook
   - sends you "Cepot sudah terpasang ✅"

Only the owner and helpers you list get replies, and only in private chats. Everyone else is ignored.

## Development

```bash
npm test           # Vitest inside the Workers runtime
npm run typecheck
npm run types      # regenerate worker-configuration.d.ts after changing wrangler.jsonc
```

Licence: MIT.
