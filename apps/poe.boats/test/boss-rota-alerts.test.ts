import { describe, expect, it } from "vite-plus/test";
import {
    bossAlertLink,
    bossAlertMessage,
    bossAlertValue,
    evaluateBossRotaAlert,
} from "~/lib/boss-rota-alerts";
import { parseVapidJwk, vapidPublicKey } from "~/lib/web-push.server";
import type { BossRotaResult } from "~/schemas/boss-rota";
import { bossRotaAlertSettingsSchema, pushSubscriptionSchema } from "~/schemas/boss-rota-alerts";

type Encounter = BossRotaResult["encounters"][number];
function encounter(id: string, name: string, net: number | null): Encounter {
    const totals = {
        entryChaos: 10,
        lootChaos: null,
        profitChaos: null,
        pricedLootChaos: null,
        profitFromPricedDropsChaos: net,
    };
    return { id, name, perKill: totals, total: totals } as unknown as Encounter;
}
const encounters = [
    encounter("shaper", "The Shaper", 150),
    encounter("uber-elder", "Uber Elder", 400),
    encounter("sirus", "Sirus", null),
    encounter("maven", "The Maven", -20),
];

describe("boss rota alerts", () => {
    it("compares net per kill from priced drops and skips unknown profit", () => {
        const alert = { metric: "perKill" as const, secondsPerKill: {}, thresholdChaos: 150 };
        expect(evaluateBossRotaAlert(encounters, alert, [])).toEqual({
            above: ["shaper", "uber-elder"],
            crossed: [
                { id: "uber-elder", name: "Uber Elder", valueChaos: 400 },
                { id: "shaper", name: "The Shaper", valueChaos: 150 },
            ],
        });
    });

    it("notifies only bosses that were below the threshold at the previous check", () => {
        const alert = { metric: "perKill" as const, secondsPerKill: {}, thresholdChaos: 100 };
        const { above, crossed } = evaluateBossRotaAlert(encounters, alert, [
            "uber-elder",
            "maven",
        ]);
        expect(above).toEqual(["shaper", "uber-elder"]);
        expect(crossed.map((hit) => hit.id)).toEqual(["shaper"]);
    });

    it("scales net per hour by each boss's kill time and skips bosses without one", () => {
        const alert = {
            metric: "perHour" as const,
            secondsPerKill: { shaper: 120 },
            thresholdChaos: 4000,
        };
        expect(bossAlertValue(encounters[0]!, alert)).toBe(4500);
        expect(bossAlertValue(encounters[1]!, alert)).toBeNull();
        expect(evaluateBossRotaAlert(encounters, alert, []).above).toEqual(["shaper"]);
    });

    it("links one boss to its page and several to the overview with the alert's settings", () => {
        const hit = { id: "shaper", name: "The Shaper", valueChaos: 150 };
        expect(bossAlertLink("Covens", { exarchQuantity: 80 }, [hit])).toBe(
            "/1/boss-rota/shaper?league=Covens&order=profit&direction=desc&exarchQuantity=80",
        );
        const message = bossAlertMessage(
            { league: "Covens", metric: "perHour", quantities: {}, thresholdChaos: 1000 },
            [hit, { ...hit, id: "sirus", name: "Sirus" }],
        );
        expect(message).toEqual({
            title: "2 boss rotas above 1,000c per hour",
            body: "The Shaper: 150c per hour\nSirus: 150c per hour\nCovens",
            url: "/1/boss-rota?league=Covens&order=profit&direction=desc",
        });
    });

    it("validates alert settings and browser subscriptions", () => {
        expect(
            bossRotaAlertSettingsSchema.parse({
                league: "Covens",
                metric: "perKill",
                thresholdChaos: 0,
            }),
        ).toEqual({
            league: "Covens",
            metric: "perKill",
            thresholdChaos: 0,
            secondsPerKill: {},
            quantities: {},
        });
        for (const invalid of [
            { league: "Covens", metric: "perKill", thresholdChaos: -1 },
            {
                league: "Covens",
                metric: "perHour",
                thresholdChaos: 1,
                secondsPerKill: { nobody: 60 },
            },
            {
                league: "Covens",
                metric: "perHour",
                thresholdChaos: 1,
                secondsPerKill: { shaper: 0 },
            },
        ])
            expect(bossRotaAlertSettingsSchema.safeParse(invalid).success).toBe(false);
        const keys = { p256dh: "key", auth: "secret" };
        expect(
            pushSubscriptionSchema.safeParse({ endpoint: "https://push.example/a", keys }).success,
        ).toBe(true);
        expect(
            pushSubscriptionSchema.safeParse({ endpoint: "http://push.example/a", keys }).success,
        ).toBe(false);
    });

    it("derives the browser's application server key from the VAPID private key", async () => {
        const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
            "sign",
        ]);
        const jwk = parseVapidJwk(
            JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)),
        );
        expect(jwk).not.toBeNull();
        const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
        expect(vapidPublicKey(jwk!)).toBe(Buffer.from(raw).toString("base64url"));
        expect(parseVapidJwk("")).toBeNull();
        expect(parseVapidJwk("not json")).toBeNull();
        expect(parseVapidJwk(JSON.stringify({ ...jwk, crv: "P-384" }))).toBeNull();
    });
});
