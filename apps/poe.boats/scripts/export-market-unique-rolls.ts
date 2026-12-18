import { fileURLToPath } from "node:url";
import { gameSchema } from "../../../packages/poe-game-data/src/config";
import { readJson, writeJson } from "../../../packages/poe-game-data/src/io";
import { baseItemsSchema, modsSchema } from "../../../packages/poe-game-data/src/model";
import { type UniqueRolls, uniqueNameKey } from "../app/lib/market-unique-modifiers";
import { parseUniqueRolls, uniqueBaseNames } from "./market-unique-rolls";

const game = gameSchema.parse(process.argv[2] ?? "poe1");
const {
    repository,
    revision,
    files: extraFiles,
} = {
    poe1: {
        repository: "PathOfBuilding",
        revision: "a695f7face8d3e7444679eacf251d4a2e29ba58f",
        files: ["graft"],
    },
    poe2: {
        repository: "PathOfBuilding-PoE2",
        revision: "3d6df1a6600976d50131baa5698e606f31e51db5",
        files: [
            "coin",
            "crossbow",
            "flail",
            "focus",
            "incursionlimb",
            "sceptre",
            "soulcore",
            "spear",
            "talisman",
            "traptool",
        ],
    },
}[game];
const directory = `https://raw.githubusercontent.com/PathOfBuildingCommunity/${repository}/${revision}/src/Data/Uniques`;
const bases = baseItemsSchema.parse(
    await readJson(
        fileURLToPath(
            new URL(
                `../../../packages/poe-${game.slice(-1)}-data/data/base_items.json`,
                import.meta.url,
            ),
        ),
    ),
);
const baseNames = uniqueBaseNames(Object.values(bases).map((base) => base.name));
const files = [
    "amulet",
    "axe",
    "belt",
    "body",
    "boots",
    "bow",
    "claw",
    "dagger",
    "fishing",
    "flask",
    "gloves",
    "helmet",
    "jewel",
    "mace",
    "quiver",
    "ring",
    "shield",
    "staff",
    "sword",
    "tincture",
    "wand",
    "Special/race",
    ...extraFiles,
];
const definitions = await Promise.all(
    files.map(async (file) => {
        const response = await fetch(`${directory}/${file}.lua`);
        if (!response.ok) throw new Error(`Could not load ${file}: HTTP ${response.status}`);
        return parseUniqueRolls(await response.text(), baseNames, game);
    }),
);
const items: Record<string, UniqueRolls[]> = {};
const names: Record<string, string> = {};
for (const { name, rolls } of definitions.flat()) {
    const key = uniqueNameKey(name);
    names[key] = name;
    items[key] ??= [];
    items[key].push(rolls);
}
// The pinned PoB definition still uses the pre-1.0.0.5 regeneration threshold.
if (game === "poe2") {
    const mods = modsSchema.parse(
        await readJson(
            fileURLToPath(new URL("../../../packages/poe-2-data/data/mods.json", import.meta.url)),
        ),
    );
    const recovery = mods.UniqueRecoverLifeBasedOnRegen1?.text;
    if (!recovery) throw new Error("Missing Igniferis recovery modifier");
    for (const rolls of items.igniferis!)
        rolls.explicit = rolls.explicit.map((line) =>
            line.startsWith("Every 4 seconds, Recover 4 Life") ? recovery : line,
        );
}
await writeJson(
    fileURLToPath(new URL(`../public/game-data/market-unique-mods-${game}.json`, import.meta.url)),
    {
        revision,
        items,
        ...(game === "poe2" && {
            index: Object.entries(names)
                .flatMap(([key, name]) =>
                    [...new Set(items[key]!.map((rolls) => rolls.base))].map((base) => ({
                        name,
                        base,
                    })),
                )
                .sort(
                    (a, b) =>
                        a.name.localeCompare(b.name, "en") || a.base.localeCompare(b.base, "en"),
                ),
        }),
    },
);
