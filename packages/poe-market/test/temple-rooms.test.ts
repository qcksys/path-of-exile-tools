import { describe, expect, it } from "vite-plus/test";
import data from "../data/temple-rooms-poe1.json" with { type: "json" };
import {
    apexRoomMarket,
    apexSoulCoreMarket,
    parseTempleRoom,
    parseTempleRoomMarket,
    soulCoreBand,
    TEMPLE_SOUL_CORE_BAND_LABELS,
    templeRoomDescription,
    templeSoulCoreChance,
} from "../src/temple-rooms.ts";

describe("Apex open-room markets", () => {
    it("name the Apex's area level, alone or with a tier 3 room", () => {
        expect(apexRoomMarket(83)).toBe("Apex of Atzoatl · Area level 83");
        expect(apexRoomMarket(84, "Locus of Corruption (Tier 3)")).toBe(
            "Apex of Atzoatl · Area level 84 + Locus of Corruption (Tier 3)",
        );
    });

    it.each([
        ["Locus of Corruption (Tier 3)", { rooms: ["Locus of Corruption (Tier 3)"] }],
        ["Apex of Atzoatl", { rooms: ["Apex of Atzoatl"] }],
        [apexRoomMarket(83), { apexLevel: 83, rooms: ["Apex of Atzoatl"] }],
        [
            apexRoomMarket(84, "Doryani's Institute (Tier 3)"),
            { apexLevel: 84, rooms: ["Apex of Atzoatl", "Doryani's Institute (Tier 3)"] },
        ],
        ["Apex of Atzoatl · Area level 85", { rooms: ["Apex of Atzoatl · Area level 85"] }],
        [
            apexSoulCoreMarket(83, "200–299%"),
            { apexLevel: 83, soulCoreBand: "200–299%", rooms: ["Apex of Atzoatl"] },
        ],
    ])("parse %j", (value, parsed) => {
        expect(parseTempleRoomMarket(value)).toEqual(parsed);
    });

    it("name the Apex's area level and its band of Soul Core chance", () => {
        expect(apexSoulCoreMarket(84, "500%+")).toBe(
            "Apex of Atzoatl · Area level 84 · 500%+ increased Soul Core chance",
        );
    });
});

describe("Soul Core chance", () => {
    it("adds up each open room's chance from its mods in the client", () => {
        expect(templeSoulCoreChance(["Apex of Atzoatl", "Entrance"])).toBe(0);
        expect(templeSoulCoreChance(["Locus of Corruption (Tier 3)"])).toBe(100);
        expect(templeSoulCoreChance(["Corruption Chamber (Tier 1)"])).toBe(50);
        // The Sadist's Den's two possessing mods add 100% and 125%.
        expect(
            templeSoulCoreChance([
                "Apex of Atzoatl",
                "Locus of Corruption (Tier 3)",
                "Sadist's Den (Tier 3)",
                "Poison Garden (Tier 1)",
                "Cradle of Creation (Tier 3)",
            ]),
        ).toBe(325);
    });

    it("adds nothing for a room name the client does not list", () => {
        expect(templeSoulCoreChance(["Hall of Lords (Tier 2)", ""])).toBe(0);
    });

    it.each([
        [0, "0–99%"],
        [99, "0–99%"],
        [100, "100–199%"],
        [325, "300–399%"],
        [499, "400–499%"],
        [500, "500%+"],
        [1025, "500%+"],
    ])("puts %i%% in band %s", (chance, band) => {
        expect(soulCoreBand(chance)).toBe(band);
    });

    it("lists every band lowest first", () => {
        expect(TEMPLE_SOUL_CORE_BAND_LABELS).toEqual([
            "0–99%",
            "100–199%",
            "200–299%",
            "300–399%",
            "400–499%",
            "500%+",
        ]);
    });
});

describe("temple rooms", () => {
    it("read a room's name and tier as a Chronicle lists it", () => {
        expect(parseTempleRoom("Hall of War (Tier 3)")).toEqual({ name: "Hall of War", tier: 3 });
        expect(parseTempleRoom("Apex of Atzoatl")).toEqual({ name: "Apex of Atzoatl", tier: 0 });
    });

    it("describe each room with the client's text for its tier", () => {
        expect(templeRoomDescription("Locus of Corruption (Tier 3)")).toEqual([
            "Reduces player maximum resistances throughout the Temple.",
            "Contains an Altar of Corruption.",
        ]);
        expect(templeRoomDescription("Corruption Chamber (Tier 1)")).toEqual([
            "Reduces player maximum resistances throughout the Temple.",
        ]);
        expect(templeRoomDescription("Locus of Corruption (Tier 1)")).toEqual([]);
        expect(templeRoomDescription("Apex of Atzoatl")).toEqual([]);
    });

    it("come from the build the PoE 1 data package was extracted from", () => {
        expect(data.build).toBe("3.30.0.4.3");
        // One described tier 3 room for each of the 25 room lines.
        expect(data.rooms.filter((room) => room.tier === 3 && room.description)).toHaveLength(25);
        expect(data.soulCoreStat).toBe("map_atziri_soul_core_drop_chance_+%");
        expect(data.rooms.filter((room) => room.soulCoreChance)).toHaveLength(29);
    });
});
