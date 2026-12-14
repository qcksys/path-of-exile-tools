# PoE 2 exchange route study

## What the data supports

GGG reports completed hourly trades. A pair gives two traded quantities and high and low ratios. The totals give an exchange rate in either direction for that hour. They do not identify the side that initiated a trade, when the two extremes occurred, available stock, queue position or the gold fee.

The scanner compares **three-trade round trips** and **two-trade purchases against a direct purchase**. It uses Exalted, Chaos and Divine Orbs as starting currencies and intermediaries. A route may include one other traded item. Every leg must have positive volume in the same completed hour. The six-hour scan reads the selected public league only and never substitutes an older daily price. The Reforging Bench tab keeps its separate 24-hour pricing rule.

## Replay

The sample covers 68 hourly buckets from 2026-12-11 21:00 through 2026-12-14 16:00 UTC in Conquerors of Wraeclast. The market listed 714 items, including items without any recent trades. For the proof of concept, I selected 102 items and obtained 13,780 distinct pair-hour observations across 312 pairs.

To repeat the study on a new window, use the following procedure.

1. Request `GET /api/v1/market/poe2-exchange` with the league, `days=7` and `category=all`. Select every currency, every item whose ID contains `Conquerors`, and the three highest-volume items in each category. Include Simulacrum, Breachstone, their splinters, Shattered Triskelion and The Triskelion Reforged. Deduplicate by item ID. The original sample used the categories before the 1.0 corrections.
2. Request `GET /api/v1/market/exchange-item` with the same league and period, `realm=poe2` and each selected `itemId`. Deduplicate reciprocal pair histories. The item endpoint returns the anchor pairs and up to eight additional pairs. The application scanner queries the hourly table directly and can therefore see additional pairs.
3. Recover each pair's two unit totals from `units` and the nearest integer to `units × rate`. For each completed hour, pass only the six hours ending there to `findExchangeRoutes`. For every trade, floor the quantity received after applying the per-trade buffer. Compare the same starting amount on both paths. Skip zero outputs and routes without all required pairs.
4. Use 100 Exalted Orbs, 1% per trade and a maximum of 10% of the current hour's volume on **every** pair, including the direct alternative. For a repeat signal require a positive result now and in at least three of the six hours, including now. Earlier hours measure price recurrence and do not have to meet the latest liquidity threshold.
5. Score each qualifying route in the next hour at the same size and buffer with a ceiling of 100% of recorded volume. Count a missing rate or an infeasible trade as a miss. Exclude the final hour from this score. The test uses the following hour only for scoring.

| Strategy | Positive now, still ahead next hour | Repeat signals still ahead next hour | Repeat signals in final hour |
| --- | ---: | ---: | ---: |
| Round trip | 710 / 1,009 (70.4%) | 628 / 837 (75.0%) | 28 |
| Two trades vs direct | 101 / 169 (59.8%) | 84 / 116 (72.4%) | 6 |

These are overlapping route-hours in a launch-week sample. They measure persistence of hourly averages. They cannot establish a fill probability or realized profit. A single illiquid trade can distort an average. Confirm all three ratios, quantities and gold costs in game.

## Other strategies tested

- **Same-pair flipping.** The high was more than 10% above the low in 11,712 of 13,780 observations. A round trip at the same mean rate returns at most the starting quantity. Buying at the low and selling at the high assumes a favorable order of trades and sufficient volume at both prices. The feed cannot verify either condition.
- **Combining shards.** At 100 Exalted and the same buffer, Chance Shards showed a gain in 34 of 62 matched hours, with seven surviving the volume cap. Regal, Transmutation and Artificer's Shards showed none. Some splinters lacked a matched pair or a matching exchange output in the client. A general stack conversion tool would need separate recipe validation.
- **Size and buffer sensitivity.** With the volume cap and recurrence filter, 50, 100 and 500 Exalted produced 551, 865 and 817 qualifying round-trip observations at 1%. At 100 Exalted, increasing the per-trade allowance from 0% to 2% reduced the count from 1,063 to 642. The controls expose those assumptions.

The scanner ranks by percentage improvement and returns at most 100 routes. For a comparison, the gain is in units of the purchased item. A round trip measures the gain in the starting currency. `minReceive` is the smallest whole final output that beats the baseline after the buffer. Setting `minWins=0` includes losses.
