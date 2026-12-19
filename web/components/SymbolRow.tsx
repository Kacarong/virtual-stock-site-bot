"use client";

import Link from "next/link";
import { fmtSmart } from "@/lib/api";
import { StockLogo } from "@/components/StockLogo";

const isUSMarket = (m: string) => m === "NASDAQ" || m === "NYSE" || m === "AMEX";

/** 사이드 패널용 가격 표기: 국내·코인=원, 해외=원화 환산 또는 달러. */
export function fmtSidePrice(
  v: number,
  market: string,
  showKrw: boolean,
  rate: number | null
): string {
  if (!isFinite(v)) return "-";
  if (isUSMarket(market)) {
    if (showKrw && rate) return Math.round(v * rate).toLocaleString() + "원";
    return "$" + v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (market === "UPBIT") return fmtSmart(v) + "원";
  return Math.round(v).toLocaleString() + "원";
}

/** 토스증권 사이드 패널식 종목 한 줄: 로고 · 이름 | 현재가 · 등락(원, %). */
export function SymbolRow({
  market,
  code,
  name,
  price,
  prevClose,
  showKrw,
  rate,
  action,
}: {
  market: string;
  code: string;
  name: string;
  price: number | null;
  prevClose: number | null;
  showKrw: boolean;
  rate: number | null;
  action?: React.ReactNode;
}) {
  const diff = price != null && prevClose ? price - prevClose : null;
  const pct = diff != null && prevClose ? (diff / prevClose) * 100 : null;
  const color =
    diff == null ? "text-ink-3" : diff > 0 ? "text-up" : diff < 0 ? "text-down" : "text-ink-3";
  return (
    <li className="group">
      <Link
        href={`/symbols/${market}/${encodeURIComponent(code)}`}
        className="flex items-center gap-3 rounded-[10px] px-3 py-2 transition hover:bg-bg-2"
      >
        <StockLogo market={market} code={code} name={name} size={32} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink-1">{name}</span>
        <span className="shrink-0 text-right">
          <span className="block text-[13px] font-semibold text-ink-1">
            {price != null ? fmtSidePrice(price, market, showKrw, rate) : "-"}
          </span>
          {diff != null && pct != null && (
            <span className={`block text-[12px] font-medium ${color}`}>
              {diff > 0 ? "+" : diff < 0 ? "-" : ""}
              {fmtSidePrice(Math.abs(diff), market, showKrw, rate)} ({Math.abs(pct).toFixed(2)}%)
            </span>
          )}
        </span>
        {action}
      </Link>
    </li>
  );
}
