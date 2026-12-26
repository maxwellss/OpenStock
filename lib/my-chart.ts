// Pure helpers behind the "My chart" tab: which symbols, intervals, indicators and lines are allowed, how Yahoo
// bars are cleaned up, and how a line's dates survive a switch of interval. Covered by __tests__/my-chart.test.ts.
import { isInternationalSymbol } from '@/lib/utils';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// `step` is how far apart KLineChart assumes two bars are; months are counted by calendar instead.
// Yahoo keeps 15m bars for 60 days and 1h bars for two years. For weeks and months, `range=max` silently returns
// quarterly bars, so those ask by date.
export const CHART_INTERVALS = {
    '15m': { label: '15m', step: HOUR / 4, query: 'range=1mo', period: { type: 'minute', span: 15 } },
    '1h': { label: '1h', step: HOUR, query: 'range=2y', period: { type: 'hour', span: 1 } },
    '1d': { label: '1D', step: DAY, query: 'range=10y', period: { type: 'day', span: 1 } },
    '1wk': { label: '1W', step: 7 * DAY, query: 'period1=0&period2=9999999999', period: { type: 'week', span: 1 } },
    '1mo': { label: '1M', step: null, query: 'period1=0&period2=9999999999', period: { type: 'month', span: 1 } },
} as const;
export type ChartInterval = keyof typeof CHART_INTERVALS;

export const CHART_INDICATORS = [
    { id: 'VOL', label: 'Volume' },
    { id: 'MA', label: 'Moving averages (20, 50, 200)' },
    { id: 'EMA', label: 'Exponential MAs (20, 50)' },
    { id: 'BOLL', label: 'Bollinger Bands (20, 2)' },
    { id: 'RSI', label: 'RSI (14)' },
    { id: 'MACD', label: 'MACD (12, 26, 9)' },
    { id: 'STOCH', label: 'Stochastic (14, 1, 3)' },
    { id: 'ATR', label: 'ATR (14)' },
] as const;

export const LINE_TOOLS = [
    { id: 'segment', label: 'Trend line', points: 2 },
    { id: 'rayLine', label: 'Ray', points: 2 },
    { id: 'straightLine', label: 'Extended line', points: 2 },
    { id: 'horizontalStraightLine', label: 'Horizontal line', points: 1 },
    { id: 'verticalStraightLine', label: 'Vertical line', points: 1 },
    { id: 'parallelStraightLine', label: 'Parallel channel', points: 3 },
    { id: 'fibonacciLine', label: 'Fibonacci retracement', points: 2 },
] as const;

export const MAX_LINES_PER_SYMBOL = 200;

export type ChartBar = { timestamp: number; open: number; high: number; low: number; close: number; volume: number };
export type ChartBars = { bars: ChartBar[]; timezone: string; precision: number; currency: string };
export type LinePoint = { timestamp?: number; value?: number };
export type ChartLine = { id: string; tool: string; points: LinePoint[] };
export type ChartSettings = { interval: ChartInterval; indicators: string[] };

export const DEFAULT_SETTINGS: ChartSettings = { interval: '1d', indicators: ['VOL', 'MA'] };

// -- Input checks. Server actions are public endpoints, so everything from the browser goes through these. --

export const isChartInterval = (v: unknown): v is ChartInterval => typeof v === 'string' && Object.hasOwn(CHART_INTERVALS, v);

// Same shape as the watchlist accepts: AAPL, BRK.B, AIR.NZ, M&M.NS, BINANCE:BTCUSDT
export function parseSymbol(v: unknown): string | null {
    const symbol = typeof v === 'string' ? v.trim().toUpperCase() : '';
    return /^[A-Z0-9][A-Z0-9.&:-]{0,24}$/.test(symbol) ? symbol : null;
}

export const isLineId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);

export function parseSettings(v: unknown): ChartSettings {
    const { interval, indicators } = (v ?? {}) as Partial<Record<keyof ChartSettings, unknown>>;
    return {
        interval: isChartInterval(interval) ? interval : DEFAULT_SETTINGS.interval,
        indicators: Array.isArray(indicators) ? CHART_INDICATORS.map((i) => i.id).filter((id) => indicators.includes(id)) : DEFAULT_SETTINGS.indicators,
    };
}

export function parseLine(v: unknown): ChartLine | null {
    const { id, tool, points } = (v ?? {}) as Partial<Record<keyof ChartLine, unknown>>;
    const known = LINE_TOOLS.find((t) => t.id === tool);
    if (!isLineId(id) || !known || !Array.isArray(points) || points.length !== known.points) return null;
    const clean = points.map((p): LinePoint => ({
        ...(Number.isFinite(p?.timestamp) && { timestamp: p.timestamp }),
        ...(Number.isFinite(p?.value) && { value: p.value }),
    }));
    if (clean.some((p) => p.timestamp === undefined && p.value === undefined)) return null;
    return { id, tool: known.id, points: clean };
}

// -- Yahoo --

// The app's symbols follow Finnhub, which mostly matches Yahoo. The exceptions: US share classes (BRK.B -> BRK-B)
// and Binance pairs (BINANCE:BTCUSDT -> BTC-USD).
export function toYahooChartSymbol(symbol: string): string | null {
    const crypto = symbol.match(/^BINANCE:([A-Z0-9]+?)(?:USDT|USDC|USD)$/);
    if (crypto) return `${crypto[1]}-USD`;
    if (symbol.includes(':')) return null;
    return isInternationalSymbol(symbol) ? symbol : symbol.replace('.', '-');
}

type YahooChart = {
    chart?: {
        result?: {
            meta?: { exchangeTimezoneName?: string; priceHint?: number; currency?: string; regularMarketPrice?: number };
            timestamp?: number[];
            indicators?: { quote?: Partial<Record<'open' | 'high' | 'low' | 'close' | 'volume', (number | null)[]>>[] };
        }[] | null;
    };
};

export function barsFromYahoo(json: unknown, interval: ChartInterval): ChartBars | null {
    const result = (json as YahooChart)?.chart?.result?.[0];
    const quote = result?.indicators?.quote?.[0];
    if (!result?.timestamp || !quote) return null;

    const bars: ChartBar[] = [];
    result.timestamp.forEach((seconds, i) => {
        const [open, high, low, close] = [quote.open?.[i], quote.high?.[i], quote.low?.[i], quote.close?.[i]];
        if (open == null || high == null || low == null || close == null) return; // halted or missing bar
        const bar = { timestamp: seconds * 1000, open, high, low, close, volume: quote.volume?.[i] ?? 0 };
        const prev = bars[bars.length - 1];
        if (prev && bar.timestamp <= prev.timestamp) return;
        bars.push(bar);
    });
    if (bars.length === 0) return null;

    // Yahoo appends the latest price as its own bar; it belongs to the candle that is still forming.
    const [prev, last] = bars.slice(-2);
    if (last && samePeriod(prev.timestamp, last.timestamp, interval)) {
        bars.splice(-2, 2, {
            ...prev,
            high: Math.max(prev.high, last.high),
            low: Math.min(prev.low, last.low),
            close: last.close,
            volume: Math.max(prev.volume, last.volume),
        });
    }

    // Intraday, the last bar can hold an after-hours print. Every interval should end on the same official price.
    const price = result.meta?.regularMarketPrice;
    const latest = bars[bars.length - 1];
    if (price != null && Number.isFinite(price)) {
        bars[bars.length - 1] = { ...latest, high: Math.max(latest.high, price), low: Math.min(latest.low, price), close: price };
    }

    return {
        bars,
        timezone: result.meta?.exchangeTimezoneName || 'UTC',
        precision: Math.min(Math.max(result.meta?.priceHint ?? 2, 2), 8),
        currency: result.meta?.currency || '',
    };
}

function samePeriod(prev: number, last: number, interval: ChartInterval) {
    const { step } = CHART_INTERVALS[interval];
    // A month bar is stamped on the 1st, a few hours either side of UTC midnight; 12h later is safely inside it
    if (step === null) return new Date(prev + DAY / 2).toISOString().slice(0, 7) === new Date(last).toISOString().slice(0, 7);
    // Days and weeks shrink by an hour when the clocks change, so leave some slack before calling it the same one
    return last - prev < step - (step >= DAY ? 2 * HOUR : 0);
}

// -- Line dates --
// KLineChart places a point outside the loaded bars by assuming bars never stop: one every hour, one every calendar
// day. Markets close, so a line drawn past the last bar would slide as real days went by, and a line from years ago
// would skew on a 15m chart. Lines are therefore stored with real dates (using how often bars actually occur)
// and converted to the chart's own reckoning only when drawn.

const monthsBetween = (a: number, b: number) => {
    const [x, y] = [new Date(a), new Date(b)];
    return (y.getFullYear() - x.getFullYear()) * 12 + y.getMonth() - x.getMonth();
};

const realSpacing = (bars: ChartBar[]) => (bars[bars.length - 1].timestamp - bars[0].timestamp) / (bars.length - 1);

function convert(timestamp: number, bars: ChartBar[], outside: (edge: number) => number) {
    if (bars.length < 2) return timestamp;
    const [first, last] = [bars[0].timestamp, bars[bars.length - 1].timestamp];
    return timestamp > last ? outside(last) : timestamp < first ? outside(first) : timestamp;
}

export const chartTimeToReal = (timestamp: number, bars: ChartBar[], interval: ChartInterval) =>
    convert(timestamp, bars, (edge) => {
        const { step } = CHART_INTERVALS[interval];
        const barsAway = step === null ? monthsBetween(edge, timestamp) : Math.round((timestamp - edge) / step);
        return Math.round(edge + barsAway * realSpacing(bars));
    });

export const realTimeToChart = (timestamp: number, bars: ChartBar[], interval: ChartInterval) =>
    convert(timestamp, bars, (edge) => {
        const { step } = CHART_INTERVALS[interval];
        const barsAway = Math.round((timestamp - edge) / realSpacing(bars));
        if (step !== null) return edge + barsAway * step;
        const date = new Date(edge);
        return new Date(date.getFullYear(), date.getMonth() + barsAway, 15).getTime();
    });

// -- Indicators KLineChart lacks or draws differently from TradingView (its MACD histogram is doubled) --

type Ohlc = Pick<ChartBar, 'high' | 'low' | 'close'>;

const ema = (values: (number | undefined)[], n: number) => {
    let sum = 0, seen = 0, prev = 0;
    return values.map((v) => {
        if (v === undefined) return undefined;
        seen += 1;
        if (seen < n) { sum += v; return undefined; }
        prev = seen === n ? (sum + v) / n : (2 * v + (n - 1) * prev) / (n + 1);
        return prev;
    });
};

export function macd(bars: Ohlc[], [fast, slow, smooth]: number[]) {
    const close = bars.map((b) => b.close);
    const [quick, long] = [ema(close, fast), ema(close, slow)];
    const line = quick.map((q, i) => (q === undefined || long[i] === undefined ? undefined : q - long[i]));
    const signal = ema(line, smooth);
    return line.map((m, i) => ({ macd: m, signal: signal[i], hist: m === undefined || signal[i] === undefined ? undefined : m - signal[i] }));
}

export function stochastic(bars: Ohlc[], [length, smoothK, smoothD]: number[]) {
    const average = (values: (number | undefined)[], n: number) => values.map((_, i) => {
        const last = values.slice(Math.max(0, i - n + 1), i + 1);
        return last.length < n || last.includes(undefined) ? undefined : (last as number[]).reduce((a, b) => a + b, 0) / n;
    });
    const raw = bars.map((bar, i) => {
        if (i < length - 1) return undefined;
        const recent = bars.slice(i - length + 1, i + 1);
        const [high, low] = [Math.max(...recent.map((b) => b.high)), Math.min(...recent.map((b) => b.low))];
        return high === low ? 50 : ((bar.close - low) / (high - low)) * 100;
    });
    const k = average(raw, smoothK);
    const d = average(k, smoothD);
    return k.map((v, i) => ({ k: v, d: d[i] }));
}

// Wilder's smoothing, as on TradingView
export function atr(bars: Ohlc[], [length]: number[]) {
    let sum = 0, prev = 0;
    return bars.map((b, i) => {
        const before = bars[i - 1]?.close;
        const range = before === undefined ? b.high - b.low : Math.max(b.high, before) - Math.min(b.low, before);
        if (i < length) sum += range;
        if (i < length - 1) return { atr: undefined };
        prev = i === length - 1 ? sum / length : (prev * (length - 1) + range) / length;
        return { atr: prev };
    });
}
