"use client";

import { LiveDashboard } from "@/components/LiveDashboard";
import { MarketIndices } from "@/components/MarketIndices";
import { MarketStatusBar } from "@/components/MarketStatusBar";

export default function Home() {
  return (
    <div className="panel px-3 py-4 sm:px-5">
      <div className="px-1 sm:px-0">
        <MarketStatusBar />
      </div>
      <div className="mt-3">
        <MarketIndices />
      </div>
      <h2 className="mb-3 mt-7 px-1 text-[17px] font-bold text-ink-1 sm:px-0">실시간 차트</h2>
      <LiveDashboard />
    </div>
  );
}
