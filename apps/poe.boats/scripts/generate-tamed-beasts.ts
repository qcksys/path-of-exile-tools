import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { digest } from "../../../packages/poe-game-data/src/io";
import { packageDirectory, schemaUrl } from "../../../packages/poe-game-data/src/pipeline";
import { Source } from "../../../packages/poe-game-data/src/source";
import { type Row, Tables } from "../../../packages/poe-game-data/src/tables";

// MonsterBox image files from the PoE 2 Wiki. The client supplies one HUD icon per category.
const portraits = new Map([
    ["Ashar, the Sand Mother", "7/76/Ashar%2C_the_Sand_Mother.png"],
    ["Anundr, the Sandworm", "1/17/AnundrTheSandworm.png"],
    ["Akthi, the Final Sting", "f/f0/AkthiFinalSting.png"],
    ["Mighty Silverfist", "2/2e/Mighty_Silverfist.jpg"],
    ["Great White One", "3/35/Great_White_One.jpg"],
    ["Quadrilla", "1/17/QuadrillaCropped.jpg"],
    ["Rathbreaker", "0/00/Rathbreaker.jpg"],
    ["The Devourer", "2/25/The_Devourer.jpg"],
    ["The Crowbell", "1/1d/The_Crowbell.jpg"],
    ["The Ninth Treasure of Keth", "0/02/NinthTreasure.png"],
    ["Scourge of the Skies", "5/5b/Scourge_of_the_Skies.jpg"],
    ["The Blind Beast", "c/c0/The_Blind_Beast.jpg"],
    ["Thraeven, Wing of Winter", "d/d3/RakkarFrozenTalon.png"],
    ["Xyclucian, the Chimera", "7/7f/Xyclucian%2C_the_Chimera.jpg"],
]);

function portraitUrl(name: string) {
    const path = portraits.get(name);
    if (!path) return null;
    return `https://www.poe2wiki.net/images/thumb/${path}/128px-${path.split("/").at(-1)}`;
}

function encounterAreas(tables: Tables) {
    const encounters = new Map<string, string>();
    const areas = new Map<
        string,
        Map<string, { name: string; act: number | null; level: number; wiki: boolean }>
    >();
    const add = (monster: string, area: Row, wiki = false) => {
        const name = area.string("Name");
        const level = area.number("AreaLevel");
        if (
            !name ||
            !level ||
            area.boolean("IsTown") ||
            area.boolean("IsHideout") ||
            /^(NULL$|Design |\[DNT)| Hideout$/.test(name)
        )
            return;
        const act =
            area.boolean("IsMapArea") || area.number("Act") === 10 ? null : area.number("Act");
        const key = `${act}:${name}`;
        const locations = areas.get(monster) ?? new Map();
        if ((locations.get(key)?.level ?? Infinity) > level)
            locations.set(key, { name, act, level, wiki });
        areas.set(monster, locations);
    };
    const world = tables.rows("WorldAreas");
    for (const area of world)
        for (const column of ["Monsters_MonsterVarietiesKeys", "Bosses_MonsterVarietiesKeys"])
            for (const monster of area.refs(column)) add(monster.string("Name"), area);

    const maps = new Map<number, Row[]>();
    for (const map of tables.rows("EndgameMaps")) {
        const area = map.ref("WorldArea");
        if (area)
            for (const pack of map.refs("MonsterPacks"))
                maps.set(pack.index, [...(maps.get(pack.index) ?? []), area]);
    }
    const encountersByPack = [
        ["expedition2-", "Expedition"],
        ["ultimatum-", "The Trial of Chaos"],
        ["incursion-", "Incursion"],
        ["ritual-", "Ritual"],
        ["sanctified-", "Cleansed maps"],
        ["standalone_boss-chimerawetlands", "Domain of the Chimera"],
        ["conq-karui-", "Karui castle"],
        ["beyond-vampire-", "Conquerors of Wraeclast"],
        ["P2-plagueswarm", "Interlude 2 (legacy)"],
    ] as const;
    const fromPack = (pack: Row, monster: Row) => {
        const name = monster.string("Name");
        const encounter = encountersByPack.find(([prefix]) => pack.id().startsWith(prefix));
        if (encounter && !encounters.has(name)) encounters.set(name, encounter[1]);
        for (const area of maps.get(pack.index) ?? []) add(name, area);
        for (const column of ["WorldAreas", "WorldAreas2"])
            for (const area of pack.refs(column)) add(monster.string("Name"), area);
    };
    for (const pack of tables.rows("MonsterPacks"))
        for (const column of ["BossMonsters", "AdditionalMonsters"])
            for (const monster of pack.refs(column)) fromPack(pack, monster);
    for (const entry of tables.rows("MonsterPackEntries")) {
        const pack = entry.ref("MonsterPacksKey");
        const monster = entry.ref("MonsterVarietiesKey");
        if (pack && monster) fromPack(pack, monster);
    }
    // Some packs have only placeholder or town references. Use the wiki's specific campaign locations.
    for (const [monster, location] of [
        ["Rabid Dog", "Ogham Farmlands"],
        ["The Ninth Treasure of Keth", "The Lost City"],
        ["Volatile Boar", "Ogham Village"],
        ...[
            "Cerberic Bat",
            "Crested Behemoth",
            "Petulant Stonemaw",
            "Scute Lizard",
            "Stoneclad Gorilla",
        ].map((name) => [name, "The Trial of Chaos"] as const),
    ] as const) {
        const area = world.find((row) => row.string("Name") === location);
        if (!areas.has(monster) && area) add(monster, area, true);
    }
    return (name: string) => ({
        encounter: areas.has(name) ? null : (encounters.get(name) ?? null),
        areas: [...(areas.get(name)?.values() ?? [])].sort(
            (a, b) => a.level - b.level || a.name.localeCompare(b.name, "en"),
        ),
    });
}

const manifest = JSON.parse(
    await readFile(new URL("../../../packages/poe-2-data/manifest.json", import.meta.url), "utf8"),
);
const build: string = manifest.client_build;
const rosterUrl = "https://pathofmuffins.com/companions";
const [schemaResponse, rosterResponse] = await Promise.all(
    [schemaUrl, rosterUrl].map(async (url) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
        return response;
    }),
);
const schema = Buffer.from(await schemaResponse!.arrayBuffer());
if (digest(schema) !== manifest.dat_schema_sha256)
    throw new Error("DAT schema differs from the packaged client schema.");
const { document } = parseHTML(await rosterResponse!.text());
const patch = document.body.textContent?.match(/Game data from patch (\d+\.\d+\.\d+)/)?.[1];
if (patch !== build.split(".").slice(0, 3).join("."))
    throw new Error("Companion roster patch differs from the client.");
const roster = new Map<string, "Rare" | "Unique">();
// Announced in the 1.0 patch notes. The launch client has no Beast category or companion form for this boss.
const announcedBoss = "The Vermin Lord";
roster.set(announcedBoss, "Unique");
for (const rarity of ["Rare", "Unique"] as const) {
    const header = [...document.querySelectorAll("h2")].find((h) =>
        h.textContent?.trim().startsWith(rarity === "Unique" ? "Unique beasts " : "Beasts "),
    );
    const section = header?.closest("section");
    const names = section?.querySelectorAll('tbody tr td:first-child a[href^="/monsters/"]');
    const count = Number(header?.querySelector("span")?.textContent);
    if (!names?.length || names.length !== count)
        throw new Error(`Incomplete ${rarity} beast roster.`);
    for (const link of names) roster.set(link.textContent!.trim(), rarity);
}

const source = await Source.open(
    "poe2",
    { patch: build },
    join(packageDirectory, ".cache/tamed-beasts", build),
    join(packageDirectory, ".cache/bundles"),
);
try {
    const tables = new Tables("poe2", source, JSON.parse(schema.toString()));
    await tables.load([
        "MonsterVarieties",
        "MonsterCategories",
        "MonsterTypes",
        "SpectreOverrides",
        "MonsterPackEntries",
        "MonsterPacks",
        "WorldAreas",
        "EndgameMaps",
    ]);
    const forms = new Map(
        tables.rows("SpectreOverrides").flatMap((row) => {
            const monster = row.ref("Monster");
            const form = row.ref("Spectre");
            return monster && form ? [[monster.index, form] as const] : [];
        }),
    );
    const encounters = new Set([
        ...tables
            .rows("MonsterPackEntries")
            .flatMap((r) => r.ref("MonsterVarietiesKey")?.index ?? []),
        ...tables
            .rows("MonsterPacks")
            .flatMap((r) =>
                [...r.refs("BossMonsters"), ...r.refs("AdditionalMonsters")].map((m) => m.index),
            ),
        ...tables
            .rows("WorldAreas")
            .flatMap((r) => r.refs("Monsters_MonsterVarietiesKeys").map((m) => m.index)),
    ]);
    const varieties = tables
        .rows("MonsterVarieties")
        .filter(
            (monster) =>
                monster.ref("MonsterCategory")?.string("Name") === "Beast" &&
                !monster.ref("MonsterType")?.boolean("IsSummoned") &&
                monster.string("Name") &&
                !monster.string("Name").startsWith("[DNT"),
        );
    for (const monster of varieties) {
        const form = forms.get(monster.index);
        const name = monster.string("Name");
        if (!roster.has(name)) {
            if (
                monster.boolean("BossHealthBar") &&
                form &&
                /Minion/i.test(form.id()) &&
                form.string("Name") === name
            )
                roster.set(name, "Unique");
            else if (
                encounters.has(monster.index) &&
                !monster.boolean("NotSpectre") &&
                !monster.boolean("BossHealthBar")
            )
                roster.set(name, "Rare");
        }
    }
    const costs = new Map<string, Set<number>>();
    const summonedForms = new Set([...forms.values()].map((form) => form.index));
    for (const monster of varieties) {
        const name = monster.string("Name");
        if (!roster.has(name)) continue;
        if (
            roster.get(name) === "Unique" &&
            !forms.has(monster.index) &&
            !summonedForms.has(monster.index)
        )
            continue;
        const companion = forms.get(monster.index) ?? monster;
        const xp = companion.number("ExperienceMultiplier");
        if (xp <= 0) throw new Error(`Missing experience multiplier for ${companion.id()}`);
        // Path of Building's companion formula truncates the square root before applying the 30% base.
        const percent = (Math.floor(Math.sqrt(xp * 100)) * 3) / 10;
        const values = costs.get(name) ?? new Set<number>();
        values.add(percent);
        costs.set(name, values);
    }
    if (!costs.has(announcedBoss)) costs.set(announcedBoss, new Set());
    for (const name of roster.keys())
        if (!costs.has(name)) throw new Error(`No client reservation for ${name}`);
    const areas = encounterAreas(tables);
    const icon = tables
        .rows("MonsterCategories")
        .find((row) => row.string("Name") === "Beast")!
        .string("Icon");
    const beasts = [...costs]
        .sort(([a], [b]) => a.localeCompare(b, "en"))
        .map(([name, values]) => ({
            name,
            rarity: roster.get(name),
            ...areas(name),
            portrait: portraitUrl(name),
            baseSpiritPercent: [...values].sort((a, b) => a - b),
        }));
    await writeFile(
        new URL("../app/data/tamed-beasts-poe2.json", import.meta.url),
        `${JSON.stringify({ build, icon: `https://cdn.poe2db.tw/image/${icon}.webp`, beasts }, null, 4)}\n`,
    );
    console.log(`PoE2 ${build}: ${beasts.length} companion types`);
} finally {
    await source.close();
}
