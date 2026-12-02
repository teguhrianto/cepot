# M1 acceptance — real Free-plan account

*Status: **pending**. It needs the owner's Cloudflare account, a test bot and a second Telegram account.*

| # | Check | Expected | Result |
|---|---|---|---|
| 1 | `npm run setup` on a Free-plan account | The deploy URL is printed, the webhook is set, and the owner receives "Cepot sudah terpasang ✅" | |
| 2 | The owner sends `halo <b>` | The reply "Cepot aktif ✅ / Kamu menulis: halo <b>" shows the literal `<b>` | |
| 3 | A non-allowlisted account sends a message | No reply | |
| 4 | Add the bot to a group; the owner writes there | No reply | |
| 5 | POST the same update JSON twice with `curl` and the correct header | Exactly one reply | |
| 6 | `curl -w "%{time_total}"` on the webhook; `getWebhookInfo` | < 1 s; no `last_error_message` | |

Notes:
