'use server';

import { connectToDatabase } from '@/database/mongoose';
import { ChartLineModel, ChartSettingsModel } from '@/database/models/chart.model';
import { requireUserId } from '@/lib/better-auth/auth';
import {
    barsFromYahoo, CHART_INTERVALS, isChartInterval, isLineId, MAX_LINES_PER_SYMBOL, parseLine, parseSettings, parseSymbol, toYahooChartSymbol,
    type ChartBars, type ChartInterval, type ChartLine, type ChartSettings,
} from '@/lib/my-chart';

type Result = { error?: string };

// Price bars from Yahoo Finance (free, no key, unofficial). Cached and shared by everyone looking at the same stock.
async function fetchBars(symbol: string, interval: ChartInterval): Promise<ChartBars | null> {
    const yahooSymbol = toYahooChartSymbol(symbol);
    if (!yahooSymbol) return null;
    const path = `/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${interval}&${CHART_INTERVALS[interval].query}`;
    // The two hosts serve the same data; when one turns a server away the other often answers
    for (const host of ['query1', 'query2']) {
        try {
            const res = await fetch(`https://${host}.finance.yahoo.com${path}`, {
                headers: { 'User-Agent': 'Mozilla/5.0' },
                next: { revalidate: interval === '15m' ? 60 : 300 },
                signal: AbortSignal.timeout(8000),
            });
            if (res.ok) return barsFromYahoo(await res.json(), interval);
            if (res.status === 404) return null;
            console.error('Yahoo chart error', host, yahooSymbol, res.status);
        } catch (e) {
            console.error('Yahoo chart error', host, yahooSymbol, e);
        }
    }
    return null;
}

export async function getChartBars(symbol: string, interval: string): Promise<ChartBars | null> {
    await requireUserId();
    const ticker = parseSymbol(symbol);
    return ticker && isChartInterval(interval) ? fetchBars(ticker, interval) : null;
}

// Everything the tab needs to open. Throws when saved work can't be read, so the chart never opens looking empty.
export async function getMyChart(symbol: string): Promise<{ settings: ChartSettings; lines: ChartLine[]; data: ChartBars | null }> {
    const userId = await requireUserId();
    const ticker = parseSymbol(symbol);
    if (!ticker) throw new Error('Invalid symbol');
    await connectToDatabase();
    const [saved, lines] = await Promise.all([
        ChartSettingsModel.findOne({ userId }).lean(),
        ChartLineModel.find({ userId, symbol: ticker }).lean(),
    ]);
    const settings = parseSettings(saved);
    return {
        settings,
        lines: lines.map((l) => parseLine({ id: l.lineId, tool: l.tool, points: l.points })).filter((l) => l !== null),
        data: await fetchBars(ticker, settings.interval),
    };
}

export async function saveChartSettings(settings: ChartSettings): Promise<Result> {
    const userId = await requireUserId();
    try {
        await connectToDatabase();
        await ChartSettingsModel.updateOne({ userId }, { $set: parseSettings(settings) }, { upsert: true });
        return {};
    } catch (e) {
        console.error('Error saving chart settings:', e);
        return { error: 'Couldn’t save your chart settings.' };
    }
}

export async function saveChartLine(symbol: string, line: ChartLine): Promise<Result> {
    const userId = await requireUserId();
    const ticker = parseSymbol(symbol);
    const clean = parseLine(line);
    if (!ticker || !clean) return { error: 'That line can’t be saved.' };
    const key = { userId, symbol: ticker, lineId: clean.id };
    try {
        await connectToDatabase();
        if (!(await ChartLineModel.exists(key)) && (await ChartLineModel.countDocuments({ userId, symbol: ticker })) >= MAX_LINES_PER_SYMBOL) {
            return { error: `This stock already has ${MAX_LINES_PER_SYMBOL} lines. Delete one to save another.` };
        }
        await ChartLineModel.updateOne(key, { $set: { tool: clean.tool, points: clean.points } }, { upsert: true });
        return {};
    } catch (e) {
        console.error('Error saving chart line:', e);
        return { error: 'Couldn’t save that line. It will be gone after a reload.' };
    }
}

// One line, or every line on this stock when no id is given
export async function deleteChartLines(symbol: string, lineId?: string): Promise<Result> {
    const userId = await requireUserId();
    const ticker = parseSymbol(symbol);
    if (!ticker || (lineId !== undefined && !isLineId(lineId))) return { error: 'That line can’t be deleted.' };
    try {
        await connectToDatabase();
        await ChartLineModel.deleteMany({ userId, symbol: ticker, ...(lineId !== undefined && { lineId }) });
        return {};
    } catch (e) {
        console.error('Error deleting chart lines:', e);
        return { error: 'Couldn’t delete that. It will be back after a reload.' };
    }
}
