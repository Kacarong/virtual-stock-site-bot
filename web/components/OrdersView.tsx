"use client";

import { useState } from "react";
import useSWR from "swr";
import { api, fmtPrice, fmtQty, isUnauthorized } from "@/lib/api";
import { LoginRequired } from "@/components/LoginRequired";

const fetcher = (u: string) => api(u);

const TYPE_KO: Record<string, string> = { MARKET: "시장가", LIMIT: "지정가", SCHEDULED: "예약" };
const STATUS_KO: Record<string, string> = {
  PENDING: "대기",
  FILLED: "체결",
  CANCELLED: "취소",
  REJECTED: "거절",
};

export function OrdersView() {
  const [tab, setTab] = useState<"pending" | "all" | "trades">("pending");
  const { data: orders, error: ordersError, mutate } = useSWR<any[]>(
    tab === "trades" ? null : `/orders?${tab === "pending" ? "status=PENDING" : ""}`,
    fetcher,
    { refreshInterval: 3000 }
  );
  const { data: trades, error: tradesError } = useSWR<any[]>(
    tab === "trades" ? "/orders/trades" : null,
    fetcher,
    { refreshInterval: 5000 }
  );

  if (isUnauthorized(ordersError) || isUnauthorized(tradesError)) {
    return <LoginRequired message="주문·거래 내역을 보려면 로그인이 필요합니다." />;
  }

  async function cancel(id: number) {
    if (!confirm("이 주문을 취소할까요?")) return;
    try {
      await api(`/orders/${id}`, { method: "DELETE" });
      mutate();
    } catch (e: any) {
      alert(e.message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {([
          ["pending", "대기 주문"],
          ["all", "전체 주문"],
          ["trades", "체결 내역"],
        ] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`rounded-xl px-4 py-2 text-sm ${
              tab === k ? "bg-brand text-brand-fg" : "bg-bg-2 text-ink-2"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "trades" ? (
        <div className="overflow-x-auto panel">
          {!trades?.length ? (
            <div className="p-8 text-center text-sm text-ink-3">체결 내역 없음</div>
          ) : (
            <table className="w-full whitespace-nowrap text-sm">
              <thead className="bg-bg-2 text-xs text-ink-3">
                <tr>
                  <th className="px-4 py-2 text-left">시각</th>
                  <th className="px-4 py-2 text-left">종목</th>
                  <th className="px-4 py-2 text-left">구분</th>
                  <th className="px-4 py-2 text-right">가격</th>
                  <th className="px-4 py-2 text-right">수량</th>
                  <th className="px-4 py-2 text-right">수수료</th>
                  <th className="px-4 py-2 text-right">세금</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((t) => (
                  <tr key={t.id} className="border-t border-bg-3">
                    <td className="px-4 py-2 text-xs text-ink-3">
                      {new Date(t.executed_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-2">{t.name}</td>
                    <td className={`px-4 py-2 ${t.side === "BUY" ? "text-up" : "text-down"}`}>
                      {t.side === "BUY" ? "구매" : "판매"}
                    </td>
                    <td className="px-4 py-2 text-right">{fmtPrice(t.price, t.market)}</td>
                    <td className="px-4 py-2 text-right">{fmtQty(t.qty, t.market)}</td>
                    <td className="px-4 py-2 text-right text-ink-3">
                      {fmtPrice(t.fee, t.market)}
                    </td>
                    <td className="px-4 py-2 text-right text-ink-3">
                      {fmtPrice(t.tax, t.market)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto panel">
          {!orders?.length ? (
            <div className="p-8 text-center text-sm text-ink-3">주문 없음</div>
          ) : (
            <table className="w-full whitespace-nowrap text-sm">
              <thead className="bg-bg-2 text-xs text-ink-3">
                <tr>
                  <th className="px-4 py-2 text-left">시각</th>
                  <th className="px-4 py-2 text-left">종목</th>
                  <th className="px-4 py-2 text-left">구분</th>
                  <th className="px-4 py-2 text-left">유형</th>
                  <th className="px-4 py-2 text-right">수량</th>
                  <th className="px-4 py-2 text-right">지정가</th>
                  <th className="px-4 py-2 text-left">상태</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="border-t border-bg-3">
                    <td className="px-4 py-2 text-xs text-ink-3">
                      {new Date(o.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-2">{o.name}</td>
                    <td className={`px-4 py-2 ${o.side === "BUY" ? "text-up" : "text-down"}`}>
                      {o.side === "BUY" ? "구매" : "판매"}
                    </td>
                    <td className="px-4 py-2 text-ink-3">{TYPE_KO[o.order_type] ?? o.order_type}</td>
                    <td className="px-4 py-2 text-right">{fmtQty(o.qty, o.market)}</td>
                    <td className="px-4 py-2 text-right">
                      {o.limit_price ? fmtPrice(o.limit_price, o.market) : "-"}
                    </td>
                    <td className="px-4 py-2" title={o.reject_reason || undefined}>
                      {STATUS_KO[o.status] ?? o.status}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {o.status === "PENDING" && (
                        <button
                          onClick={() => cancel(o.id)}
                          className="rounded border border-bg-3 px-2 py-1 text-xs hover:bg-bg-2"
                        >
                          취소
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
