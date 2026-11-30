import type { TooltipItem } from "~/components/item-tooltip";
import { templeRoomDetails } from "~/lib/temple-rooms";

/** A Chronicle of Atzoatl market's tooltip item, with what each room it trades by contains. */
export function withTempleRoomDetails<Item extends TooltipItem>(item: Item): Item {
    const rooms = templeRoomDetails(item.signatureKind, item.signatureValue ?? "");
    if (!rooms.length) return item;
    return {
        ...item,
        details: rooms.map(({ room, lines }) => (
            <p key={room} className="text-[var(--item-mod)]">
                <span className="block text-xs text-muted-foreground">{room}</span>
                {lines.join("\n")}
            </p>
        )),
    };
}
