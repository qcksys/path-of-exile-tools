import {
    apexRoomMarket,
    parseTempleRoomMarket,
    TEMPLE_APEX,
    TEMPLE_APEX_LEVELS,
    type TempleApexLevel,
    templeRoomDescription,
} from "@poe-tools/market";
import { BOSS_ENCOUNTERS } from "~/data/boss-encounters";

export type TempleRoomDetail = { room: string; lines: string[] };

/** The client leaves the Apex undescribed; the boss rota says whom its area levels lead to. */
function apexLines(level?: TempleApexLevel) {
    return (level ? [level] : TEMPLE_APEX_LEVELS).flatMap((areaLevel) => {
        const boss = Object.values(BOSS_ENCOUNTERS).find((encounter) =>
            encounter.entries.some(([name]) => name === apexRoomMarket(areaLevel)),
        );
        return boss ? [`Area level ${areaLevel}: ${boss.name}`] : [];
    });
}

export type TempleMarketFields = { apex?: string; room?: string; soulCores?: string };

/**
 * A Chronicle of Atzoatl market's fields as text: the open Apex's area level, the room it trades by
 * (for a `temple` market, its tier 3 crafting rooms), and its band of Soul Core chance.
 */
export function templeMarketFields(kind: string | undefined, value: string): TempleMarketFields {
    if (kind === "temple") return { room: `Crafting: ${value || "none"}` };
    if (kind !== "temple-room") return {};
    const { apexLevel, soulCoreBand, rooms } = parseTempleRoomMarket(value);
    return {
        apex: apexLevel
            ? `Area level ${apexLevel}`
            : rooms.includes(TEMPLE_APEX)
              ? "Any area level"
              : undefined,
        room: rooms.find((room) => room !== TEMPLE_APEX),
        soulCores: soulCoreBand,
    };
}

/**
 * What each room of a Chronicle of Atzoatl market contains: the open rooms of a `temple-room`
 * market, or the tier 3 crafting rooms a `temple` market lists. Rooms without a description are
 * left out.
 */
export function templeRoomDetails(kind: string | undefined, value: string): TempleRoomDetail[] {
    let rooms: string[];
    let apexLevel: TempleApexLevel | undefined;
    if (kind === "temple-room") ({ rooms, apexLevel } = parseTempleRoomMarket(value));
    else if (kind === "temple" && value)
        rooms = value.split(", ").map((room) => `${room} (Tier 3)`);
    else return [];
    return rooms
        .map((room) => ({
            room,
            lines: room === TEMPLE_APEX ? apexLines(apexLevel) : templeRoomDescription(room),
        }))
        .filter(({ lines }) => lines.length);
}
