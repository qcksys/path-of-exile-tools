import { describe, expect, it } from "vite-plus/test";
import data from "../data/temple-rooms-poe1.json" with { type: "json" };
import {
    apexRoomMarket,
    parseTempleRoom,
    parseTempleRoomMarket,
    templeRoomDescription,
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
    ])("parse %j", (value, parsed) => {
        expect(parseTempleRoomMarket(value)).toEqual(parsed);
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
    });
});
