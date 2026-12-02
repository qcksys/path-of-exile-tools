import { z } from "zod";
import {
    addWatchEntrySchema,
    createWatchListSchema,
    removeWatchEntrySchema,
    updateWatchListSchema,
    watchListIdSchema,
    watchListSchema,
    watchListsSchema,
} from "~/schemas/watch-lists";
import { defineOperation, EmptySchema } from "./operation";
import {
    addAccountWatchEntry,
    createAccountWatchList,
    deleteAccountWatchList,
    getWatchLists,
    removeAccountWatchEntry,
    updateAccountWatchList,
} from "./watch-lists.server";

const State = z.object({ lists: watchListsSchema.meta({ id: "WatchLists" }) });
const common = {
    family: "watch-lists",
    ui: "/1/market/lists",
    access: "account",
    method: "post",
    readOnly: false,
} as const;

export const watchListOperations = [
    defineOperation({
        ...common,
        path: "/get",
        name: "get_watch_lists",
        method: "get",
        readOnly: true,
        description:
            "Read the authenticated account's market watch lists for both games: each list's name, icon and tracked exchange items, exchange pairs and PoE 1 stash markets. Price them with get_watch_list_prices. Does not read browser-local lists.",
        input: EmptySchema,
        output: State,
        execute: (_, context) => getWatchLists(context),
    }),
    defineOperation({
        ...common,
        path: "/create",
        name: "create_watch_list",
        description:
            "Create an empty named watch list for one game on the authenticated account. Without an icon the list shows its first entry's art.",
        input: createWatchListSchema,
        output: State.extend({ list: watchListSchema }),
        execute: (input, context) => createAccountWatchList(context, input),
    }),
    defineOperation({
        ...common,
        path: "/update",
        name: "update_watch_list",
        description:
            "Rename an owned watch list or change its icon; a null icon goes back to the first entry's art.",
        input: updateWatchListSchema,
        output: State,
        execute: (input, context) => updateAccountWatchList(context, input),
    }),
    defineOperation({
        ...common,
        path: "/delete",
        name: "delete_watch_list",
        description:
            "Delete an owned watch list and its entries. The built-in Favorites lists cannot be deleted.",
        input: z.strictObject({ id: watchListIdSchema }),
        output: State,
        execute: ({ id }, context) => deleteAccountWatchList(context, id),
    }),
    defineOperation({
        ...common,
        path: "/entries/add",
        name: "add_watch_list_entry",
        description:
            "Add an exchange item, an exchange pair or a PoE 1 stash market to the end of an owned watch list. Adding an entry already on the list changes nothing. Exchange names come from the game catalog; unknown exchange items are refused.",
        input: addWatchEntrySchema,
        output: State,
        execute: (input, context) => addAccountWatchEntry(context, input),
    }),
    defineOperation({
        ...common,
        path: "/entries/remove",
        name: "remove_watch_list_entry",
        description:
            "Remove an entry from an owned watch list; removing one not on it changes nothing.",
        input: removeWatchEntrySchema,
        output: State,
        execute: (input, context) => removeAccountWatchEntry(context, input),
    }),
];
