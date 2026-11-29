import type { Game } from "../../../packages/poe-game-data/src/config";
import { UNIQUE_MOD_SPLITS } from "../../../packages/poe-stash-ingest/src/shared/mod-extractors/unique-mod-splits";
import type { UniqueRolls } from "../app/lib/market-unique-modifiers";

const metadata =
    /^(?:(?:Variant|Version|League|Source|Upgrade|Implicits|Crafted|Radius|Limited to|Sockets|Talisman Tier|Item Level|LevelReq|Suffix|Energy Shield|Allow Duplicate Variants|Has Alt Variant[^:]*|Selected [^:]+):|Requires Level\b|(?:Corrupted|Shaper Item|Elder Item)$)/;

function currentChoices(lines: string[], field: "Variant" | "Version") {
    const labels = lines.filter((line) => line.startsWith(`${field}: `));
    if (!labels.length) return [{ id: 0, label: "" }];
    return labels
        .map((line, index) => ({ id: index + 1, label: line.slice(field.length + 2) }))
        .filter(({ label }) => !/\bPre[ .-]*\d|^\d+\.\d+|\bLegacy\b(?! of\b)/i.test(label));
}

function taggedFor(line: string, tag: string, id: number, sharedId?: number) {
    const choices = line.match(new RegExp(`\\{${tag}:([\\d,]+)\\}`))?.[1];
    return (
        !choices ||
        choices.split(",").some((choice) => Number(choice) === id || Number(choice) === sharedId)
    );
}

function plain(line: string) {
    return line.replace(/^(?:\{[\w:,]+\})+/, "").trim();
}

export function uniqueBaseNames(names: string[]) {
    return new Map(names.map((name) => [name.normalize("NFD").replace(/\p{M}/gu, ""), name]));
}

// PoB counts all source lines in Implicits, including those belonging to older versions.
export function parseUniqueRolls(
    source: string,
    baseNames: Map<string, string>,
    game: Game = "poe1",
) {
    const baseName = (line: string) =>
        baseNames.get(
            plain(line)
                .normalize("NFD")
                .replace(/\p{M}/gu, "")
                .replace(/ \([^()]+\)$/, ""),
        );
    const items: { name: string; rolls: UniqueRolls }[] = [];
    for (const [, block] of source.matchAll(/\[\[\s*([\s\S]*?)\s*\]\]/g)) {
        const lines = block!
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .filter((line) => !/^(?:Item Class|Rarity):/.test(line));
        const name = lines.shift();
        const firstBase = lines.findIndex((line) => !metadata.test(plain(line)));
        if (!name || firstBase === -1) continue;
        const bases: string[] = [];
        while (lines[firstBase] && baseName(lines[firstBase]!))
            bases.push(...lines.splice(firstBase, 1));
        if (!bases.length) continue;
        const implicitStart = lines.findIndex((line) => line.startsWith("Implicits:")) + 1;
        const implicitEnd = implicitStart + Number(lines[implicitStart - 1]?.split(": ")[1] ?? 0);
        const variants = currentChoices(lines, "Variant");
        const jewelLayout =
            game === "poe2" ? lines.find((line) => /^Sockets: J(?: J)*$/.test(line)) : undefined;
        const multipleSlots = lines.some((line) =>
            /^(Has Alt Variant: true|Selected Variant Group: [2-9])/.test(line),
        );
        // Some older definitions model the patch version as one slot alongside independent mod choices.
        const current =
            multipleSlots && variants.length > 1
                ? variants.find((choice) => choice.label === "Current")?.id
                : undefined;
        for (const version of currentChoices(lines, "Version")) {
            for (const variant of variants) {
                if (variant.id === current) continue;
                const applies = (line: string) =>
                    taggedFor(line, "variant", variant.id, current) &&
                    taggedFor(line, "version", version.id);
                const base = bases.find(applies);
                // A current version can have verified modifiers but no tagged base (PoE 2 Voll's Protector).
                if (!base && game === "poe1") continue;
                const rolls: UniqueRolls = {
                    base: base ? baseName(base)! : "",
                    ...(jewelLayout && {
                        jewelSockets: jewelLayout.slice("Sockets: ".length).split(" ").length,
                    }),
                    ...(multipleSlots && { multipleSlots: true }),
                    variant: multipleSlots
                        ? ""
                        : variant.label
                              .replace(/\(?\bCurrent\b\)?/i, "")
                              .trim()
                              .replace(/^\((.*)\)$/, "$1"),
                    implicit: [],
                    explicit: [],
                };
                for (const [index, line] of lines.entries()) {
                    const text = plain(line);
                    if (metadata.test(text) || !applies(line)) continue;
                    const target =
                        index >= implicitStart && index < implicitEnd
                            ? rolls.implicit
                            : rolls.explicit;
                    if (/^[a-z]/.test(text) && target.length)
                        target[target.length - 1] += ` ${text}`;
                    else target.push(text);
                }
                const split =
                    game === "poe1" && Object.hasOwn(UNIQUE_MOD_SPLITS, name)
                        ? UNIQUE_MOD_SPLITS[name]
                        : undefined;
                if (split) rolls.variant = split(rolls.explicit) ?? rolls.variant;
                items.push({ name, rolls });
            }
        }
    }
    return items;
}
