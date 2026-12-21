---
"poe-boats": minor
---

Price the Currency Exchange in Divine Orbs in both games, where PoE 1 used Chaos Orbs and PoE 2 Exalted Orbs. Every item is now priced through its route to Divine Orbs, which restores the hourly prices and 24-hour changes PoE 2's Divine Orb, Chaos Orb, Mirror of Kalandra and the items priced through them lost once Divine Orbs traded mostly for Chaos Orbs. A core currency whose pairs are all low volume keeps its own Divine Orb pair, so the items priced through it keep a price. The adaptive value display shows chaos (PoE 1) or exalted (PoE 2) below one Divine Orb, and volume per hour follows the selected value display.

API and MCP: `unit` and `exchangeUnit` are `divine`, and `price`, `volume`, `history`, `hourly` and `sixHourly` of exchange rows are in Divine Orbs, as is stash item `history` (`historyUnit`). `priceRates` are per Divine Orb. Exchange rows replace `divineTrend` with `currencyTrends`, the same trend in the game's second price currency (and in the others for `get_season_exchange_item`'s item). `get_season_exchange_item` and `get_poe2_season_exchange` drop `divine`, and exchange history points replace `divineRate` with `currencyRates`, Divine Orbs per unit of each other price currency. Arbitrage, boss rota, scarab, cluster recipe and Forbidden jewel prices stay in chaos (exalted for PoE 2 arbitrage).
