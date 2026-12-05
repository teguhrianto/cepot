# M3a acceptance: packs, brand and onboarding

*Status: **not run** (2026-12-05). These checks need the owner's Cloudflare account and Telegram accounts; fill the Result column on the real account.*

## Before you start
- Use the same test bot, owner ID and second Telegram account as the M1/M2 tests.
- Run `npm run setup` and pick the `umroh-consultant` pack when prompted.
- Keep Workers Logs open: checks 3 and 6 read from it.

## Checks

| # | Check | Expected | Result |
|---|---|---|---|
| 1 | `npm run setup` with `umroh-consultant` | Deploy succeeds; `/start` asks the first brand question | |
| 2 | Answer every question, using `/lewati` on one | `/brand` fills in the answers; the skipped field stays empty | |
| 3 | After onboarding, send "Buatkan caption untuk carousel tentang Raudhah" | `carousel-writer` loads via `use_skill` (visible in Workers Logs) and the reply follows the skill's format | |
| 4 | `/batal` mid-onboarding, then `/start` | `/batal` returns to normal chat; `/start` restarts at question 1 | |
| 5 | Change `CEPOT_PACK` to `general`, redeploy | Old chat history is gone; `/brand` still shows the profile; Cepot describes itself as a general assistant | |
| 6 | Onboarding and `/brand` | **Zero** model calls (`/usage` unchanged; Workers Logs show none) | |
| 7 | Setup with `CEPOT_LANGUAGE=en`, then with `id` | `/help`, `/start` and `/brand` are English with `en`, Indonesian with `id` | |
| 8 | Send "Halo, apa kabar?" then "Hello, how are you?" | Each reply is in the same language as the message, regardless of `CEPOT_LANGUAGE` | |
| 9 | Bundle size from the deploy output | Under 3 MB compressed | |

## Notes
- Checks 1–9 are manual and need real accounts; the behaviour behind them is covered by the Tasks 1–7 tests.
- `checklist.json` and `payment-stages.json` are stored and tested but not consumed until Plan 4/6.
- Brand onboarding does not ask for the voice-over persona; Plan 5 adds it when TTS ships.