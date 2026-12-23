"use client";

import useSWR from "swr";
import { api, fmtSmart } from "@/lib/api";

type Trade = { price: number; volume: number; timestamp: string | null };

const fetcher = (u: string) => api(u);

function fmtP(v: number, market: string): string {
  if (!isFinite(v)) return "-";
  if (market === "UPBIT") return fmtSmart(v); // 코인은 가격대별 소수점 (1원 미만 코인이 0으로 보이던 문제)
  if (market === "KRX") return Math.round(v).toLocaleString();
  return "$" + v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// 코인 수량은 크기별 소수점 (기본 3자리면 0.0001 BTC가 0으로 보인다)
function fmtV(v: number, market: string): string {
  return market === "UPBIT" ? fmtSmart(v) : v.toLocaleString();
}

function fmtT(ts: string | null): string {
  if (!ts) return "-";
  try {
    return new Date(ts).toLocaleTimeString("ko-KR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return "-";
  }
}

/** 토스증권식 "시세" 패널: 실시간 체결가 · 체결량 · 등락률 · 시간 */
export function RecentTrades({
  market,
  code,
  prevClose,
}: {
  market: string;
  code: string;
  prevClose?: number | null;
}) {
  const { data, error } = useSWR<Trade[]>(`/market/trades/${market}/${code}?count=30`, fetcher, {
    refreshInterval: 2000,
    keepPreviousData: true,
  });
  const trades = data || [];
  const unit = market === "UPBIT" ? "" : market === "KRX" ? "원" : "";

  return (
    <section className="panel">
      <div className="flex h-11 items-center border-b border-bg-3 px-3">
        <span className="chip chip-on">시세</span>
        <span className="ml-2 text-[12px] text-ink-3">실시간 체결</span>
      </div>
      {trades.length === 0 ? (
        <p className="py-10 text-center text-[13px] text-ink-3">{data || error ? "체결 내역이 없어요" : "불러오는 중…"}</p>
      ) : (
        <div className="thin-scroll max-h-80 overflow-y-auto">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 bg-bg-1 text-[12px] text-ink-3">
              <tr className="border-b border-bg-3">
                <th className="px-4 py-2 text-left font-medium">체결가</th>
                <th className="px-4 py-2 text-right font-medium">체결량</th>
                <th className="px-4 py-2 text-right font-medium">등락률</th>
                <th className="px-4 py-2 text-right font-medium">시간</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t, i) => {
                const prev = trades[i + 1]?.price;
                // 체결량 색: 직전 체결보다 오르면 빨강(구매 체결), 내리면 파랑
                const vcls =
                  prev == null ? "text-ink-2" : t.price > prev ? "text-up" : t.price < prev ? "text-down" : "text-ink-2";
                const pct = prevClose ? ((t.price - prevClose) / prevClose) * 100 : null;
                const pcls = pct == null || pct === 0 ? "text-ink-2" : pct > 0 ? "text-up" : "text-down";
                return (
                  <tr key={i} className="hover:bg-bg-2">
                    <td className="px-4 py-2 font-semibold text-ink-1">
                      {fmtP(t.price, market)}
                      {unit}
                    </td>
                    <td className={`px-4 py-2 text-right font-medium ${vcls}`}>{fmtV(t.volume, market)}</td>
                    <td className={`px-4 py-2 text-right ${pcls}`}>
                      {pct == null ? "-" : `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%`}
                    </td>
                    <td className="px-4 py-2 text-right text-ink-3">{fmtT(t.timestamp)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
