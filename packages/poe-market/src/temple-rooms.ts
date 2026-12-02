import data from "../data/temple-rooms-poe1.json" with { type: "json" };

export const TEMPLE_CHRONICLE = "Chronicle of Atzoatl";
export const TEMPLE_APEX = "Apex of Atzoatl";
/** Area levels at which an open Apex trades as its own market: Atziri's and Uber Atziri's. */
export const TEMPLE_APEX_LEVELS = [83, 84] as const;
export type TempleApexLevel = (typeof TEMPLE_APEX_LEVELS)[number];

/**
 * The open-room market of a temple whose Apex is open at this area level or, with `room`, of one
 * that also has that tier 3 room open: `Apex of Atzoatl · Area level 83 + Locus of Corruption (Tier 3)`.
 */
export function apexRoomMarket(areaLevel: TempleApexLevel, room?: string) {
    const apex = `${TEMPLE_APEX} · Area level ${areaLevel}`;
    return room ? `${apex} + ${room}` : apex;
}

/**
 * Lower bounds of the bands of increased Soul Core chance by which an open Apex also trades; the
 * last band has no upper bound. Covens' open-Apex temples (December 2026) add 265% at the median and
 * 435% at the 90th percentile; about one in twenty add 500% or more, and those ask more.
 */
export const TEMPLE_SOUL_CORE_BANDS = [0, 100, 200, 300, 400, 500] as const;

/** The band holding a temple's increased Soul Core chance: `100–199%`, or `500%+` for the last. */
export function soulCoreBand(chance: number) {
    const index = TEMPLE_SOUL_CORE_BANDS.findLastIndex((min) => chance >= min);
    const min = TEMPLE_SOUL_CORE_BANDS[index]!;
    const next = TEMPLE_SOUL_CORE_BANDS[index + 1];
    return next === undefined ? `${min}%+` : `${min}–${next - 1}%`;
}

/** Every band's label, lowest first. */
export const TEMPLE_SOUL_CORE_BAND_LABELS = TEMPLE_SOUL_CORE_BANDS.map(soulCoreBand);

/**
 * The open-room market of a temple whose Apex is open at this area level and whose open rooms add
 * Soul Core chance in this band: `Apex of Atzoatl · Area level 83 · 200–299% increased Soul Core chance`.
 */
export function apexSoulCoreMarket(areaLevel: TempleApexLevel, band: string) {
    return `${apexRoomMarket(areaLevel)} · ${band} increased Soul Core chance`;
}

/** An open room as a Chronicle lists it, such as `Locus of Corruption (Tier 3)`; tier 0 has none. */
export function parseTempleRoom(room: string) {
    const match = /^(.+) \(Tier ([1-3])\)$/.exec(room);
    return match ? { name: match[1]!, tier: Number(match[2]) } : { name: room, tier: 0 };
}

const apexMarket = new RegExp(
    `^${TEMPLE_APEX} · Area level (\\d+)(?: \\+ (.+)| · (.+) increased Soul Core chance)?$`,
);

/**
 * An open-room market's rooms, and the Apex's area level and Soul Core chance band when the market
 * is split by them.
 */
export function parseTempleRoomMarket(value: string): {
    apexLevel?: TempleApexLevel;
    soulCoreBand?: string;
    rooms: string[];
} {
    const match = apexMarket.exec(value);
    const apexLevel = TEMPLE_APEX_LEVELS.find((level) => level === Number(match?.[1]));
    if (!match || !apexLevel) return { rooms: [value] };
    if (match[3]) return { apexLevel, soulCoreBand: match[3], rooms: [TEMPLE_APEX] };
    return { apexLevel, rooms: match[2] ? [TEMPLE_APEX, match[2]] : [TEMPLE_APEX] };
}

const roomKey = (room: string) => {
    const { name, tier } = parseTempleRoom(room);
    return `${name} ${tier}`;
};
const descriptions = new Map(
    data.rooms.map((room) => [`${room.name} ${room.tier}`, room.description]),
);
const soulCoreChances = new Map(
    data.rooms.map((room) => [`${room.name} ${room.tier}`, room.soulCoreChance]),
);

/**
 * The increased chance for Atziri to drop a Soul Core that a temple's open rooms add together,
 * from each room's mods in the game client. Rooms the client does not list add nothing.
 */
export function templeSoulCoreChance(openRooms: Iterable<string>) {
    let chance = 0;
    for (const room of openRooms) chance += soulCoreChances.get(roomKey(room)) ?? 0;
    return chance;
}

/**
 * The game client's description of an open room, line by line. Rooms the client does not
 * describe, such as the Apex, have none.
 */
export function templeRoomDescription(room: string) {
    return (descriptions.get(roomKey(room)) ?? "").split("\n").filter(Boolean);
}
