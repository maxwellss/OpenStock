'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Chart, OverlayCreate, OverlayEvent } from "klinecharts";
import { Maximize2, Minimize2, PencilLine, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import Panel from "@/components/Panel";
import {
    DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { deleteChartLines, getChartBars, getMyChart, saveChartLine, saveChartSettings } from "@/lib/actions/chart.actions";
import {
    atr, CHART_INDICATORS, CHART_INTERVALS, chartTimeToReal, LINE_TOOLS, macd, realTimeToChart, stochastic,
    type ChartBar, type ChartBars, type ChartInterval, type ChartLine, type ChartSettings,
} from "@/lib/my-chart";
import { cn } from "@/lib/utils";

const PRICE_HEIGHT = 460, SUBCHART_HEIGHT = 100; // volume, RSI and the like each get their own strip below the price
const PRICE_PANE = 'candle_pane';
const UP = '#4bb56b', DOWN = '#e8695f', BRAND = '#5fd6bd', FAINT = '#8f8c82', LINE = 'rgba(255, 255, 255, 0.05)';
const CLICKS = ['', 'one point', 'two points', 'three points'];

type KLine = typeof import('klinecharts');
type Loaded = { bars: ChartBar[]; interval: ChartInterval };

// The library's MACD, stochastic and ATR differ from TradingView's or don't exist, so ours are registered under their own names
function registerIndicators({ registerIndicator }: KLine) {
    registerIndicator({
        name: 'TV_MACD', shortName: 'MACD', calcParams: [12, 26, 9], precision: 2,
        figures: [
            {
                key: 'hist', title: 'Hist: ', type: 'bar', baseValue: 0,
                styles: ({ data }) => ({ color: ((data.current as { hist?: number } | null)?.hist ?? 0) >= 0 ? UP : DOWN }),
            },
            { key: 'macd', title: 'MACD: ', type: 'line' },
            { key: 'signal', title: 'Signal: ', type: 'line' },
        ],
        calc: (bars, { calcParams }) => macd(bars, calcParams as number[]),
    });
    registerIndicator({
        name: 'TV_STOCH', shortName: 'Stoch', calcParams: [14, 1, 3], precision: 2,
        figures: [{ key: 'k', title: '%K: ', type: 'line' }, { key: 'd', title: '%D: ', type: 'line' }],
        calc: (bars, { calcParams }) => stochastic(bars, calcParams as number[]),
    });
    registerIndicator({
        name: 'TV_ATR', shortName: 'ATR', calcParams: [14], precision: 2,
        figures: [{ key: 'atr', title: 'ATR: ', type: 'line' }],
        calc: (bars, { calcParams }) => atr(bars, calcParams as number[]),
    });
}

const INDICATOR_SETUP: Record<string, { name: string; calcParams?: number[]; precision?: number; onPrice?: boolean }> = {
    VOL: { name: 'VOL', calcParams: [20] },
    MA: { name: 'MA', calcParams: [20, 50, 200], onPrice: true },
    EMA: { name: 'EMA', calcParams: [20, 50], onPrice: true },
    BOLL: { name: 'BOLL', calcParams: [20, 2], onPrice: true },
    RSI: { name: 'RSI', calcParams: [14], precision: 2 },
    MACD: { name: 'TV_MACD' },
    STOCH: { name: 'TV_STOCH' },
    ATR: { name: 'TV_ATR' },
};

function drawIndicators(chart: Chart, ids: string[]) {
    chart.removeIndicator();
    for (const id of ids) {
        const { onPrice, ...setup } = INDICATOR_SETUP[id];
        chart.createIndicator({ ...setup, ...(onPrice && { paneId: PRICE_PANE }) }, onPrice);
    }
}

const report = ({ error }: { error?: string }) => { if (error) toast.error(error); };
const unreachable = () => toast.error('Couldn’t reach the server, so your last change isn’t saved.');

// Our own candles with the user's lines and indicators, saved to their account (TradingView's embed can't be read from outside)
export default function MyChart({ symbol, tabs }: { symbol: string; tabs: ReactNode }) {
    const frameRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<Chart | null>(null);
    const loadedRef = useRef<Loaded>({ bars: [], interval: '1d' });
    const linesRef = useRef(new Map<string, ChartLine>());
    const drawingRef = useRef<string | null>(null);
    const latestRef = useRef(0); // newest load wins when intervals are switched quickly

    const [settings, setSettings] = useState<ChartSettings | null>(null);
    const [status, setStatus] = useState<'loading' | 'ready' | 'no-data' | 'failed'>('loading');
    const [attempt, setAttempt] = useState(0);
    const [drawing, setDrawing] = useState<number | null>(null); // clicks the line being drawn needs
    const [selected, setSelected] = useState<string | null>(null);
    const [lineCount, setLineCount] = useState(0);
    const [expanded, setExpanded] = useState(false);

    const saveLine = useCallback(({ overlay }: Pick<OverlayEvent<unknown>, 'overlay'>) => {
        const { bars, interval } = loadedRef.current;
        const line: ChartLine = {
            id: overlay.id,
            tool: overlay.name,
            points: overlay.points.map(({ timestamp, value }) => ({
                ...(timestamp !== undefined && { timestamp: chartTimeToReal(timestamp, bars, interval) }),
                ...(value !== undefined && { value }),
            })),
        };
        linesRef.current.set(line.id, line);
        setLineCount(linesRef.current.size);
        saveChartLine(symbol, line).then(report, unreachable);
    }, [symbol]);

    const overlay = useCallback((id: string, tool: string): OverlayCreate => ({
        id,
        name: tool,
        onDrawEnd: (event) => {
            drawingRef.current = null;
            setDrawing(null);
            saveLine(event);
        },
        onPressedMoveEnd: (event) => { if (linesRef.current.has(id)) saveLine(event); },
        onSelected: () => setSelected(id),
        onDeselected: () => setSelected((current) => (current === id ? null : current)),
        // The library deletes a line on right-click, too easy to do by accident now that lines are kept
        onRightClick: (event) => event.preventDefault?.(),
    }), [saveLine]);

    const show = useCallback((data: ChartBars | null, interval: ChartInterval) => {
        const chart = chartRef.current;
        if (!chart) return;
        if (drawingRef.current) { drawingRef.current = null; setDrawing(null); }
        setSelected(null);
        chart.removeOverlay();
        loadedRef.current = { bars: data?.bars ?? [], interval };
        if (!data) return setStatus('no-data');
        chart.setTimezone(data.timezone);
        chart.setSymbol({ ticker: symbol, pricePrecision: data.precision, volumePrecision: 0 });
        chart.setPeriod(CHART_INTERVALS[interval].period);
        for (const line of linesRef.current.values()) {
            chart.createOverlay({
                ...overlay(line.id, line.tool),
                points: line.points.map((p) => ({ ...p, ...(p.timestamp !== undefined && { timestamp: realTimeToChart(p.timestamp, data.bars, interval) }) })),
            });
        }
        setStatus('ready');
    }, [symbol, overlay]);

    // Create the chart, then fill it with what the user saved
    useEffect(() => {
        const frame = frameRef.current;
        if (!frame) return;
        let cancelled = false;
        let dispose: (() => void) | undefined;
        setStatus('loading');
        (async () => {
            try {
                const [klinecharts, saved] = await Promise.all([import('klinecharts'), getMyChart(symbol)]);
                if (cancelled) return;
                registerIndicators(klinecharts);
                const chart = klinecharts.init(frame, { styles: 'dark' });
                if (!chart) throw new Error('Chart could not start');
                dispose = () => { klinecharts.dispose(frame); chartRef.current = null; };
                chartRef.current = chart;
                chart.setStyles({
                    grid: { horizontal: { color: LINE }, vertical: { color: LINE } },
                    candle: {
                        bar: {
                            upColor: UP, downColor: DOWN, upBorderColor: UP, downBorderColor: DOWN, upWickColor: UP, downWickColor: DOWN,
                        },
                        priceMark: { last: { upColor: UP, downColor: DOWN } },
                    },
                    xAxis: { tickText: { color: FAINT } },
                    yAxis: { tickText: { color: FAINT } },
                    indicator: { bars: [{ upColor: UP, downColor: DOWN, noChangeColor: FAINT }] },
                    overlay: {
                        line: { color: BRAND },
                        point: { color: BRAND, activeColor: BRAND },
                        text: { color: BRAND, backgroundColor: 'transparent', borderColor: 'transparent' },
                    },
                });
                chart.setDataLoader({ getBars: ({ type, callback }) => callback(type === 'init' ? loadedRef.current.bars : [], false) });
                linesRef.current = new Map(saved.lines.map((line) => [line.id, line]));
                setLineCount(saved.lines.length);
                setSettings(saved.settings);
                drawIndicators(chart, saved.settings.indicators);
                show(saved.data, saved.settings.interval);
            } catch (e) {
                console.error('My chart failed to load', e);
                dispose?.();
                dispose = undefined;
                if (!cancelled) setStatus('failed');
            }
        })();
        return () => { cancelled = true; dispose?.(); };
    }, [symbol, show, attempt]);

    const change = (next: ChartSettings) => {
        setSettings(next);
        saveChartSettings(next).then(report, unreachable);
    };

    const pickInterval = async (interval: ChartInterval) => {
        if (!settings || interval === settings.interval) return;
        change({ ...settings, interval });
        const load = ++latestRef.current;
        setStatus('loading');
        const data = await getChartBars(symbol, interval).catch(() => null);
        if (load === latestRef.current) show(data, interval);
    };

    const toggleIndicator = (id: string) => {
        if (!settings || !chartRef.current) return;
        const indicators = CHART_INDICATORS.map((i) => i.id).filter((i) => (i === id) !== settings.indicators.includes(i));
        drawIndicators(chartRef.current, indicators);
        change({ ...settings, indicators });
    };

    const cancelDrawing = useCallback(() => {
        if (!drawingRef.current) return;
        chartRef.current?.removeOverlay({ id: drawingRef.current });
        drawingRef.current = null;
        setDrawing(null);
    }, []);

    const draw = (tool: (typeof LINE_TOOLS)[number]) => {
        cancelDrawing();
        const id = crypto.randomUUID();
        drawingRef.current = id;
        setDrawing(tool.points);
        chartRef.current?.createOverlay(overlay(id, tool.id));
    };

    const remove = useCallback((id: string) => {
        chartRef.current?.removeOverlay({ id });
        linesRef.current.delete(id);
        setLineCount(linesRef.current.size);
        setSelected(null);
        deleteChartLines(symbol, id).then(report, unreachable);
    }, [symbol]);

    const removeAll = () => {
        if (!window.confirm(`Delete all ${lineCount} saved lines on ${symbol}? This can’t be undone.`)) return;
        cancelDrawing();
        chartRef.current?.removeOverlay();
        linesRef.current.clear();
        setLineCount(0);
        setSelected(null);
        deleteChartLines(symbol).then(report, unreachable);
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest('input, textarea, select, [contenteditable], [role=menu], [role=dialog]')) return;
            if (e.key === 'Escape') {
                if (drawingRef.current) cancelDrawing();
                else setExpanded(false);
            } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
                e.preventDefault();
                remove(selected);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [selected, remove, cancelDrawing]);

    useEffect(() => {
        document.body.style.overflow = expanded ? 'hidden' : '';
        return () => { document.body.style.overflow = ''; };
    }, [expanded]);

    const ready = status === 'ready';
    const subcharts = settings?.indicators.filter((id) => !INDICATOR_SETUP[id].onPrice).length ?? 1;
    const button = 'btn btn-ghost h-8 px-2.5 text-[13px]';

    return (
        <Panel title="Chart" sub="Prices from Yahoo Finance, may be delayed · lines and settings save to your account" action={tabs}>
            {expanded && <div className="fixed inset-0 z-50 bg-page/70 backdrop-blur-[3px]" onClick={() => setExpanded(false)} />}
            <div
                className={cn('tv-frame flex flex-col', expanded && 'fixed inset-3 z-50 shadow-[0_0_0_4px_var(--frame),0_24px_60px_oklch(0_0_0/0.6)]')}
                style={expanded ? { position: 'fixed' } : { height: PRICE_HEIGHT + subcharts * SUBCHART_HEIGHT }}
            >
                <div className="flex flex-wrap items-center gap-1.5 border-b border-line p-2">
                    <div className="flex gap-1" role="group" aria-label="Interval">
                        {(Object.keys(CHART_INTERVALS) as ChartInterval[]).map((id) => (
                            <button key={id} type="button" disabled={!settings} onClick={() => pickInterval(id)} aria-pressed={settings?.interval === id} className={cn(button, settings?.interval === id && 'is-on')}>
                                {CHART_INTERVALS[id].label}
                            </button>
                        ))}
                    </div>
                    <DropdownMenu>
                        <DropdownMenuTrigger className={button} disabled={!settings}>
                            <SlidersHorizontal /> Indicators{settings?.indicators.length ? <span className="num text-faint">{settings.indicators.length}</span> : null}
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="w-64">
                            <DropdownMenuLabel className="text-[12px] font-normal text-faint">Saved to your account, for every stock</DropdownMenuLabel>
                            {CHART_INDICATORS.map(({ id, label }) => (
                                <DropdownMenuCheckboxItem key={id} checked={settings?.indicators.includes(id) ?? false} onCheckedChange={() => toggleIndicator(id)} onSelect={(e) => e.preventDefault()}>
                                    {label}
                                </DropdownMenuCheckboxItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <DropdownMenu>
                        <DropdownMenuTrigger className={button} disabled={!ready}>
                            <PencilLine /> Draw{lineCount ? <span className="num text-faint">{lineCount}</span> : null}
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="w-56">
                            <DropdownMenuLabel className="text-[12px] font-normal text-faint">Saved to your account, for {symbol}</DropdownMenuLabel>
                            {LINE_TOOLS.map((tool) => <DropdownMenuItem key={tool.id} onSelect={() => draw(tool)}>{tool.label}</DropdownMenuItem>)}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem disabled={lineCount === 0} onSelect={removeAll}>Delete all lines…</DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    {selected && <button type="button" className={button} onClick={() => remove(selected)}><Trash2 /> Delete line</button>}
                    {drawing !== null && (
                        <>
                            <span className="text-[13px] text-brand-ink" role="status">Click {CLICKS[drawing]} on the chart</span>
                            <button type="button" className={button} onClick={cancelDrawing}>Cancel</button>
                        </>
                    )}
                    <button type="button" onClick={() => setExpanded(!expanded)} className="icon-btn ml-auto" aria-label={expanded ? 'Exit full screen' : 'Full screen'} title={expanded ? 'Exit full screen (Esc)' : 'Full screen'}>
                        {expanded ? <Minimize2 /> : <Maximize2 />}
                    </button>
                </div>
                <div className="relative min-h-0 flex-1">
                    <div ref={frameRef} className="h-full w-full" />
                    {!ready && (
                        <div className="empty-state absolute inset-0 z-10 justify-center bg-card">
                            {status === 'loading' && <p className="text-[13px]">Loading chart…</p>}
                            {status === 'no-data' && (
                                <>
                                    <h3>No prices for {symbol}</h3>
                                    <p className="max-w-80 text-[13px]">Yahoo Finance didn’t send any at this interval. Try another interval, or come back in a few minutes. Your lines are safe.</p>
                                </>
                            )}
                            {status === 'failed' && (
                                <>
                                    <h3>Couldn’t load your chart</h3>
                                    <p className="max-w-80 text-[13px]">Your saved lines and settings couldn’t be read just now. Nothing has been changed.</p>
                                    <button type="button" className="btn btn-ghost mt-2" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
                                </>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </Panel>
    );
}
