import { z } from "zod";
import { BOSS_ENCOUNTERS, type BossId, INVITATION_QUANTITY_FIELDS } from "~/data/boss-encounters";
import { killSecondsSchema } from "~/lib/boss-rota-log";

export const BOSS_ALERT_METRICS = ["perKill", "perHour"] as const;
export type BossAlertMetric = (typeof BOSS_ALERT_METRICS)[number];

const bossIdSchema = z.enum(Object.keys(BOSS_ENCOUNTERS) as [BossId, ...BossId[]]);
const quantityFields = Object.values(INVITATION_QUANTITY_FIELDS);
type QuantityField = (typeof quantityFields)[number];

export const bossAlertQuantitiesSchema = z
    .partialRecord(
        z.enum(quantityFields as [QuantityField, ...QuantityField[]]),
        z.number().min(0).max(1000),
    )
    .describe(
        "Invitation quantity percents, as on the profits operation. Omitted fields use each invitation's default.",
    );
export type BossAlertQuantities = z.infer<typeof bossAlertQuantitiesSchema>;

export const bossRotaAlertSettingsSchema = z.object({
    league: z.string().min(1).max(100).describe("PC league whose boss rota prices are checked."),
    metric: z
        .enum(BOSS_ALERT_METRICS)
        .describe(
            "perKill compares net per kill from priced drops; perHour multiplies it by kills per hour.",
        ),
    thresholdChaos: z
        .number()
        .min(0)
        .max(1_000_000_000)
        .describe("Notify when a boss's net reaches this many chaos."),
    secondsPerKill: z
        .partialRecord(bossIdSchema, killSecondsSchema)
        .default({})
        .describe("Seconds per kill by boss for perHour. Bosses without a time are not checked."),
    quantities: bossAlertQuantitiesSchema.default({}),
});
export type BossRotaAlertSettings = z.infer<typeof bossRotaAlertSettingsSchema>;

export const bossRotaAlertStateSchema = z.object({
    alert: bossRotaAlertSettingsSchema
        .extend({
            aboveBosses: z
                .array(z.string())
                .describe(
                    "Bosses at or above the threshold at the last check; they notify again only after falling below it.",
                ),
            updatedAt: z.iso.datetime(),
        })
        .nullable(),
    devices: z
        .number()
        .int()
        .nonnegative()
        .describe("Browsers subscribed to this account's push notifications."),
});
export type BossRotaAlertState = z.infer<typeof bossRotaAlertStateSchema>;

export const pushSubscriptionSchema = z.object({
    endpoint: z.url({ protocol: /^https$/ }).max(2000),
    keys: z.object({
        p256dh: z.string().min(1).max(200),
        auth: z.string().min(1).max(100),
    }),
});
export type WebPushSubscription = z.infer<typeof pushSubscriptionSchema>;
