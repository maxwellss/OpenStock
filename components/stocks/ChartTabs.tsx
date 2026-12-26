'use client';

import { useEffect, useState } from "react";
import { CandlestickChart } from "lucide-react";
import Panel from "@/components/Panel";
import MyChart from "@/components/stocks/MyChart";
import StockChart from "@/components/stocks/StockChart";
import { cn, isChartEmbeddable, tradingViewSymbolUrl } from "@/lib/utils";

const TABS = [
    { id: 'tradingview', label: 'TradingView' },
    { id: 'mine', label: 'My chart' },
] as const;
type Tab = (typeof TABS)[number]['id'];
const STORAGE_KEY = 'openstock:chart-tab';

// Two charts for the same stock: TradingView's live embed, which forgets drawings, and ours, which saves them.
export default function ChartTabs({ symbol, tvSymbol, scriptUrl }: { symbol: string; tvSymbol: string; scriptUrl: string }) {
    const embeddable = isChartEmbeddable(tvSymbol);
    // null until the browser's last choice is read, so only one chart ever loads
    const [tab, setTab] = useState<Tab | null>(null);
    useEffect(() => {
        let saved: string | null = null;
        try { saved = localStorage.getItem(STORAGE_KEY); } catch { /* storage unavailable */ }
        // Where TradingView refuses the exchange, our chart is the only one with anything to show
        setTab(!embeddable || saved === 'mine' ? 'mine' : 'tradingview');
    }, [embeddable]);

    const choose = (next: Tab) => {
        setTab(next);
        try { localStorage.setItem(STORAGE_KEY, next); } catch { /* private mode: still applies for this visit */ }
    };

    const tabs = (
        <div className="flex flex-none gap-1" role="group" aria-label="Chart">
            {TABS.map(({ id, label }) => (
                <button key={id} type="button" onClick={() => choose(id)} aria-pressed={tab === id} className={cn('btn btn-ghost h-8 px-2.5 text-[13px]', tab === id && 'is-on')}>
                    {label}
                </button>
            ))}
        </div>
    );

    if (tab === 'mine') return <MyChart key={symbol} symbol={symbol} tabs={tabs} />;
    if (embeddable) return <StockChart tvSymbol={tvSymbol} scriptUrl={scriptUrl} tabs={tabs} ready={tab !== null} />;
    return (
        // TradingView refuses this exchange's chart in embeds; say so instead of showing its error
        <Panel title="Chart" sub="Only on TradingView for this exchange" action={tabs}>
            <div className="empty-state py-14">
                <span className="empty-icon"><CandlestickChart className="size-5" /></span>
                <h3>Chart not available here</h3>
                <p className="max-w-80 text-[13px]">
                    TradingView doesn’t license {tvSymbol.split(':')[0]} charts for other sites. My chart, financials, technicals and the profile below still work.
                </p>
                <a href={tradingViewSymbolUrl(tvSymbol)} target="_blank" rel="noopener noreferrer" className="btn btn-ghost mt-2">
                    Open chart on TradingView
                </a>
            </div>
        </Panel>
    );
}
