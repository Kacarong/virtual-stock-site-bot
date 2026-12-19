"use client";

import { useState } from "react";
import { HoldingsView } from "@/components/HoldingsView";
import { OrdersView } from "@/components/OrdersView";

export default function AccountPage() {
  const [tab, setTab] = useState<"holdings" | "orders">("holdings");
  return (
    <div className="space-y-3">
      <div className="flex gap-1 pt-1">
        {(
          [
            ["holdings", "보유종목"],
            ["orders", "주문·거래"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`rounded-full px-3 py-2 text-[14px] font-semibold transition ${
              tab === k ? "bg-bg-3/70 text-ink-1" : "text-ink-3 hover:text-ink-2"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "holdings" ? <HoldingsView /> : <OrdersView />}
    </div>
  );
}
