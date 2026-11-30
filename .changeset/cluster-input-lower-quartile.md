---
"poe-boats": minor
---

The 5-for-1 Cluster Jewel recipe buys its inputs at the bottom of a market's ask interquartile range instead of its lowest ask, so a single cheap listing no longer sets the cost. Each outcome market's input price is the lower quartile of its merchant-tab asks across listing currencies, given only when the market has more than 8 listings, and inputs come from the market with the lowest input price. Outcomes still sell at their lowest ask. `get_cluster_recipe_market` returns each outcome's `input` price. The cheapest input's market name now wraps, so a long enchantment no longer makes the estimates table scroll sideways.
