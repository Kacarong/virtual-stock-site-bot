"use client";

import { useIndicators } from "@/lib/useIndicators";

/** 지수 미니 차트 (영역 채움 + 선). 상승=빨강, 하락=파랑. */
function Spark({ data, up }: { data: number[]; up: boolean }) {
  if (!data || data.length < 2) return <div className="h-[44px] min-w-0 max-w-[104px] flex-1" />;
  const w = 104;
  const h = 44;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const rng = max - min || 1;
  const pts = data.map((v, i) => [(i / (data.length - 1)) * w, h - 2 - ((v - min) / rng) * (h - 6)]);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `0,${h} ${line} ${w},${h}`;
  const color = up ? "rgb(var(--up))" : "rgb(var(--down))";
  const id = up ? "spark-up" : "spark-down";
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="h-[44px] min-w-0 max-w-[104px] flex-1 overflow-visible"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={area} fill={`url(#${id})`} />
      <polyline
        points={line}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function fmt(price: number, key: string) {
  if (key === "USDKRW") return price.toLocaleString(undefined, { maximumFractionDigits: 1 });
  return price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 홈 상단 주요 지수 (코스피·코스닥·나스닥·S&P 500·달러 환율) */
export function MarketIndices() {
  const { data } = useIndicators();
  const items = data || [];
  if (items.length === 0) return <div className="h-[76px]" />;
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
      {items.map((it) => {
        const up = it.change_pct >= 0;
        const prev = it.price / (1 + it.change_pct / 100);
        const diff = it.price - prev;
        const c = it.change_pct > 0 ? "text-up" : it.change_pct < 0 ? "text-down" : "text-ink-3";
        return (
          <div key={it.key} className="flex items-center justify-between gap-2 rounded-[12px] px-3 py-2.5 hover:bg-bg-2">
            <div className="shrink-0 whitespace-nowrap">
              <div className="text-[13px] font-semibold text-ink-2">{it.label}</div>
              <div className="mt-0.5 text-[15px] font-bold text-ink-1">{fmt(it.price, it.key)}</div>
              <div className={`text-[12px] font-medium ${c}`}>
                {diff > 0 ? "+" : ""}
                {fmt(diff, it.key)} ({Math.abs(it.change_pct).toFixed(2)}%)
              </div>
            </div>
            <Spark data={it.spark} up={up} />
          </div>
        );
      })}
    </div>
  );
}
