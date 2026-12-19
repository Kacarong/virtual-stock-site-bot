"use client";

import { useState } from "react";
import { useIndicators } from "@/lib/useIndicators";
import { Footer } from "@/components/Footer";

function fmtIdx(price: number, key: string): string {
  if (key === "USDKRW") return price.toLocaleString(undefined, { maximumFractionDigits: 1 });
  return price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 토스증권식 하단 바: 투자 유의사항 + 주요 지수 흐름. */
export function BottomBar() {
  const { data } = useIndicators();
  const [noticeOpen, setNoticeOpen] = useState(false);
  return (
    <>
      <div className="sticky bottom-0 z-20 mt-6 flex h-10 items-center gap-3 border-t border-bg-3 bg-bg-2/95 px-3 backdrop-blur">
        <button
          onClick={() => setNoticeOpen(true)}
          className="chip shrink-0 !text-ink-1"
        >
          투자 유의사항
        </button>
        <span className="h-3 w-px shrink-0 bg-bg-3" />
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-5 overflow-x-auto whitespace-nowrap text-[13px]">
          {(data || []).map((it) => {
            const prev = it.change_pct === -100 ? 0 : it.price / (1 + it.change_pct / 100);
            const diff = it.price - prev;
            const c = it.change_pct > 0 ? "text-up" : it.change_pct < 0 ? "text-down" : "text-ink-3";
            return (
              <span key={it.key} className="flex shrink-0 items-center gap-1.5">
                <span className="text-ink-2">{it.label}</span>
                <span className="font-semibold text-ink-1">{fmtIdx(it.price, it.key)}</span>
                <span className={c}>
                  {diff > 0 ? "+" : ""}
                  {fmtIdx(diff, it.key)} ({Math.abs(it.change_pct).toFixed(2)}%)
                </span>
              </span>
            );
          })}
        </div>
      </div>
      {noticeOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4"
          onClick={() => setNoticeOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-bg-1 p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-3 text-[17px] font-bold text-ink-1">투자 유의사항</h3>
            <Footer />
            <button
              onClick={() => setNoticeOpen(false)}
              className="mt-5 w-full rounded-[9px] bg-brand py-2.5 text-[14px] font-semibold text-white"
            >
              확인
            </button>
          </div>
        </div>
      )}
    </>
  );
}
