import { ListPlus, ListTodo, Plus, Star } from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import { ItemArt } from "~/components/item-art";
import { Button } from "~/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogTitle,
} from "~/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { useOptionalWatchLists, useWatchLists } from "~/context/watch-lists";
import { useItemPresentations } from "~/hooks/use-item-presentations";
import { findItemPresentation, marketItemArtUrl } from "~/lib/item-presentation";
import { cn } from "~/lib/utils";
import { isWatched, watchEntryRef, watchListIcon, watchListsFor } from "~/lib/watch-lists";
import type { WatchEntry, WatchList, WatchListGame } from "~/schemas/watch-lists";

/** The art of a watch-list icon: an exchange item ID or a stash market's art asset. */
export function WatchIconArt({
    icon,
    game,
    name,
    className,
}: {
    icon: string;
    game: WatchListGame;
    name: string;
    className?: string;
}) {
    const items = useItemPresentations(game);
    const src = icon.startsWith("Metadata/")
        ? (findItemPresentation(items, icon)?.art ?? "")
        : marketItemArtUrl(icon, game);
    return <ItemArt src={src} name={name} className={className} decorative />;
}

/** A list's chosen icon, else its first entry's art, else a star or list glyph. */
export function WatchListIcon({
    list,
    className = "size-6",
}: {
    list: WatchList;
    className?: string;
}) {
    const icon = watchListIcon(list);
    if (icon)
        return <WatchIconArt icon={icon} game={list.game} name={list.name} className={className} />;
    const Glyph = list.favorite ? Star : ListTodo;
    return (
        <Glyph
            aria-hidden
            className={cn(className, "p-0.5", list.favorite && "fill-amber-400 text-amber-500")}
        />
    );
}

/**
 * A star that adds or removes the entry from the game's Favorites, and a menu that adds it to
 * any watch list or a new one.
 */
export function WatchButton({
    game,
    entry,
    className,
}: {
    game: WatchListGame;
    entry: WatchEntry;
    className?: string;
}) {
    const watchLists = useOptionalWatchLists();
    return watchLists ? (
        <WatchControls game={game} entry={entry} className={className} watchLists={watchLists} />
    ) : null;
}

function WatchControls({
    game,
    entry,
    className,
    watchLists: { mode, lists, add, remove },
}: {
    game: WatchListGame;
    entry: WatchEntry;
    className?: string;
    watchLists: NonNullable<ReturnType<typeof useOptionalWatchLists>>;
}) {
    const [creating, setCreating] = useState(false);
    const gameLists = watchListsFor(lists, game);
    const favorites = gameLists[0]!;
    const starred = isWatched(favorites, entry);
    const listed = gameLists.some((list) => !list.favorite && isWatched(list, entry));
    const label = entry.kind === "pair" ? `${entry.name} / ${entry.quoteName}` : entry.name;
    const ref = watchEntryRef(entry);
    return (
        <span className={cn("inline-flex items-center", className)}>
            <Button
                variant="ghost"
                size="icon-xs"
                disabled={mode === "loading"}
                aria-pressed={starred}
                aria-label={
                    starred ? `Remove ${label} from Favorites` : `Add ${label} to Favorites`
                }
                title={starred ? "Remove from Favorites" : "Add to Favorites"}
                onClick={() => (starred ? remove(favorites.id, ref) : add(favorites.id, entry))}
            >
                <Star className={cn(starred && "fill-amber-400 text-amber-500")} />
            </Button>
            <DropdownMenu>
                <DropdownMenuTrigger
                    disabled={mode === "loading"}
                    render={
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Add ${label} to a watch list`}
                            title="Add to a watch list"
                        />
                    }
                >
                    <ListPlus className={cn(listed && "text-primary")} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-64">
                    <DropdownMenuGroup>
                        <DropdownMenuLabel>Watch lists</DropdownMenuLabel>
                        {gameLists.map((list) => (
                            <DropdownMenuCheckboxItem
                                key={list.id}
                                checked={isWatched(list, entry)}
                                closeOnClick={false}
                                onCheckedChange={(checked) =>
                                    checked ? add(list.id, entry) : remove(list.id, ref)
                                }
                            >
                                <WatchListIcon list={list} className="size-5" />
                                <span className="truncate">{list.name}</span>
                            </DropdownMenuCheckboxItem>
                        ))}
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => setCreating(true)}>
                        <Plus /> New list…
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <WatchListDialog open={creating} onOpenChange={setCreating} game={game} first={entry} />
        </span>
    );
}

const exchangeItems = new Map<WatchListGame, Promise<Record<string, string>>>();

/** The game's exchange items by ID, fetched once per page. */
function loadExchangeItems(game: WatchListGame) {
    let items = exchangeItems.get(game);
    if (!items) {
        items = fetch(`/game-data/market-exchange-items-${game}.json`)
            .then((response) => {
                if (!response.ok) throw new Error("Exchange items unavailable.");
                return response.json() as Promise<Record<string, string>>;
            })
            .catch((error: unknown) => {
                exchangeItems.delete(game);
                throw error;
            });
        exchangeItems.set(game, items);
    }
    return items;
}

const ICON_RESULTS = 40;

/** Creates a list (adding `first` to it) or edits `list`'s name and icon. */
export function WatchListDialog({
    open,
    onOpenChange,
    game,
    list,
    first,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    game: WatchListGame;
    list?: WatchList;
    first?: WatchEntry;
}) {
    const { create, update } = useWatchLists();
    const nameId = useId();
    const searchId = useId();
    const [name, setName] = useState("");
    const [icon, setIcon] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const [items, setItems] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!open) return;
        setName(list?.name ?? "");
        setIcon(list?.icon ?? null);
        setSearch("");
        let active = true;
        loadExchangeItems(game)
            .then((loaded) => {
                if (active) setItems(loaded);
            })
            .catch(() => {});
        return () => {
            active = false;
        };
    }, [open, list, game]);

    const entries = list?.entries ?? (first ? [first] : []);
    const automatic = watchListIcon({
        ...(list ?? { id: "", game, name: "", favorite: false, entries }),
        icon: null,
    });
    const own = [
        ...new Set(
            entries.flatMap((entry) =>
                entry.kind === "stash" ? (entry.iconAsset ?? []) : [entry.itemId],
            ),
        ),
    ];
    const matches = useMemo(() => {
        const term = search.trim().toLowerCase();
        if (!term) return [];
        return Object.entries(items)
            .filter(([, itemName]) => itemName.toLowerCase().includes(term))
            .slice(0, ICON_RESULTS);
    }, [items, search]);

    async function submit(event: FormEvent) {
        event.preventDefault();
        const trimmed = name.trim();
        if (!trimmed) return;
        setSaving(true);
        const done = list
            ? await update({ id: list.id, name: trimmed, icon })
            : Boolean(await create({ game, name: trimmed, icon }, first));
        setSaving(false);
        if (done) onOpenChange(false);
    }

    const choice = (value: string | null, label: string) => (
        <Button
            key={value ?? "automatic"}
            type="button"
            variant="outline"
            size="icon-lg"
            aria-pressed={icon === value}
            title={label}
            onClick={() => setIcon(value)}
            className={cn(
                "size-11",
                icon === value && "border-primary bg-primary/10 ring-2 ring-primary",
            )}
        >
            {value ? (
                <WatchIconArt icon={value} game={game} name={label} className="size-8" />
            ) : automatic ? (
                <WatchIconArt
                    icon={automatic}
                    game={game}
                    name={label}
                    className="size-8 opacity-70"
                />
            ) : (
                <ListTodo aria-hidden className="size-6 text-muted-foreground" />
            )}
            <span className="sr-only">{label}</span>
        </Button>
    );

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <form onSubmit={submit} className="grid gap-4">
                    <div className="grid gap-1">
                        <DialogTitle>{list ? `Edit ${list.name}` : "New watch list"}</DialogTitle>
                        <DialogDescription>
                            {list
                                ? "Rename the list or pick its icon."
                                : first
                                  ? `Name the list; ${first.kind === "pair" ? `${first.name} / ${first.quoteName}` : first.name} goes in first.`
                                  : "Name the list, then add exchange items, pairs or market items to it with their list button."}
                        </DialogDescription>
                    </div>
                    <div className="grid gap-2">
                        <Label htmlFor={nameId}>Name</Label>
                        <Input
                            id={nameId}
                            value={name}
                            maxLength={60}
                            required
                            autoFocus
                            placeholder="e.g. Harvest strategy"
                            onChange={(event) => setName(event.target.value)}
                        />
                    </div>
                    <fieldset className="grid gap-2">
                        <legend className="mb-2 text-sm font-medium">Icon</legend>
                        <div className="flex flex-wrap gap-2">
                            {choice(null, "First item's icon")}
                            {own.map((value) => choice(value, items[value] ?? "List item"))}
                        </div>
                        <Label htmlFor={searchId} className="mt-2 text-xs text-muted-foreground">
                            Or search the exchange for an icon
                        </Label>
                        <Input
                            id={searchId}
                            type="search"
                            value={search}
                            placeholder="e.g. Divine Orb"
                            onChange={(event) => setSearch(event.target.value)}
                        />
                        {matches.length ? (
                            <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
                                {matches.map(([id, itemName]) => choice(id, itemName))}
                            </div>
                        ) : null}
                    </fieldset>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                            Cancel
                        </Button>
                        <Button type="submit" disabled={saving || !name.trim()}>
                            {list ? "Save" : "Create list"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
