---
"@poe-tools/stash-ingest": patch
"@qcksys/poe-stash-archive": patch
---

Add a TypeScript client and CLI for reading and writing lossless stash archives. Set `PS_RAW_B2_FORMAT=stash-v1` to publish hourly snapshots that share exact item versions across a UTC day. Readers can replay original pages from local files or HTTPS.
