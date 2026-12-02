---
"@poe-tools/stash-ingest": minor
"@poe-tools/market": minor
"poe-boats": minor
---

Split twice corrupted skill gems from once corrupted ones. A gem the stash API marks `doubleCorrupted` gets its own market, whose value ends in `· Twice corrupted` (e.g. `Level 21 · Quality 20% · Twice corrupted`); existing gem markets keep their values. The Skill gems list replaces its Corrupted toggle with tri-state Corruption toggles for Not corrupted, Corrupted and Twice corrupted, held in a new `gemCorruption` filter (`none`, `once`, `twice`, e.g. `-none,twice`), which the HTTP and MCP market operation also accepts; `corruption` no longer applies to Skill gems. The Skill gems table shows each market's level, quality and corruption as their own columns, and each column's header filter sets the same `gemLevel`, `gemQuality` and `gemCorruption` filters as the toggles above the table.
