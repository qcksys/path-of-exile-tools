---
"@poe-tools/stash-ingest": patch
---

Checkpoint before equipment rollups only when DuckDB holds more than a quarter of its memory limit in committed updates, the same test the worker already applies after each replay batch. The checkpoint ran every cycle, and on a 41 GB database each one took 80–93 s and rewrote 20–40 GB, about 3 TB of SSD writes a day. The dev compose file also gives the PC worker 12 GB of DuckDB memory instead of 8 GB, in a 24 GB container.
