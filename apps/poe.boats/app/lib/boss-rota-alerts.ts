import { netPerHour } from "~/lib/boss-rota-log";
import { marketNumber } from "~/lib/market-number";
import type { BossRotaResult } from "~/schemas/boss-rota";
import type { BossAlertQuantities, BossRotaAlertSettings } from "~/schemas/boss-rota-alerts";

type Encounter = BossRotaResult["encounters"][number];
export interface BossAlertHit {
    id: string;
    name: string;
    valueChaos: number;
}

export function bossAlertValue(
    encounter: Encounter,
    alert: Pick<BossRotaAlertSettings, "metric" | "secondsPerKill">,
) {
    const net = encounter.perKill.profitFromPricedDropsChaos;
    if (alert.metric === "perKill") return net;
    const seconds = alert.secondsPerKill[encounter.id as keyof typeof alert.secondsPerKill];
    return netPerHour(net, seconds ?? null);
}

export function evaluateBossRotaAlert(
    encounters: Encounter[],
    alert: Pick<BossRotaAlertSettings, "metric" | "secondsPerKill" | "thresholdChaos">,
    previouslyAbove: readonly string[],
) {
    const hits: BossAlertHit[] = [];
    for (const encounter of encounters) {
        const valueChaos = bossAlertValue(encounter, alert);
        if (valueChaos !== null && valueChaos >= alert.thresholdChaos)
            hits.push({ id: encounter.id, name: encounter.name, valueChaos });
    }
    const before = new Set(previouslyAbove);
    return {
        above: hits.map((hit) => hit.id),
        crossed: hits
            .filter((hit) => !before.has(hit.id))
            .sort((a, b) => b.valueChaos - a.valueChaos),
    };
}

export function bossAlertLink(
    league: string,
    quantities: BossAlertQuantities,
    crossed: BossAlertHit[],
) {
    const query = new URLSearchParams({ league, order: "profit", direction: "desc" });
    for (const [field, value] of Object.entries(quantities)) query.set(field, String(value));
    const path = crossed.length === 1 ? `/1/boss-rota/${crossed[0]!.id}` : "/1/boss-rota";
    return `${path}?${query}`;
}

export function bossAlertMessage(
    alert: Pick<BossRotaAlertSettings, "league" | "metric" | "quantities" | "thresholdChaos">,
    crossed: BossAlertHit[],
) {
    const unit = alert.metric === "perKill" ? "per kill" : "per hour";
    const shown = crossed
        .slice(0, 4)
        .map((hit) => `${hit.name}: ${marketNumber(hit.valueChaos)}c ${unit}`);
    if (crossed.length > shown.length) shown.push(`and ${crossed.length - shown.length} more`);
    return {
        title:
            crossed.length === 1
                ? `${crossed[0]!.name} rota above ${marketNumber(alert.thresholdChaos)}c ${unit}`
                : `${crossed.length} boss rotas above ${marketNumber(alert.thresholdChaos)}c ${unit}`,
        body: `${shown.join("\n")}\n${alert.league}`,
        url: bossAlertLink(alert.league, alert.quantities, crossed),
    };
}
