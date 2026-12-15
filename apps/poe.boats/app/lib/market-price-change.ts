const HOUR = 3600;
const DAY = 86400;

/** Hours of hourly prices behind the 24-hour change. */
export const MARKET_PRICE_HOURS = 24;

export const MARKET_TREND_HOURS = 72;

/** UTC days of daily prices behind the 7-day change. */
export const MARKET_PRICE_DAYS = 7;

/** An item's hourly, six-hourly and daily prices and changes. */
export type MarketPriceTrend = {
    /** Price in each of the 24 hours to the latest, oldest first. */
    hourly: (number | null)[];
    /** The last priced hour in each of twelve consecutive six-hour blocks. */
    sixHourly: (number | null)[];
    /** Price on each of the last 7 UTC days, oldest first. */
    daily: (number | null)[];
    change24h: number | null;
    change3d: number | null;
    change7d: number | null;
};

/** The price changes, each from the first to the last price of its points. */
export const MARKET_PRICE_WINDOWS = [
    {
        key: "change24h",
        label: "24h",
        name: "24 hours",
        points: (trend: Pick<MarketPriceTrend, "hourly">) => trend.hourly,
    },
    {
        key: "change3d",
        label: "3d",
        name: "3 days",
        points: (trend: Pick<MarketPriceTrend, "sixHourly">) => trend.sixHourly,
    },
    {
        key: "change7d",
        label: "7d",
        name: "7 days",
        points: (trend: Pick<MarketPriceTrend, "daily">) => trend.daily.slice(-7),
    },
] as const;

/** Change from the first to the last price, as a fraction; null without two prices. */
export function marketPriceChange(values: (number | null)[]) {
    const priced = values.filter((value) => value !== null);
    return priced.length > 1 ? priced.at(-1)! / priced[0]! - 1 : null;
}

export type ChangeWindow = (typeof MARKET_PRICE_WINDOWS)[number]["label"];

export function priceWindow(label: ChangeWindow = "3d") {
    return MARKET_PRICE_WINDOWS.find((w) => w.label === label)!;
}

/** Up to 72 consecutive hourly prices ending at the latest completed hour. */
export function marketPriceTrend(
    prices: (number | null)[],
    daily: (number | null)[],
): MarketPriceTrend {
    const hourly = prices.slice(-MARKET_PRICE_HOURS);
    const sixHourly = Array<number | null>(12).fill(null);
    for (let i = 0; i < Math.min(prices.length, MARKET_TREND_HOURS); i++) {
        const block = 11 - Math.floor(i / 6);
        sixHourly[block] ??= prices[prices.length - 1 - i] ?? null;
    }
    const trend = { hourly, sixHourly, daily };
    const [day, threeDays, week] = MARKET_PRICE_WINDOWS;
    return {
        ...trend,
        change24h: marketPriceChange(day.points(trend)),
        change3d: marketPriceChange(threeDays.points(trend)),
        change7d: marketPriceChange(week.points(trend)),
    };
}

/**
 * Use the newest priced hour in each six-hour block and UTC day.
 * Null and non-positive prices are gaps.
 */
export function marketPriceTrendFromHours(
    points: { hour: number; price: number | null }[],
    latestHour: number,
) {
    const firstHour = latestHour - (MARKET_TREND_HOURS - 1) * HOUR;
    const firstDay = Math.floor(latestHour / DAY) * DAY - (MARKET_PRICE_DAYS - 1) * DAY;
    const hourly = Array<number | null>(MARKET_TREND_HOURS).fill(null);
    const daily = Array<number | null>(MARKET_PRICE_DAYS).fill(null);
    for (const { hour, price } of points.toSorted((a, b) => a.hour - b.hour)) {
        if (price === null || !(price > 0) || hour < firstDay || hour > latestHour) continue;
        if (hour >= firstHour) hourly[(hour - firstHour) / HOUR] = price;
        daily[Math.floor((hour - firstDay) / DAY)] = price;
    }
    return marketPriceTrend(hourly, daily);
}
