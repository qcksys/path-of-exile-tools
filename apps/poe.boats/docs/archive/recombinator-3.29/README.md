# Archived PoE 1 recombinator projects

In 3.29, an ineligible donor modifier could increase the number of affixes selected on the output base. From 3.30, only eligible modifiers count. These four projects used the old rule to improve their odds.

| Archived template | Donor preparation | Historical test |
| --- | --- | --- |
| [Energy shield on block shield](crafting-preset-es-shield.md) | Non-native evasion prefixes on Titanium Spirit Shields | [Shield preparation](tests/crafting-es-shield-pair-preparation.test.ts.txt) |
| [Triple energy shield chest](crafting-preset-es-chest.md) | Non-native defence prefixes on Vaal Regalia | [Chest preparation](tests/crafting-es-chest-preparation.test.ts.txt) |
| Suppression chest | Isolated essence Strength on Necrotic Armour | [Suppression transfer](https://github.com/qcksys/path-of-exile-tools/blob/873466ec31568c7079a336b5c1f6e4fffc463fb3/apps/poe.boats/test/crafting-nnn.test.ts#L60-L91) |
| [Luminary double-block shield](../../crafting-presets-spicysushi.md) | Non-native Pantheon aspects and shield affixes | [Five-affix shield](https://github.com/qcksys/path-of-exile-tools/blob/873466ec31568c7079a336b5c1f6e4fffc463fb3/apps/poe.boats/test/crafting-spicysushi.test.ts#L60-L96) |

Import [projects.json](projects.json) through **Import crafting projects** to open the four editable graphs with the retained 3.29 r17 ruleset. The [dedicated test sources](tests/) are stored as text. The [original test tree](https://github.com/qcksys/path-of-exile-tools/tree/873466ec31568c7079a336b5c1f6e4fffc463fb3/apps/poe.boats/test) also contains the retired cases from mixed suites.
