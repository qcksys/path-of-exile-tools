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

/** An open room as a Chronicle lists it, such as `Locus of Corruption (Tier 3)`; tier 0 has none. */
export function parseTempleRoom(room: string) {
    const match = /^(.+) \(Tier ([1-3])\)$/.exec(room);
    return match ? { name: match[1]!, tier: Number(match[2]) } : { name: room, tier: 0 };
}

const apexMarket = new RegExp(`^${TEMPLE_APEX} · Area level (\\d+)(?: \\+ (.+))?$`);

/** An open-room market's rooms, and the Apex's area level when the market is split by one. */
export function parseTempleRoomMarket(value: string): {
    apexLevel?: TempleApexLevel;
    rooms: string[];
} {
    const match = apexMarket.exec(value);
    const apexLevel = TEMPLE_APEX_LEVELS.find((level) => level === Number(match?.[1]));
    if (!match || !apexLevel) return { rooms: [value] };
    return { apexLevel, rooms: match[2] ? [TEMPLE_APEX, match[2]] : [TEMPLE_APEX] };
}

const descriptions = new Map(
    data.rooms.map((room) => [`${room.name} ${room.tier}`, room.description]),
);

/**
 * The game client's description of an open room, line by line. Rooms the client does not
 * describe, such as the Apex, have none.
 */
export function templeRoomDescription(room: string) {
    const { name, tier } = parseTempleRoom(room);
    return (descriptions.get(`${name} ${tier}`) ?? "").split("\n").filter(Boolean);
}
