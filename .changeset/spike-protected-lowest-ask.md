---
"poe-boats": minor
---

Price every stash market at its spike-protected lowest ask instead of its most listed currency's median. A market's asks in every listing currency are merged at the hour's exchange rates, and its price is the first of the lowest ask, the 10th percentile and the lower quartile that is at least half the median, else the median, so a cheap bait listing in any currency cannot set it, even in a market of a few listings. The market list's price cell, its price order, filter and trend, the Forbidden Flame and Flesh pairs, the boss rota's merchant quotes, item pages' variant prices and price trend, and Watcher's Eye and Loreweave mod asks all use it, as do Bestiary and temple crafting inputs. A market listed in several currencies shows the merged ask with each currency's own ask behind it.

After deploying, run `vp run poe-boats#db:backfill-market-prices <league> --relock` for each league, so stored hours in the price trend's window and each market's newest listed hour are priced the same way.
