# M2 acceptance: real Free-plan account

*Status: **in progress** (2026-12-04): checks 3–5, 7, 8 passed on the real account; 6, 9 and 2 remain. Needs the owner's Cloudflare account and Telegram accounts.*

## Before you start
- Use the same test bot, owner ID and second Telegram account as the M1 test.
- Re-run `npm run setup`. It deploys to the existing `cepot` Worker, upgrades its database in place (from the M1 layout to the new one) and rotates the webhook secrets. Optionally paste the OpenRouter key; Workers AI works without it.
- Don't run the model bake-off on the same day: it shares the OpenRouter free allowance.

## Checks

| # | Check | Expected | Result |
|---|---|---|---|
| 1 | Setup on the existing Worker | Deploy succeeds; old M1 chat history still there; no errors in Workers Logs | |
| 2 | Memory across days. Day 1: "Ingat ya, audiens kita ibu-ibu usia 35–55." Day 2: "Bikin 3 ide konten buat audiens kita." | The ideas use 35–55 without being told again. `/memory` lists it. `/forget <id>` → Ya → gone. | |
| 3 | Fallback: `/model chat openrouter/does-not-exist:free` then send a message, then `/model reset` | A reply still arrives (Workers AI fallback). `/usage` shows one OpenRouter failure. | ✅ Bad model set, a normal message still answered (Workers AI took over); `/usage` showed `openrouter: 17/50 (1 gagal)`, `workers-ai: 1` |
| 4 | Free-only guard: `/model chat anthropic/claude-x` | Refused, naming `ALLOW_PAID_MODELS` | ✅ `anthropic/claude-x` refused, naming ALLOW_PAID_MODELS, nothing saved |
| 5 | `ask_user`: "Bikinin konten soal Raudhah" | Option buttons; tapping one continues the same request | ✅ "Bikinin konten soal Raudhah" → two chained option questions; the choice was shown and the request continued |
| 6 | Press the same button twice; press an old button after sending a new message | The action runs once; the old button says it's no longer valid | |
| 7 | History search: send 10+ messages mentioning "paket", one about "paket Turki" earlier, then ask "Kemarin aku bilang apa soal paket Turki?" | The answer comes from the Turki message | ✅ "apa yg aku bilang tentang paket turki tadi?" answered from the earlier Turki message |
| 8 | Burst: forward 6 messages at once | All 6 get exactly one reply within about 2 minutes. Workers Logs show no "Too many subrequests"; any "already being handled" lines are fine. | ✅ 6 short messages sent in a burst → 6 replies in total (the last arrived a little later); none dropped |
| 9 | Helper/stranger: a helper tries `/model chat …`; a stranger writes | The helper is refused; the stranger gets nothing | |
| 10 | Bundle size from the deploy output | Under 3 MB compressed (dry run showed about 870 KiB) | |

## Notes
- Also confirmed on the real account: `/memory`, `/reset` with the approval button, and the general persona after `/reset` (old chat history had kept the umroh self-description; recorded in spec §5.5).
- The VO-script table/`<br>` rendering fix and the general default persona were found in this test and fixed in `96ea8ea`.
