import { describe, expect, it } from "vite-plus/test";
import { uniqueModifierLines, uniqueNameKey } from "../app/lib/market-unique-modifiers";
import catalog from "../public/game-data/market-unique-mods-poe1.json";
import poe2 from "../public/game-data/market-unique-mods-poe2.json";
import { parseUniqueRolls, uniqueBaseNames } from "../scripts/market-unique-rolls";

describe("market unique modifiers", () => {
    it("shows the current regeneration threshold for Igniferis", () => {
        const lines = uniqueModifierLines(poe2.items.igniferis, "Crimson Amulet", undefined, false);
        expect(lines.explicit).toContain(
            "Every 4 seconds, Recover 4 Life for every 0.5 Life Recovery per second from Regeneration",
        );
    });

    it("keeps the two games' Headhunters separate and includes PoE 2 current variant names", () => {
        const belt = uniqueModifierLines(poe2.items.headhunter, "Heavy Belt", undefined, false);
        expect(belt.implicit).toEqual([
            "Has (1-3) Charm Slot",
            "(20-30)% increased Stun Threshold",
        ]);
        expect(belt.explicit).toContain("+(40-60) to maximum Life");
        expect(
            uniqueModifierLines(poe2.items["tabula rasa"], "Garment", undefined, false)
                .jewelSockets,
        ).toBe(6);
        expect(
            uniqueModifierLines(poe2.items.headhunter, "Leather Belt", undefined, false).explicit,
        ).toEqual([]);
        expect(
            uniqueModifierLines(poe2.items.mageblood, "Utility Belt", undefined, false).possible,
        ).toContain("Legacy of Amethyst");
    });
    it("keeps Headhunter's implicit, explicit rolls and fixed effect separate from the replica", () => {
        const belt = uniqueModifierLines(
            catalog.items.headhunter,
            "Leather Belt",
            undefined,
            false,
        );
        expect(belt.implicit).toEqual(["+(25-40) to maximum Life"]);
        expect(belt.explicit).toEqual([
            "+(40-55) to Strength",
            "+(40-55) to Dexterity",
            "+(50-60) to maximum Life",
            "(20-30)% increased Damage with Hits against Rare monsters",
            "When you Kill a Rare monster, you gain its Modifiers for 60 seconds",
        ]);
        expect(belt.possible).toEqual([]);
        expect(catalog.items["replica headhunter"][0]!.explicit).toContain(
            "20% chance when you Kill a Magic Monster to gain its Modifiers for 60 seconds",
        );
        const corrupted = uniqueModifierLines(
            catalog.items.headhunter,
            "Leather Belt",
            undefined,
            true,
        );
        expect(corrupted.implicit).toEqual([]);
        expect(corrupted.explicit).toEqual(belt.explicit);
        expect(uniqueNameKey(" Tasalio’s Sign ")).toBe("tasalio's sign");
        expect(catalog.items["tasalio's sign"][0]!.explicit.length).toBeGreaterThan(0);
    });

    it("uses the market's variant labels and keeps independent rolls available", () => {
        const voices = uniqueModifierLines(
            catalog.items.voices,
            "Large Cluster Jewel",
            "1 passive",
            false,
        );
        expect(voices.explicit).toContain("Adds 1 Small Passive Skill which grants nothing");
        expect(voices.possible).toEqual([]);
        const tombfist = uniqueModifierLines(
            catalog.items.tombfist,
            "Steelscale Gauntlets",
            "2 Jewels",
            false,
        );
        expect(tombfist.explicit).toContain("(5-10)% increased Attack Speed");
        expect(tombfist.explicit).toContain("Has 2 Abyssal Sockets");
        expect(tombfist.possible).not.toContain("Has 1 Abyssal Socket");
        expect(tombfist.possible).toContain(
            "With a Searching Eye Jewel Socketed, Attacks have 25% chance to grant Onslaught On Kill",
        );
    });

    it("filters legacy versions and bases before classifying guaranteed and optional rolls", () => {
        const definitions = parseUniqueRolls(
            `[[
Example
Source: Vendor Recipe
{version:1}Old Base
{version:2}New Base
Version: Pre 3.30.0
Version: Current
Variant: Fire
Variant: Cold
Selected Variant: 1
Implicits: 2
{version:1}+10 to Armour
{version:2}{tags:resource}+(10-20) to maximum Life
{version:1}Legacy effect
{version:2}Gain a bonus
while stationary
{variant:1}+(-10-20)% to Fire Resistance
{variant:2}+(10-20)% to Cold Resistance
]]`,
            uniqueBaseNames(["Old Base", "New Base"]),
        ).map(({ rolls }) => rolls);
        expect(uniqueModifierLines(definitions, "New Base", undefined, false)).toEqual({
            implicit: ["+(10-20) to maximum Life"],
            explicit: ["Gain a bonus while stationary"],
            possible: ["+(-10-20)% to Fire Resistance", "+(10-20)% to Cold Resistance"],
        });
        expect(uniqueModifierLines(definitions, "New Base", "Cold", false).explicit).toEqual([
            "Gain a bonus while stationary",
            "+(10-20)% to Cold Resistance",
        ]);
        expect(uniqueModifierLines(definitions, "Old Base", undefined, false)).toEqual({
            implicit: [],
            explicit: [],
            possible: [],
        });
    });
});
