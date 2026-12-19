"use client";

import useSWR from "swr";
import { api } from "@/lib/api";

type Status = {
  [m: string]: {
    open: boolean;
    next_open: string | null;
    session?: string | null;
  };
};

const fetcher = (u: string) => api(u);

const LABELS: { key: string; label: string }[] = [
  { key: "KRX", label: "국내" },
  { key: "NASDAQ", label: "해외" },
  { key: "UPBIT", label: "코인" },
];

/** 토스증권식 장 상태 표시 (● 국내 장 닫힘 ● 해외 정규장 …) */
export function MarketStatusBar() {
  const { data } = useSWR<Status>("/market/status", fetcher, {
    refreshInterval: 15000,
    keepPreviousData: true,
  });
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {LABELS.map((m) => {
        const st = data?.[m.key];
        const open = st?.open ?? m.key === "UPBIT";
        const text =
          m.key === "UPBIT" ? "24시간" : st?.session || (open ? "장 열림" : "장 닫힘");
        return (
          <span
            key={m.key}
            className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-ink-1"
            title={
              !open && st?.next_open
                ? "다음 개장: " + new Date(st.next_open).toLocaleString("ko-KR")
                : ""
            }
          >
            <span className={`h-1.5 w-1.5 rounded-full ${open ? "bg-[#03b26c]" : "bg-ink-4"}`} />
            {m.label} {text}
          </span>
        );
      })}
    </div>
  );
}
