import {
    type AddWatchEntry,
    type CreateWatchList,
    type RemoveWatchEntry,
    type UpdateWatchList,
    WATCH_ART_ASSET,
    WATCH_LIST_ENTRIES_MAX,
    WATCH_LISTS_MAX,
    type WatchEntry,
    type WatchEntryRef,
    type WatchList,
    type WatchListGame,
    type WatchLists,
} from "~/schemas/watch-lists";

export const EMPTY_WATCH_LISTS: WatchLists = { format: 1, lists: [] };

/** A watch-list change that the caller cannot make, such as adding to a missing list. */
export class WatchListError extends Error {
    constructor(
        message: string,
        public readonly status: 400 | 404 | 409 = 400,
    ) {
        super(message);
    }
}

export function favoritesListId(game: WatchListGame) {
    return `favorites-${game}`;
}

function favoritesList(game: WatchListGame): WatchList {
    return {
        id: favoritesListId(game),
        game,
        name: "Favorites",
        icon: null,
        favorite: true,
        entries: [],
    };
}

/** An entry's identity: two entries with the same key track the same market. */
export function watchEntryKey(entry: WatchEntryRef) {
    switch (entry.kind) {
        case "exchange":
            return `exchange:${entry.itemId}`;
        case "pair":
            return `pair:${entry.itemId}|${entry.quoteId}`;
        case "stash":
            return [
                "stash",
                entry.itemKey,
                entry.identified,
                entry.corrupted,
                entry.signatureKind,
                entry.signatureValue,
            ].join(":");
    }
}

/** The game's lists, Favorites first (shown empty before anything is added to it). */
export function watchListsFor(state: WatchLists, game: WatchListGame): WatchList[] {
    const lists = state.lists.filter((list) => list.game === game);
    const favorites = lists.find((list) => list.favorite) ?? favoritesList(game);
    return [favorites, ...lists.filter((list) => !list.favorite)];
}

/** The list's icon: its chosen one, else the first entry's exchange item or stash art. */
export function watchListIcon(list: WatchList): string | null {
    if (list.icon) return list.icon;
    const first = list.entries[0];
    if (!first) return null;
    return first.kind === "stash" ? first.iconAsset : first.itemId;
}

export function isWatched(list: WatchList, entry: WatchEntryRef) {
    const key = watchEntryKey(entry);
    return list.entries.some((existing) => watchEntryKey(existing) === key);
}

function findList(state: WatchLists, id: string) {
    const list = state.lists.find((entry) => entry.id === id);
    if (!list) throw new WatchListError("Watch list not found.", 404);
    return list;
}

function replaceList(state: WatchLists, list: WatchList): WatchLists {
    return { ...state, lists: state.lists.map((entry) => (entry.id === list.id ? list : entry)) };
}

export function createWatchList(
    state: WatchLists,
    input: CreateWatchList,
    id: string = crypto.randomUUID(),
): { state: WatchLists; list: WatchList } {
    if (state.lists.length >= WATCH_LISTS_MAX)
        throw new WatchListError(`You can keep at most ${WATCH_LISTS_MAX} watch lists.`);
    if (state.lists.some((list) => list.id === id))
        throw new WatchListError("A watch list with this ID already exists.", 409);
    const list: WatchList = {
        id,
        game: input.game,
        name: input.name,
        icon: input.icon,
        favorite: false,
        entries: [],
    };
    return { state: { ...state, lists: [...state.lists, list] }, list };
}

export function updateWatchList(state: WatchLists, input: UpdateWatchList): WatchLists {
    const list = findList(state, input.id);
    return replaceList(state, {
        ...list,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.icon === undefined ? {} : { icon: input.icon }),
    });
}

export function deleteWatchList(state: WatchLists, id: string): WatchLists {
    const list = findList(state, id);
    if (list.favorite) throw new WatchListError("Favorites cannot be deleted.", 409);
    return { ...state, lists: state.lists.filter((entry) => entry.id !== id) };
}

/** Adds an entry to the end of a list; adding one already there leaves the list unchanged. */
export function addWatchEntry(state: WatchLists, { listId, entry }: AddWatchEntry): WatchLists {
    let lists = state;
    const game = (["poe1", "poe2"] as const).find((id) => favoritesListId(id) === listId);
    if (game && !state.lists.some((list) => list.id === listId)) {
        if (state.lists.length >= WATCH_LISTS_MAX)
            throw new WatchListError(`You can keep at most ${WATCH_LISTS_MAX} watch lists.`);
        lists = { ...state, lists: [favoritesList(game), ...state.lists] };
    }
    const list = findList(lists, listId);
    if (list.game === "poe2" && entry.kind === "stash")
        throw new WatchListError("PoE 2 lists track exchange items and pairs only.");
    if (entry.kind === "pair" && entry.itemId === entry.quoteId)
        throw new WatchListError("A pair needs two different items.");
    if (isWatched(list, entry)) return lists;
    if (list.entries.length >= WATCH_LIST_ENTRIES_MAX)
        throw new WatchListError(`A watch list holds at most ${WATCH_LIST_ENTRIES_MAX} entries.`);
    return replaceList(lists, { ...list, entries: [...list.entries, entry] });
}

export function removeWatchEntry(
    state: WatchLists,
    { listId, entry }: RemoveWatchEntry,
): WatchLists {
    const list = state.lists.find((existing) => existing.id === listId);
    // Favorites exists only once something is added to it, so removing from it is a no-op until then.
    if (!list && (listId === favoritesListId("poe1") || listId === favoritesListId("poe2")))
        return state;
    const found = list ?? findList(state, listId);
    const key = watchEntryKey(entry);
    return replaceList(state, {
        ...found,
        entries: found.entries.filter((existing) => watchEntryKey(existing) !== key),
    });
}

/** Every distinct entry of the game's lists, in list order. */
export function watchListEntries(state: WatchLists, game: WatchListGame): WatchEntryRef[] {
    const seen = new Map<string, WatchEntryRef>();
    for (const list of watchListsFor(state, game))
        for (const entry of list.entries) {
            const key = watchEntryKey(entry);
            if (!seen.has(key)) seen.set(key, watchEntryRef(entry));
        }
    return [...seen.values()];
}

/** A stash market row's entry; art outside the item art folders is left out. */
export function stashWatchEntry(row: {
    itemKey: string;
    identified: boolean;
    corrupted: boolean;
    signatureKind: string;
    signatureValue: string;
    name: string | null;
    iconAsset: string | null;
}): WatchEntry {
    const art = row.iconAsset && row.iconAsset.length <= 255 ? row.iconAsset : null;
    return {
        kind: "stash",
        itemKey: row.itemKey,
        identified: Boolean(row.identified),
        corrupted: Boolean(row.corrupted),
        signatureKind: row.signatureKind,
        signatureValue: row.signatureValue,
        name: (row.name || row.itemKey).slice(0, 200),
        iconAsset: art && WATCH_ART_ASSET.test(art) ? art : null,
    };
}

/** An entry without its display names. */
export function watchEntryRef(entry: WatchEntryRef): WatchEntryRef {
    switch (entry.kind) {
        case "exchange":
            return { kind: "exchange", itemId: entry.itemId };
        case "pair":
            return { kind: "pair", itemId: entry.itemId, quoteId: entry.quoteId };
        case "stash":
            return {
                kind: "stash",
                itemKey: entry.itemKey,
                identified: entry.identified,
                corrupted: entry.corrupted,
                signatureKind: entry.signatureKind,
                signatureValue: entry.signatureValue,
            };
    }
}
