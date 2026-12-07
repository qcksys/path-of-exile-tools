---
"@poe-tools/stash-ingest": patch
---

Seal and upload the raw archive in separate background jobs in the capture process. A stash-v1 upload packs each hour against the day's history for several minutes, and while one maintenance run did both, new hours waited for every queued upload before they sealed, and so did the worker and the import of a fallback's pages. Sealing now continues while an upload runs, and a failed upload no longer holds sealing back. The dev compose file gives capture 17 CPUs so that both fit.
