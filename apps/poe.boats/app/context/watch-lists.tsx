import {
    createContext,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
} from "react";
import { toast } from "sonner";
import { z } from "zod";
import { authClient } from "~/lib/auth.client";
import {
    addWatchEntry,
    createWatchList,
    deleteWatchList,
    EMPTY_WATCH_LISTS,
    removeWatchEntry,
    updateWatchList,
} from "~/lib/watch-lists";
import {
    type CreateWatchList,
    type UpdateWatchList,
    type WatchEntry,
    type WatchEntryRef,
    type WatchList,
    type WatchLists,
    watchListSchema,
    watchListsSchema,
} from "~/schemas/watch-lists";

export const WATCH_LISTS_STORAGE_KEY = "poe-boats:watch-lists:v1";

/** Where the lists live: the signed-in account, or this browser while signed out. */
export type WatchListsMode = "loading" | "local" | "account";

interface WatchListsValue {
    mode: WatchListsMode;
    lists: WatchLists;
    add: (listId: string, entry: WatchEntry) => Promise<boolean>;
    remove: (listId: string, entry: WatchEntryRef) => Promise<boolean>;
    create: (input: CreateWatchList, first?: WatchEntry) => Promise<WatchList | undefined>;
    update: (input: UpdateWatchList) => Promise<boolean>;
    delete: (id: string) => Promise<boolean>;
}

const WATCH_LISTS_CONTEXT = createContext<WatchListsValue | null>(null);

const responseSchema = z.object({ lists: watchListsSchema, list: watchListSchema.optional() });

async function request(path: string, input?: unknown) {
    const response = await fetch(`/api/v1/watch-lists${path}`, {
        method: input === undefined ? "GET" : "POST",
        ...(input === undefined
            ? {}
            : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }),
        cache: "no-store",
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const message = z.object({ error: z.string() }).safeParse(body);
        throw new Error(
            response.status === 401
                ? "Sign in again to change your watch lists."
                : message.success
                  ? message.data.error
                  : "Watch lists are unavailable. Try again shortly.",
        );
    }
    return responseSchema.parse(body);
}

function loadLocal(): WatchLists {
    try {
        const raw = localStorage.getItem(WATCH_LISTS_STORAGE_KEY);
        return raw ? watchListsSchema.parse(JSON.parse(raw)) : EMPTY_WATCH_LISTS;
    } catch {
        toast.error("Your browser's watch lists could not be read. Starting empty.");
        return EMPTY_WATCH_LISTS;
    }
}

/**
 * The browser's session. `auth.client.ts` is left out of the server bundle, so a server render
 * sees a pending session, as the browser's first render does.
 */
const useSession: () => {
    data: { user: { id: string } } | null;
    isPending: boolean;
} = authClient?.useSession ?? (() => ({ data: null, isPending: true }));

function report(error: unknown) {
    toast.error(error instanceof Error ? error.message : String(error));
    return false;
}

/**
 * Market watch lists for the pages inside it. Signed in, they are the account's (read and
 * changed through the watch-list operations); signed out, this browser's local storage, changed
 * with the same rules. Signing in does not copy browser lists to the account.
 */
export function WatchListsProvider({ children }: { children: ReactNode }) {
    const session = useSession();
    const userId = session.data?.user.id;
    const [mode, setMode] = useState<WatchListsMode>("loading");
    const [lists, setLists] = useState<WatchLists>(EMPTY_WATCH_LISTS);

    useEffect(() => {
        if (session.isPending) return;
        if (!userId) {
            setLists(loadLocal());
            setMode("local");
            const sync = (event: StorageEvent) => {
                if (event.key === WATCH_LISTS_STORAGE_KEY) setLists(loadLocal());
            };
            window.addEventListener("storage", sync);
            return () => window.removeEventListener("storage", sync);
        }
        let active = true;
        setMode("loading");
        request("/get")
            .then((result) => {
                if (!active) return;
                setLists(result.lists);
                setMode("account");
            })
            .catch((error: unknown) => {
                if (active) report(error);
            });
        return () => {
            active = false;
        };
    }, [userId, session.isPending]);

    /** Changes local lists with `local`, or account lists through the operation at `path`. */
    const change = useCallback(
        async <T,>(
            local: (state: WatchLists) => { lists: WatchLists; result: T },
            path: string,
            input: unknown,
            remote: (response: z.infer<typeof responseSchema>) => T,
        ): Promise<T | undefined> => {
            try {
                if (mode === "account") {
                    const response = await request(path, input);
                    setLists(response.lists);
                    return remote(response);
                }
                if (mode !== "local") throw new Error("Watch lists are still loading.");
                // Stored lists, not the render's: they include a list just created and other tabs' edits.
                const next = local(loadLocal());
                localStorage.setItem(WATCH_LISTS_STORAGE_KEY, JSON.stringify(next.lists));
                setLists(next.lists);
                return next.result;
            } catch (error) {
                report(error);
                return undefined;
            }
        },
        [mode],
    );

    const value = useMemo<WatchListsValue>(
        () => ({
            mode,
            lists,
            add: async (listId, entry) =>
                (await change(
                    (state) => ({ lists: addWatchEntry(state, { listId, entry }), result: true }),
                    "/entries/add",
                    { listId, entry },
                    () => true,
                )) ?? false,
            remove: async (listId, entry) =>
                (await change(
                    (state) => ({
                        lists: removeWatchEntry(state, { listId, entry }),
                        result: true,
                    }),
                    "/entries/remove",
                    { listId, entry },
                    () => true,
                )) ?? false,
            create: async (input, first) => {
                const list = await change(
                    (state) => {
                        const created = createWatchList(state, input);
                        return { lists: created.state, result: created.list };
                    },
                    "/create",
                    input,
                    (response) => response.list,
                );
                if (list && first) await value.add(list.id, first);
                return list;
            },
            update: async (input) =>
                (await change(
                    (state) => ({ lists: updateWatchList(state, input), result: true }),
                    "/update",
                    input,
                    () => true,
                )) ?? false,
            delete: async (id) =>
                (await change(
                    (state) => ({ lists: deleteWatchList(state, id), result: true }),
                    "/delete",
                    { id },
                    () => true,
                )) ?? false,
        }),
        [mode, lists, change],
    );
    return <WATCH_LISTS_CONTEXT.Provider value={value}>{children}</WATCH_LISTS_CONTEXT.Provider>;
}

export function useWatchLists() {
    const value = useContext(WATCH_LISTS_CONTEXT);
    if (!value) throw new Error("useWatchLists must be used inside WatchListsProvider.");
    return value;
}

/** The watch lists, or null outside WatchListsProvider, where list buttons are left out. */
export function useOptionalWatchLists() {
    return useContext(WATCH_LISTS_CONTEXT);
}
