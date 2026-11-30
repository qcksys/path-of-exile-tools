---
"poe-boats": minor
---

On the PoE 1 and PoE 2 arbitrage pages, recipe inputs and outputs link to their exchange page in the season market, and each recipe keeps a link to its source. The 5-for-1 Cluster Jewel recipe now prices every outcome at its market's lowest merchant-tab ask, the cheapest of the chaos, divine and exalted asks at that hour's rate, instead of the median ask, which priced outcomes at about twice poe.ninja's values. Each outcome links to its Cluster Jewel base market page and shows its ask in divines as well as chaos, and each size names and links the market its cheapest input comes from. `get_arbitrage_market` returns each recipe item's market page in `snapshot.markets`, `get_cluster_recipe_market` returns the exchange's chaos per Divine Orb as `snapshot.divine`, and `calculate_cluster_recipe` returns the cheapest input's outcome as `cheapestInputId`.
