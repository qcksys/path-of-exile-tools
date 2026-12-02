import { openWorkerDatabase } from "~/db/client";
import { parseVapidJwk } from "~/lib/web-push.server";
import { checkBossRotaAlerts } from "~/scheduled/boss-rota-alerts";
import { updateCurrencyExchange } from "~/scheduled/currency-exchange";
import { logger } from "~/services/logger";

const CRON_CURRENCY_EXCHANGE = "*/15 * * * *";

export async function handleScheduled(
    controller: ScheduledController,
    env: CloudflareBindings,
): Promise<void> {
    const database = await openWorkerDatabase(env);
    try {
        switch (controller.cron) {
            case CRON_CURRENCY_EXCHANGE: {
                let captureError: unknown;
                try {
                    await updateCurrencyExchange(database.db, controller.scheduledTime);
                } catch (error) {
                    captureError = error;
                    logger.error(
                        { source: "currency-exchange", error: String(error) },
                        "Scheduled market capture failed",
                    );
                }
                // Alerts also follow stash prices, so they run even when exchange capture fails.
                const privateJwk = parseVapidJwk(env.VAPID_PRIVATE_JWK);
                if (privateJwk) {
                    try {
                        const summary = await checkBossRotaAlerts(database.db, {
                            privateJwk,
                            contact: `https://${env.URL}`,
                        });
                        if (summary.alerts) logger.info(summary, "Checked boss rota alerts");
                    } catch (error) {
                        logger.error(
                            { source: "boss-rota-alerts", error: String(error) },
                            "Boss rota alert check failed",
                        );
                    }
                }
                if (captureError !== undefined)
                    throw new AggregateError([captureError], "Scheduled market capture failed");
                break;
            }
            default:
                logger.warn({ cron: controller.cron }, "Unknown cron trigger");
        }
    } finally {
        await database.close();
    }
}
