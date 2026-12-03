---
"poe-boats": minor
---

Edit boss drop chances and track rotas kill by kill on the PoE 1 boss rota page. In a boss's detail view, Edit drop chances replaces any drop's Perandus Ledger chance per kill; expected loot, net and profit odds use the edited chances, the browser remembers them and the URL shares them. A boss's Guaranteed, Unique Pool and Awakened Gems chances cannot add up to more than 100%. `get_boss_rota_profits` and its MCP tool take the same edits as `chances` (`boss:Drop=percent;…`) and return each drop's Ledger chance as `ledgerQuantityPerKill`.

Edit prices sets your own unit price in chaos for any entry item or drop, replacing its market quote for every boss that uses it, including drops without a comparable market such as unidentified Watcher's Eyes. The browser remembers your prices and the URL shares them. `get_boss_rota_profits` takes them as `prices` (`Item=chaos;…`); such a quote has source `custom` and keeps the market price in `marketUnitChaos`.

A tracked rota now starts with no kills: log each kill, add what it dropped, and correct the kill count when needed. Rotas can be deleted. Signed-in players' rotas are saved to their account, and rotas kept in the browser can be moved there; `list_boss_rota_logs`, `save_boss_rota_log` and `delete_boss_rota_log` read and write them over HTTP and MCP. The all-bosses view lists the league's tracked rotas with their kills and logged net, linking to each boss.
