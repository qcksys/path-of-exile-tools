import { describe, expect, it } from "vite-plus/test";
import {
    addWatchEntry,
    createWatchList,
    deleteWatchList,
    EMPTY_WATCH_LISTS,
    favoritesListId,
    removeWatchEntry,
    stashWatchEntry,
    updateWatchList,
    WatchListError,
    watchEntryRef,
    watchListEntries,
    watchListIcon,
    watchListsFor,
} from "~/lib/watch-lists";
import {
    WATCH_LIST_ENTRIES_MAX,
    WATCH_LISTS_MAX,
    type WatchEntry,
    type WatchLists,
    watchListsSchema,
} from "~/schemas/watch-lists";

const divine: WatchEntry = {
    kind: "exchange",
    itemId: "Metadata/Items/Currency/CurrencyModValues",
    name: "Divine Orb",
};
const chaos: WatchEntry = {
    kind: "exchange",
    itemId: "Metadata/Items/Currency/CurrencyRerollRare",
    name: "Chaos Orb",
};
const divineChaos: WatchEntry = {
    kind: "pair",
    itemId: divine.itemId,
    quoteId: chaos.itemId,
    name: "Divine Orb",
    quoteName: "Chaos Orb",
};
const headhunter = stashWatchEntry({
    itemKey: "Headhunter",
    identified: true,
    corrupted: false,
    signatureKind: "",
    signatureValue: "",
    name: "Headhunter",
    iconAsset: "Art/2DItems/Belts/Headhunter.dds",
});

function expectRefusal(change: () => unknown, status: number, message: RegExp) {
    try {
        change();
    } catch (error) {
        expect(error).toBeInstanceOf(WatchListError);
        expect((error as WatchListError).status).toBe(status);
        expect((error as WatchListError).message).toMatch(message);
        return;
    }
    throw new Error("Expected a refusal");
}

describe("watch lists", () => {
    it("shows each game's Favorites first and creates it on the first add", () => {
        expect(watchListsFor(EMPTY_WATCH_LISTS, "poe1")).toEqual([
            expect.objectContaining({ id: "favorites-poe1", favorite: true, entries: [] }),
        ]);
        let state = createWatchList(
            EMPTY_WATCH_LISTS,
            { game: "poe1", name: "Flips", icon: null },
            "a",
        ).state;
        state = addWatchEntry(state, { listId: favoritesListId("poe1"), entry: divine });
        expect(watchListsFor(state, "poe1").map((list) => list.id)).toEqual([
            "favorites-poe1",
            "a",
        ]);
        expect(watchListsFor(state, "poe2").map((list) => list.id)).toEqual(["favorites-poe2"]);
        expect(watchListsSchema.parse(state)).toEqual(state);
    });

    it("adds an entry once per list and removes it by its reference", () => {
        const listId = favoritesListId("poe1");
        let state = addWatchEntry(EMPTY_WATCH_LISTS, { listId, entry: divine });
        state = addWatchEntry(state, { listId, entry: divineChaos });
        state = addWatchEntry(state, { listId, entry: { ...divine, name: "Renamed" } });
        state = addWatchEntry(state, { listId, entry: headhunter });
        expect(state.lists[0]!.entries).toEqual([divine, divineChaos, headhunter]);
        // The reversed pair is a different rate, so it is its own entry.
        state = addWatchEntry(state, {
            listId,
            entry: { ...divineChaos, itemId: chaos.itemId, quoteId: divine.itemId },
        });
        expect(state.lists[0]!.entries).toHaveLength(4);
        state = removeWatchEntry(state, { listId, entry: watchEntryRef(divineChaos) });
        state = removeWatchEntry(state, { listId, entry: watchEntryRef(chaos) });
        expect(state.lists[0]!.entries.map((entry) => entry.kind)).toEqual([
            "exchange",
            "stash",
            "pair",
        ]);
    });

    it("removes from a Favorites list not yet created without creating it", () => {
        expect(
            removeWatchEntry(EMPTY_WATCH_LISTS, {
                listId: favoritesListId("poe2"),
                entry: watchEntryRef(divine),
            }),
        ).toBe(EMPTY_WATCH_LISTS);
        expectRefusal(
            () => removeWatchEntry(EMPTY_WATCH_LISTS, { listId: "missing", entry: divine }),
            404,
            /not found/,
        );
    });

    it("refuses stash markets on PoE 2 lists, pairs of one item, and missing lists", () => {
        expectRefusal(
            () => addWatchEntry(EMPTY_WATCH_LISTS, { listId: "favorites-poe2", entry: headhunter }),
            400,
            /exchange items and pairs only/,
        );
        expectRefusal(
            () =>
                addWatchEntry(EMPTY_WATCH_LISTS, {
                    listId: "favorites-poe1",
                    entry: { ...divineChaos, quoteId: divine.itemId },
                }),
            400,
            /two different items/,
        );
        expectRefusal(
            () => addWatchEntry(EMPTY_WATCH_LISTS, { listId: "missing", entry: divine }),
            404,
            /not found/,
        );
    });

    it("renames lists and changes icons, but never deletes Favorites", () => {
        let state = addWatchEntry(EMPTY_WATCH_LISTS, { listId: "favorites-poe1", entry: chaos });
        state = createWatchList(state, { game: "poe1", name: "Flips", icon: null }, "flips").state;
        state = updateWatchList(state, { id: "flips", name: "Bulk flips", icon: divine.itemId });
        expect(state.lists[1]).toMatchObject({ name: "Bulk flips", icon: divine.itemId });
        state = updateWatchList(state, { id: "flips", icon: null });
        expect(state.lists[1]).toMatchObject({ name: "Bulk flips", icon: null });
        expectRefusal(() => deleteWatchList(state, "favorites-poe1"), 409, /cannot be deleted/);
        expect(deleteWatchList(state, "flips").lists.map((list) => list.id)).toEqual([
            "favorites-poe1",
        ]);
        expectRefusal(
            () => createWatchList(state, { game: "poe1", name: "Copy", icon: null }, "flips"),
            409,
            /already exists/,
        );
    });

    it("limits lists and entries", () => {
        const full: WatchLists = {
            format: 1,
            lists: Array.from({ length: WATCH_LISTS_MAX }, (_, index) => ({
                id: `list-${index}`,
                game: "poe1" as const,
                name: `List ${index}`,
                icon: null,
                favorite: false,
                entries: [],
            })),
        };
        expectRefusal(
            () => createWatchList(full, { game: "poe1", name: "One more", icon: null }),
            400,
            /at most/,
        );
        // Favorites does not exist yet, so adding to it would be one list too many.
        expectRefusal(
            () => addWatchEntry(full, { listId: "favorites-poe1", entry: divine }),
            400,
            /at most/,
        );
        const entries = Array.from({ length: WATCH_LIST_ENTRIES_MAX }, (_, index) => ({
            ...divine,
            itemId: `Metadata/Items/Currency/Example${index}`,
        }));
        const crowded: WatchLists = {
            format: 1,
            lists: [{ ...full.lists[0]!, entries }],
        };
        expectRefusal(
            () => addWatchEntry(crowded, { listId: "list-0", entry: chaos }),
            400,
            /at most/,
        );
        // An entry already on a full list is not a new one.
        expect(addWatchEntry(crowded, { listId: "list-0", entry: entries[0]! })).toBe(crowded);
    });

    it("shows the chosen icon, else the first entry's art", () => {
        let state = createWatchList(
            EMPTY_WATCH_LISTS,
            { game: "poe1", name: "Uniques", icon: null },
            "u",
        ).state;
        expect(watchListIcon(state.lists[0]!)).toBeNull();
        state = addWatchEntry(state, { listId: "u", entry: headhunter });
        state = addWatchEntry(state, { listId: "u", entry: divine });
        expect(watchListIcon(state.lists[0]!)).toBe("Art/2DItems/Belts/Headhunter.dds");
        state = updateWatchList(state, { id: "u", icon: chaos.itemId });
        expect(watchListIcon(state.lists[0]!)).toBe(chaos.itemId);
    });

    it("prices each distinct entry of a game's lists once", () => {
        let state = addWatchEntry(EMPTY_WATCH_LISTS, { listId: "favorites-poe1", entry: divine });
        state = createWatchList(state, { game: "poe1", name: "Flips", icon: null }, "flips").state;
        state = addWatchEntry(state, { listId: "flips", entry: divine });
        state = addWatchEntry(state, { listId: "flips", entry: headhunter });
        state = addWatchEntry(state, { listId: "favorites-poe2", entry: chaos });
        expect(watchListEntries(state, "poe1")).toEqual([
            { kind: "exchange", itemId: divine.itemId },
            watchEntryRef(headhunter),
        ]);
        expect(watchListEntries(state, "poe2")).toEqual([
            { kind: "exchange", itemId: chaos.itemId },
        ]);
    });

    it("keeps stash art only from the item art folders", () => {
        const row = {
            itemKey: "Example",
            identified: true,
            corrupted: false,
            signatureKind: "",
            signatureValue: "",
            name: "",
            iconAsset: "https://example.invalid/track.png",
        };
        expect(stashWatchEntry(row)).toMatchObject({ name: "Example", iconAsset: null });
        expect(stashWatchEntry({ ...row, iconAsset: "2DItems/Rings/Ring1" })).toMatchObject({
            iconAsset: "2DItems/Rings/Ring1",
        });
    });
});
