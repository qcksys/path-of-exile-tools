import { useMemo } from "react";
import { CurrencyLabel } from "~/components/currency-label";
import { ItemArt } from "~/components/item-art";
import { ItemTooltip } from "~/components/item-tooltip";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useScarabPrices } from "~/context/scarab-prices-context";
import { getMapCraftingOptionById } from "~/data/map-crafting-options";
import { getScarabEffect, getScarabName, getSlotScarabs } from "~/data/scarab-data";
import { useLocale, useTranslations } from "~/i18n";
import type { SupportedLocale } from "~/i18n/types";
import { highlightNumbers } from "~/lib/highlight-numbers";
import type { IdolPlacement } from "~/schemas/idol-set";
import type { InventoryIdol } from "~/schemas/inventory";
import type { MapCraftingOption, MapDevice, Scarab } from "~/schemas/scarab";

interface StatsSummaryProps {
    placements: IdolPlacement[];
    inventory: InventoryIdol[];
    mapDevice?: MapDevice;
}

import {
    aggregateStats,
    formatContributions,
    formatStatText,
    type StatsByMechanic,
    type UniqueIdolStat,
} from "~/operations/planner-stats";

function MechanicSection({ data }: { data: StatsByMechanic }) {
    const t = useTranslations();
    const mechanicName = t(`mechanics.${data.mechanic}`, { defaultValue: data.mechanic });

    return (
        <div className="mb-4">
            <h4 className="mb-2 font-semibold text-primary text-sm">{mechanicName}</h4>
            <div className="space-y-1">
                {data.stats.map((stat, index) => {
                    const displayText = formatStatText(
                        stat.template,
                        stat.totalValue,
                        stat.hasPercent,
                    );
                    const contributionText = formatContributions(
                        stat.contributions,
                        t("idol", { returnObjects: true }) as Record<string, string>,
                    );
                    return (
                        <div
                            // biome-ignore lint/suspicious/noArrayIndexKey: stat template may repeat; positional index keeps display stable
                            key={`${stat.template}-${index}`}
                            className="text-secondary-foreground text-sm"
                        >
                            <div>{highlightNumbers(displayText)}</div>
                            {contributionText && (
                                <div className="text-muted-foreground text-xs">
                                    ({contributionText})
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function BaseImplicitSection({ value }: { value: number }) {
    if (value === 0) return null;

    return (
        <div className="mb-4">
            <h4 className="mb-2 font-semibold text-primary text-sm">Base Implicit</h4>
            <div className="text-secondary-foreground text-sm">
                {highlightNumbers(`${value}% increased Maps found in Area`)}
            </div>
        </div>
    );
}

function UniqueIdolSection({ stats }: { stats: UniqueIdolStat[] }) {
    const t = useTranslations();

    if (stats.length === 0) return null;

    return (
        <div className="mb-4">
            <h4 className="mb-2 font-semibold text-primary text-sm">{t("editor.uniqueIdols")}</h4>
            <div className="space-y-1">
                {stats.map((stat, index) => (
                    <div
                        // biome-ignore lint/suspicious/noArrayIndexKey: unique idols with the same baseType may appear more than once
                        key={`unique-${stat.baseType}-${index}`}
                        className="text-secondary-foreground text-sm"
                    >
                        <div>{highlightNumbers(stat.text)}</div>
                    </div>
                ))}
            </div>
        </div>
    );
}

function CraftingOptionSection({ craftingOption }: { craftingOption: MapCraftingOption | null }) {
    const t = useTranslations();

    if (!craftingOption) return null;

    return (
        <div className="mb-4 border-border border-t pt-4">
            <h4 className="mb-2 font-semibold text-primary text-sm">
                {t("mapDevice.craftingOptionEffect")}
            </h4>
            <div className="mb-1 text-muted-foreground text-xs">
                {craftingOption.name}
                {craftingOption.cost > 0 && (
                    <>
                        {" "}
                        ({craftingOption.cost}
                        <CurrencyLabel currency="chaos" iconOnly />)
                    </>
                )}
                {craftingOption.imbued && " - Imbued"}
            </div>
            <div className="text-secondary-foreground text-sm">
                {highlightNumbers(craftingOption.effect)}
            </div>
        </div>
    );
}

function ScarabsSection({ scarabs, locale }: { scarabs: Scarab[]; locale: SupportedLocale }) {
    const t = useTranslations();

    if (scarabs.length === 0) return null;

    // Group scarabs by category
    const scarabsByCategory = scarabs.reduce(
        (acc, scarab) => {
            const category = scarab.category;
            if (!acc[category]) {
                acc[category] = [];
            }
            acc[category].push(scarab);
            return acc;
        },
        {} as Record<string, Scarab[]>,
    );

    return (
        <div className="mb-4 border-border border-t pt-4">
            <h4 className="mb-2 font-semibold text-primary text-sm">
                {t("mapDevice.scarabEffects")}
            </h4>
            {Object.entries(scarabsByCategory).map(([category, catScarabs]) => (
                <div key={category} className="mb-2">
                    <div className="mb-1 text-muted-foreground text-xs">
                        {t(`mechanics.${category}`, { defaultValue: category })}
                    </div>
                    <div className="space-y-1">
                        {catScarabs.map((scarab) => (
                            <div
                                key={scarab.id}
                                className="flex items-start gap-2 text-secondary-foreground text-sm"
                            >
                                <ItemTooltip
                                    game="poe1"
                                    item={{
                                        name: scarab.name.en,
                                        displayName: getScarabName(scarab, locale),
                                        frameType: 5,
                                        details: <p>{getScarabEffect(scarab, locale)}</p>,
                                    }}
                                >
                                    <span className="inline-flex shrink-0">
                                        <ItemArt
                                            src={scarab.image ?? ""}
                                            name={getScarabName(scarab, locale)}
                                            className="size-7"
                                        />
                                    </span>
                                </ItemTooltip>
                                <span>{highlightNumbers(getScarabEffect(scarab, locale))}</span>
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}

function formatChaosPrice(price: number): string {
    if (price >= 1000) {
        return `${(price / 1000).toFixed(1)}k`;
    }
    if (price >= 10) {
        return Math.round(price).toString();
    }
    if (price >= 1) {
        return price.toFixed(1);
    }
    return price.toFixed(2);
}

export function StatsSummary({ placements, inventory, mapDevice }: StatsSummaryProps) {
    const t = useTranslations();
    const locale = useLocale();
    const { getPrice } = useScarabPrices();

    const { statsByMechanic, uniqueStats, baseImplicit } = useMemo(
        () => aggregateStats(placements, inventory, locale),
        [placements, inventory, locale],
    );

    const selectedScarabs = useMemo(() => {
        if (!mapDevice) return [];
        return getSlotScarabs(mapDevice.slots);
    }, [mapDevice]);

    const selectedCraftingOption = useMemo(() => {
        if (!mapDevice?.craftingOptionId) return null;
        return getMapCraftingOptionById(mapDevice.craftingOptionId) ?? null;
    }, [mapDevice?.craftingOptionId]);

    const totalStats = useMemo(
        () => statsByMechanic.reduce((sum, m) => sum + m.stats.length, 0) + uniqueStats.length,
        [statsByMechanic, uniqueStats],
    );

    const totalCost = useMemo(() => {
        let cost = 0;

        // Add scarab costs
        for (const scarab of selectedScarabs) {
            const price = getPrice(scarab.id);
            if (price !== null) {
                cost += price;
            }
        }

        // Add crafting option cost
        if (selectedCraftingOption?.cost) {
            cost += selectedCraftingOption.cost;
        }

        return cost;
    }, [selectedScarabs, selectedCraftingOption, getPrice]);

    const hasContent =
        baseImplicit > 0 ||
        statsByMechanic.length > 0 ||
        uniqueStats.length > 0 ||
        selectedScarabs.length > 0 ||
        selectedCraftingOption !== null;

    return (
        <Card className="flex h-full flex-col">
            <CardHeader className="pb-2">
                <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                        <CardTitle className="text-lg">{t("stats.totalStats")}</CardTitle>
                        <span className="text-muted-foreground text-sm">
                            {t("stats.modifierCount", { count: totalStats })}
                            {selectedScarabs.length > 0 &&
                                ` + ${t("stats.scarabCount", { count: selectedScarabs.length })}`}
                        </span>
                    </div>
                    {totalCost > 0 && (
                        <div className="text-right text-sm text-yellow-600 dark:text-yellow-400">
                            {t("stats.totalCost")} {formatChaosPrice(totalCost)}
                            <CurrencyLabel currency="chaos" iconOnly />
                        </div>
                    )}
                </div>
            </CardHeader>

            <CardContent className="min-h-0 flex-1 overflow-hidden">
                {!hasContent ? (
                    <div className="py-8 text-center text-muted-foreground">
                        {t("stats.noStats")}
                    </div>
                ) : (
                    <ScrollArea className="h-full">
                        <div className="space-y-2 pr-2">
                            {statsByMechanic.map((data) => (
                                <MechanicSection key={data.mechanic} data={data} />
                            ))}
                            <UniqueIdolSection stats={uniqueStats} />
                            <BaseImplicitSection value={baseImplicit} />
                            <CraftingOptionSection craftingOption={selectedCraftingOption} />
                            <ScarabsSection scarabs={selectedScarabs} locale={locale} />
                        </div>
                    </ScrollArea>
                )}
            </CardContent>
        </Card>
    );
}
