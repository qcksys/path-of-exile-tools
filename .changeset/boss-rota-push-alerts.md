---
"poe-boats": minor
---

Send a browser push notification when a boss rota reaches a profit threshold. On `/1/boss-rota`, a signed-in player picks net per kill or net per hour and a threshold in chaos, and allows notifications in each browser that should receive them. About every 15 minutes the Worker's scheduled check prices the saved league and invitation quantities and notifies once for each boss whose net from priced drops reaches the threshold; the boss notifies again only after falling below it. Net per hour uses the kill times saved in the browser when the alert was saved. HTTP and MCP expose the same alert and subscription operations (`get_boss_rota_alert`, `save_boss_rota_alert`, `delete_boss_rota_alert`, `subscribe_push_notifications`, `unsubscribe_push_notifications`).

Before deploying, run the `boss_rota_alerts` migration and add a `VAPID_PRIVATE_JWK` field (a P-256 private JWK printed by `vp run poe-boats#push:vapid-key`) to each environment's 1Password item. Without it the page hides the setting and the scheduled check sends nothing.
