import { describe, expect, it } from 'vitest';
import { atr, barsFromYahoo, chartTimeToReal, macd, parseLine, parseSettings, parseSymbol, realTimeToChart, stochastic, toYahooChartSymbol, type ChartBar } from '@/lib/my-chart';

const DAY = 86_400_000;
const bar = (timestamp: number, close = 10): ChartBar => ({ timestamp, open: close, high: close + 1, low: close - 1, close, volume: 1 });
const yahoo = (days: string[], close: (number | null)[]) => ({
    chart: { result: [{
        meta: { exchangeTimezoneName: 'America/New_York', priceHint: 2, currency: 'USD' },
        timestamp: days.map((d) => Date.parse(d) / 1000),
        indicators: { quote: [{ open: close, high: close.map((c) => c && c + 1), low: close.map((c) => c && c - 1), close, volume: close.map(() => 5) }] },
    }] },
});

describe('input checks', () => {
    it('keeps only known settings', () => {
        expect(parseSettings({ interval: '1wk', indicators: ['RSI', 'nope', 'VOL'] })).toEqual({ interval: '1wk', indicators: ['VOL', 'RSI'] });
        expect(parseSettings({ interval: 'toString', indicators: [] })).toEqual({ interval: '1d', indicators: [] });
        expect(parseSettings(null)).toEqual({ interval: '1d', indicators: ['VOL', 'MA'] });
    });

    it('rejects malformed lines and drops extra fields', () => {
        const points = [{ timestamp: 1, value: 2, evil: 1 }, { timestamp: 3, value: 4 }];
        expect(parseLine({ id: 'a-1', tool: 'segment', points, extra: 1 })).toEqual({ id: 'a-1', tool: 'segment', points: [{ timestamp: 1, value: 2 }, { timestamp: 3, value: 4 }] });
        expect(parseLine({ id: 'a', tool: 'horizontalStraightLine', points: [{ value: 5 }] })?.points).toEqual([{ value: 5 }]);
        expect(parseLine({ id: 'a', tool: 'segment', points: [points[0]] })).toBeNull();
        expect(parseLine({ id: 'a', tool: 'segment', points: [{ timestamp: 'x' }, null] })).toBeNull();
        expect(parseLine({ id: { $ne: '' }, tool: 'segment', points })).toBeNull();
        expect(parseLine({ id: 'a', tool: 'unknown', points })).toBeNull();
    });

    it('checks symbols and maps them to Yahoo', () => {
        expect(parseSymbol(' brk.b ')).toBe('BRK.B');
        expect(parseSymbol('../x')).toBeNull();
        expect(toYahooChartSymbol('BRK.B')).toBe('BRK-B');
        expect(toYahooChartSymbol('AIR.NZ')).toBe('AIR.NZ');
        expect(toYahooChartSymbol('BINANCE:BTCUSDT')).toBe('BTC-USD');
        expect(toYahooChartSymbol('OANDA:X')).toBeNull();
    });
});

describe('barsFromYahoo', () => {
    it('skips gaps', () => {
        expect(barsFromYahoo(yahoo(['2026-12-22T14:30Z', '2026-12-23T14:30Z', '2026-12-24T14:30Z'], [1, null, 3]), '1d')?.bars.map((b) => b.close)).toEqual([1, 3]);
        expect(barsFromYahoo({ chart: { result: null } }, '1d')).toBeNull();
    });

    it('folds the live price into the week or month still forming', () => {
        const week = barsFromYahoo(yahoo(['2026-12-14T05:00Z', '2026-12-21T05:00Z', '2026-12-24T18:00Z'], [10, 20, 30]), '1wk')!.bars;
        expect(week).toHaveLength(2);
        expect(week[1]).toMatchObject({ timestamp: Date.parse('2026-12-21T05:00Z'), open: 20, high: 31, low: 19, close: 30 });
        // 31 Dec is 30 days after the December bar and still the same month
        expect(barsFromYahoo(yahoo(['2026-11-01T04:00Z', '2026-12-01T05:00Z', '2026-12-31T18:00Z'], [1, 2, 3]), '1mo')?.bars).toHaveLength(2);
        expect(barsFromYahoo(yahoo(['2026-11-01T04:00Z', '2026-12-01T05:00Z'], [1, 2]), '1mo')?.bars).toHaveLength(2);
    });

    it('ends on the official price, not an after-hours print', () => {
        const json = yahoo(['2026-12-24T17:45Z', '2026-12-24T18:00Z'], [345.74, 345.22]);
        Object.assign(json.chart.result[0].meta, { regularMarketPrice: 345.67 });
        const { bars } = barsFromYahoo(json, '15m')!;
        expect(bars.map((b) => b.close)).toEqual([345.74, 345.67]);
    });

    it('keeps consecutive days apart, also when the clocks change', () => {
        expect(barsFromYahoo(yahoo(['2026-03-06T14:30Z', '2026-03-07T13:30Z'], [1, 2]), '1d')?.bars).toHaveLength(2);
    });
});

describe('line dates', () => {
    // Four weeks of weekdays, Monday 30 Nov to Friday 25 Dec 2026
    const start = Date.parse('2026-11-30T14:30Z');
    const days = Array.from({ length: 26 }, (_, i) => i).filter((i) => i % 7 < 5).map((i) => bar(start + i * DAY));
    const last = days[days.length - 1].timestamp;

    it('leaves points on existing bars alone', () => {
        expect(chartTimeToReal(days[3].timestamp, days, '1d')).toBe(days[3].timestamp);
        expect(realTimeToChart(days[3].timestamp, days, '1d')).toBe(days[3].timestamp);
    });

    it.each(['15m', '1h', '1d', '1wk', '1mo'] as const)('round-trips points outside the loaded %s bars', (interval) => {
        for (const chartTime of [realTimeToChart(last + 400 * DAY, days, interval), realTimeToChart(start - 400 * DAY, days, interval)]) {
            const again = realTimeToChart(chartTimeToReal(chartTime, days, interval), days, interval);
            expect(Math.abs(again - chartTime)).toBeLessThan(interval === '1mo' ? 16 * DAY : 1000);
        }
    });

    it('a point drawn 10 bars ahead stays near that bar once those days have passed', () => {
        const stored = chartTimeToReal(last + 10 * DAY, days, '1d'); // the library counts calendar days
        const later = Array.from({ length: 54 }, (_, i) => i).filter((i) => i % 7 < 5).map((i) => bar(start + i * DAY));
        const index = later.findLastIndex((b) => b.timestamp <= stored);
        expect(Math.abs(index - (days.length - 1 + 10))).toBeLessThanOrEqual(1);
    });
});

describe('indicators', () => {
    const bars = Array.from({ length: 60 }, (_, i) => bar(i * DAY, 100 + i));

    it('MACD histogram is MACD minus signal, not doubled', () => {
        const out = macd(bars, [12, 26, 9]);
        expect(out[24].macd).toBeUndefined();
        expect(out[25].macd).toBeCloseTo(7); // on a straight line, EMAs lag by (n - 1) / 2
        expect(out[32].signal).toBeUndefined();
        expect(out[59].hist).toBeCloseTo(out[59].macd! - out[59].signal!);
    });

    it('stochastic and ATR', () => {
        const s = stochastic(bars, [14, 1, 3]);
        expect(s[12].k).toBeUndefined();
        expect(s[13].k).toBeCloseTo((14 / 15) * 100);
        expect(s[14].d).toBeUndefined();
        expect(s[15].d).toBeCloseTo((14 / 15) * 100);
        const a = atr(bars, [14]);
        expect(a[12].atr).toBeUndefined();
        expect(a[59].atr).toBeCloseTo(2);
    });
});
