# M1 acceptance: real Free-plan account

*Status: **passed** (2026-12-02) on a Workers Free account, with a test bot.*

| # | Check | Expected | Result |
|---|---|---|---|
| 1 | `npm run setup` on a Free-plan account | The deploy URL is printed, the webhook is set, and the owner receives "Cepot sudah terpasang ✅" | ✅ Deploy, secrets and webhook OK. The test message failed ("Couldn't message the owner") because the owner hadn't pressed Start yet; setup's hint handled it, and the bot replied normally afterwards. |
| 2 | The owner sends `halo <b>` | The reply shows the literal `<b>` | ✅ "Kamu menulis: halo <b>"; also `<b>Hallo</b>` echoed literally, not bold |
| 3 | A non-allowlisted account sends a message | No reply | ✅ No reply |
| 4 | Add the bot to a group; the owner writes there | No reply | ✅ No reply |
| 5 | The same update processed twice | Exactly one reply | ✅ Covered by automated tests (`routing.test.ts` "recorded once", `agent.test.ts` duplicate and retry tests). A manual curl replay isn't possible by design, because the header secret is write-only in Cloudflare. |
| 6 | Webhook health and latency | < 1 s; no `last_error_message` | ✅ `getWebhookInfo`: `pending_update_count: 0`, no `last_error_message`. A POST to the webhook URL without the header secret → `401` in 0.65 s, measured from Indonesia including TLS. The header guard works and the round trip is under 1 s. |

## Notes
- **Process.** Press Start on the bot before running `npm run setup`, or setup can't send its test message. The README already says this (step 3).
- **Rotate the test secrets.** The webhook URL (which contains the path secret) was shared in a chat during testing. Re-run `npm run setup` before real use to generate new secrets.
