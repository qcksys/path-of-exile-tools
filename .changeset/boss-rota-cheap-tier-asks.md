---
"poe-boats": patch
---

Price boss rota drops from their cheap listings when a market has many of them. A drop's merchant ask was the spike-protected lowest ask, which falls back to the median ask once more than a quarter of the listings ask under half the median. For high-variance uniques such as Uber Cortex's Nebulis, Mask of the Tribunal and Circle of Ambition, the dearer rolls set that median, so those drops were priced at about one divine. When at least 10 listings, and over a quarter of all listings, ask under half the median, `/1/boss-rota`, `get_boss_rota_profits` and the MCP tool now price the drop at the 10th percentile of its asks instead. Markets whose asks agree keep their spike-protected lowest ask.
