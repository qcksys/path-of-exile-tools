import * as queries from "~/db/queries/watch-lists.queries";
import { marketExchangeItem } from "~/lib/market-exchange.server";
import {
    addWatchEntry,
    createWatchList,
    deleteWatchList,
    EMPTY_WATCH_LISTS,
    removeWatchEntry,
    updateWatchList,
    WatchListError,
} from "~/lib/watch-lists";
import {
    type AddWatchEntry,
    type CreateWatchList,
    type RemoveWatchEntry,
    type UpdateWatchList,
    type WatchEntry,
    type WatchListGame,
    type WatchLists,
    watchListsSchema,
} from "~/schemas/watch-lists";
import { OperationError } from "./errors";
import type { OperationContext } from "./operation";

function owner(context: OperationContext) {
    if (!context.caller) throw new OperationError("Authentication required.", 401);
    return context.caller.id;
}

function exchangeName(game: WatchListGame, itemId: string) {
    const item = marketExchangeItem(game === "poe2" ? "poe2" : "pc", itemId);
    if (!item) throw new OperationError(`Unknown ${game} exchange item ${itemId}.`);
    return item.name;
}

/** The entry with its exchange names from the game catalog rather than the caller. */
function catalogEntry(game: WatchListGame, entry: WatchEntry): WatchEntry {
    if (entry.kind === "exchange") return { ...entry, name: exchangeName(game, entry.itemId) };
    if (entry.kind === "pair")
        return {
            ...entry,
            name: exchangeName(game, entry.itemId),
            quoteName: exchangeName(game, entry.quoteId),
        };
    return entry;
}

function checkIcon(game: WatchListGame, icon: string | null | undefined) {
    if (icon?.startsWith("Metadata/")) exchangeName(game, icon);
}

function gameOf(lists: WatchLists, id: string) {
    const game = lists.lists.find((list) => list.id === id)?.game;
    if (game) return game;
    if (id === "favorites-poe1") return "poe1";
    if (id === "favorites-poe2") return "poe2";
    throw new OperationError("Watch list not found.", 404);
}

function apply<T>(change: () => T) {
    try {
        return change();
    } catch (error) {
        if (error instanceof WatchListError) throw new OperationError(error.message, error.status);
        throw error;
    }
}

/** Applies a change to the caller's lists under a lock on their row. */
async function edit<T extends { lists: WatchLists }>(
    context: OperationContext,
    change: (lists: WatchLists) => T,
): Promise<T> {
    const userId = owner(context);
    return context.db.transaction(async (db) => {
        await queries.ensureWatchListRow(db, userId);
        const row = await queries.getWatchListRow(db, userId, true);
        if (!row) throw new OperationError("Watch lists are unavailable.", 404);
        const result = apply(() => change(row.lists));
        await queries.updateWatchListRow(db, userId, watchListsSchema.parse(result.lists));
        return result;
    });
}

export async function getWatchLists(context: OperationContext) {
    const row = await queries.getWatchListRow(context.db, owner(context));
    return { lists: row?.lists ?? EMPTY_WATCH_LISTS };
}

export function createAccountWatchList(context: OperationContext, input: CreateWatchList) {
    checkIcon(input.game, input.icon);
    return edit(context, (lists) => {
        const created = createWatchList(lists, input);
        return { lists: created.state, list: created.list };
    });
}

export function updateAccountWatchList(context: OperationContext, input: UpdateWatchList) {
    return edit(context, (lists) => {
        checkIcon(gameOf(lists, input.id), input.icon);
        return { lists: updateWatchList(lists, input) };
    });
}

export function deleteAccountWatchList(context: OperationContext, id: string) {
    return edit(context, (lists) => ({ lists: deleteWatchList(lists, id) }));
}

export function addAccountWatchEntry(context: OperationContext, input: AddWatchEntry) {
    return edit(context, (lists) => ({
        lists: addWatchEntry(lists, {
            listId: input.listId,
            entry: catalogEntry(gameOf(lists, input.listId), input.entry),
        }),
    }));
}

export function removeAccountWatchEntry(context: OperationContext, input: RemoveWatchEntry) {
    return edit(context, (lists) => ({ lists: removeWatchEntry(lists, input) }));
}
