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
