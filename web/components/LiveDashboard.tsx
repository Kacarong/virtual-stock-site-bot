"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, fmtSmart, isUnauthorized } from "@/lib/api";
import { useUsdToKrw } from "@/lib/useUsdToKrw";
import { useFxRate } from "@/lib/useIndicators";
import { StockLogo } from "@/components/StockLogo";

type Row = {
  market: string;
  code: string;
  name: string;
  price: number | null;
  change_pct: number | null;
  volume: number | null;
  value: number | null;
  market_cap?: number | null;
  symbol_id?: number | null;
  industry?: string | null;
  buy_ratio?: number | null;
};

type MarketKey = "KRX" | "US" | "UPBIT";
type Sort =
  | "value"
  | "volume"
  | "change"
  | "decline"
  | "market_cap"
  | "toss_value"
  | "toss_volume";

// 코인(UPBIT)에는 없는 정렬 (Toss 미지원 / 시총 미지원)
const NON_UPBIT_SORTS = ["market_cap", "toss_value", "toss_volume"];

const fetcher = (u: string) => api(u);

const MARKETS: { key: MarketKey; label: string }[] = [
  { key: "KRX", label: "국내" },
  { key: "US", label: "해외" },
  { key: "UPBIT", label: "코인" },
];

const SORTS: { key: Sort; label: string }[] = [
  { key: "toss_value", label: "토스 거래대금" },
  { key: "toss_volume", label: "토스 거래량" },
  { key: "value", label: "거래대금" },
  { key: "volume", label: "거래량" },
  { key: "change", label: "급상승" },
  { key: "decline", label: "급하락" },
  { key: "market_cap", label: "시가총액" },
];

function fmtCompact(n?: number | null): string {
  if (n == null) return "-";
  const v = Number(n);
  if (!isFinite(v) || v <= 0) return "-";
  const a = Math.abs(v);
  const f = (x: number) => x.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (a >= 1e12) return f(v / 1e12) + "조원";
  if (a >= 1e8) return f(v / 1e8) + "억원";
  if (a >= 1e4) return f(v / 1e4) + "만원";
  return Math.round(v).toLocaleString() + "원";
}

function fmtPriceCell(
  row: Row,
  showKrw: boolean,
  rate: number | null
): string {
  const v = row.price;
  if (v == null) return "-";
  const n = Number(v);
  if (!isFinite(n)) return "-";
  const isUS =
    row.market === "NASDAQ" || row.market === "NYSE" || row.market === "AMEX";
  if (isUS && showKrw && rate)
    return Math.round(n * rate).toLocaleString() + "원";
  // 코인은 1원 미만 소액도 소수점까지 표시 (가격대별 자동)
  if (row.market === "UPBIT") return fmtSmart(n) + "원";
  if (row.market === "KRX") return Math.round(n).toLocaleString() + "원";
  return "$" + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function pctText(n?: number | null): { t: string; c: string } {
  if (n == null || !isFinite(Number(n))) return { t: "-", c: "text-ink-3" };
  const v = Number(n);
  const sign = v > 0 ? "+" : "";
  const c = v > 0 ? "text-up" : v < 0 ? "text-down" : "text-ink-3";
  return { t: `${sign}${v.toFixed(2)}%`, c };
}

// 가격(trigger) 변동 시 등락률 셀에 배경 플래시. 색은 틱 방향이 아니라
// 현재 등락률 부호(양수=빨강, 음수=파랑)를 따른다.
function PctFlash({
  trigger,
  changePct,
  text,
  colorClass,
}: {
  trigger: number | null | undefined;
  changePct: number | null | undefined;
  text: string;
  colorClass: string;
}) {
  const prev = useRef<number | null | undefined>(trigger);
  const [n, setN] = useState(0);
  useEffect(() => {
    const p = prev.current;
    if (p != null && trigger != null && trigger !== p) {
      setN((x) => x + 1);
    }
    prev.current = trigger;
  }, [trigger]);
  const flashClass =
    n === 0
      ? ""
      : changePct != null && changePct < 0
      ? "flash-down"
      : "flash-up";
  return (
    <div className="text-right">
      <span
        key={n}
        className={`inline-block rounded-[4px] px-2 py-0.5 ${colorClass} ${flashClass}`}
      >
        {text}
      </span>
    </div>
  );
}

export function LiveDashboard() {
  const router = useRouter();
  const [market, setMarket] = useState<MarketKey>("KRX");
  const [sort, setSort] = useState<Sort>("toss_value");
  // 해외주식 원화/달러 표시 토글 (기본 원화, 페이지 간 공유)
  const [showKrw, setShowKrw] = useUsdToKrw();
  // 공개 지표 환율 — 비로그인이어도 원화 표시가 되도록 (포트폴리오 환율은 로그인해야 받는다)
  const rate = useFxRate();

  // 코인 실시간 스트림 (SSE) — 코인 탭에서만 구독, code→{price,change_pct} 덮어쓰기
  const [live, setLive] = useState<
    Record<string, { price: number; change_pct: number }>
  >({});
  useEffect(() => {
    if (market !== "UPBIT") {
      setLive({});
      return;
    }
    const es = new EventSource("/api/market/stream/coin");
    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        setLive((prev) => ({ ...prev, ...d }));
      } catch {}
    };
    return () => es.close();
  }, [market]);

  const sortsForMarket = SORTS.filter(
    (s) => !(market === "UPBIT" && NON_UPBIT_SORTS.includes(s.key))
  );

  const { data, error, isLoading } = useSWR<Row[]>(
    `/market/popular?market=${market}&sort=${sort}&limit=100`,
    fetcher,
    {
      refreshInterval: (latest) =>
        !latest || latest.length === 0 ? 2000 : 2000,
      keepPreviousData: true,
    }
  );

  const { data: watched, mutate: mutateWatch } = useSWR<any[]>(
    "/watchlist",
    fetcher,
    { shouldRetryOnError: false }
  );
  const watchedSet = new Set((watched || []).map((w) => w.symbol_id));

  async function toggleWatch(
    e: React.MouseEvent | React.KeyboardEvent,
    symbolId?: number | null
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (!symbolId) return;
    try {
      if (watchedSet.has(symbolId))
        await api(`/watchlist/${symbolId}`, { method: "DELETE" });
      else await api(`/watchlist/${symbolId}`, { method: "POST" });
      mutateWatch();
    } catch (err) {
      // 비로그인이면 아무 반응이 없던 문제 → 로그인 화면으로
      if (isUnauthorized(err)) router.push("/login");
    }
  }

  if (error?.message?.includes("401")) {
    router.replace("/login");
    return null;
  }

  // keepPreviousData 때문에 시장 탭을 바꿔도 이전 시장 데이터가 잠깐 남는다.
  // 현재 선택한 시장에 속한 행만 표시 → "탭 바꿔도 그대로" 방지(전환 중엔 로딩 표시).
  const marketMatches = (rowMarket: string, sel: MarketKey) => {
    if (sel === "US")
      return (
        rowMarket === "NASDAQ" ||
        rowMarket === "NYSE" ||
        rowMarket === "AMEX"
      );
    if (sel === "UPBIT") return rowMarket === "UPBIT";
    return rowMarket === "KRX";
  };
  const allRows = data || [];
  const rows = allRows.filter((r) => marketMatches(r.market, market));
  // data는 있는데 선택 시장과 안 맞으면 = 탭 전환 직후 새 데이터 대기 중
  const transitioning = allRows.length > 0 && rows.length === 0;

  // 코인은 시가총액·산업 컬럼 제외 → 그리드 트랙도 시장별로 다르게
  const isUpbit = market === "UPBIT";
  const gridCols = isUpbit
    ? "grid-cols-[20px_20px_1fr_96px_72px] sm:grid-cols-[24px_28px_1fr_120px_96px_110px] lg:grid-cols-[24px_28px_1fr_120px_96px_110px_120px]"
    : "grid-cols-[20px_20px_1fr_96px_72px] sm:grid-cols-[24px_28px_1fr_120px_96px_110px_110px] lg:grid-cols-[24px_28px_1fr_120px_96px_110px_110px_120px] xl:grid-cols-[24px_28px_1fr_120px_96px_110px_110px_120px_130px]";

  return (
    <section>
      {/* 시장 탭 + 정렬 탭 (토스증권식 회색 트랙 세그먼트) */}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="seg">
          {MARKETS.map((m) => (
            <button
              key={m.key}
              data-on={market === m.key} aria-pressed={market === m.key}
              onClick={() => {
                setMarket(m.key);
                if (m.key === "UPBIT" && NON_UPBIT_SORTS.includes(sort)) setSort("value");
              }}
              className="!flex-none"
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="seg no-scrollbar max-w-full overflow-x-auto">
          {sortsForMarket.map((s) => (
            <button
              key={s.key}
              data-on={sort === s.key} aria-pressed={sort === s.key}
              onClick={() => setSort(s.key)}
              className="!flex-none whitespace-nowrap"
            >
              {s.label}
            </button>
          ))}
        </div>
        {market === "US" && (
          <div className="seg ml-auto w-[76px]">
            <button data-on={!showKrw} aria-pressed={!showKrw} onClick={() => setShowKrw(false)} className="!px-0">
              $
            </button>
            <button data-on={showKrw} aria-pressed={showKrw} onClick={() => setShowKrw(true)} className="!px-0">
              원
            </button>
          </div>
        )}
      </div>

      {/* 랭킹 테이블 */}
      <div>
        <div
          className={`grid ${gridCols} items-center gap-2 border-b border-bg-3 px-2 py-2.5 text-[13px] text-ink-3`}
        >
          <div />
          <div className="text-center">순위</div>
          <div>종목</div>
          <div className="text-right">현재가</div>
          <div className="text-right">등락률</div>
          <div className="hidden text-right sm:block">거래대금</div>
          {!isUpbit && <div className="hidden text-right sm:block">시가총액</div>}
          <div className="hidden text-center lg:block">구매·판매 비율</div>
          {!isUpbit && <div className="hidden pl-2 xl:block">산업</div>}
        </div>

        {(isLoading || transitioning) && rows.length === 0 && (
          <div className="px-4 py-10 text-center text-sm text-ink-3">불러오는 중…</div>
        )}
        {!isLoading && !transitioning && rows.length === 0 && (
          <div className="px-4 py-10 text-center text-sm text-ink-3">
            데이터가 없습니다. (Toss 허용 IP 등록을 확인해 주세요)
          </div>
        )}

        {rows.map((row, i) => {
          // 코인은 실시간 스트림(live) 값으로 현재가/등락률 덮어쓰기
          const lv = isUpbit ? live[row.code] : undefined;
          const dispRow = lv ? { ...row, price: lv.price } : row;
          const p = pctText(lv ? lv.change_pct : row.change_pct);
          const watchedRow = !!row.symbol_id && watchedSet.has(row.symbol_id);
          return (
            <Link
              key={`${row.market}-${row.code}`}
              href={`/symbols/${row.market}/${encodeURIComponent(row.code)}`}
              className={`grid ${gridCols} h-[52px] items-center gap-2 rounded-[10px] px-2 text-[13px] font-semibold transition hover:bg-bg-2`}
            >
              <span
                role="button"
                tabIndex={0}
                aria-label={watchedRow ? "관심 종목에서 빼기" : "관심 종목에 담기"}
                aria-pressed={watchedRow}
                onClick={(e) => toggleWatch(e, row.symbol_id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") toggleWatch(e, row.symbol_id);
                }}
                className={`flex cursor-pointer justify-center ${
                  watchedRow ? "text-up" : "text-ink-4/70 hover:text-ink-3"
                }`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z" />
                </svg>
              </span>
              <div className="text-center text-ink-2">{i + 1}</div>
              <div className="flex min-w-0 items-center gap-3">
                {/* 좁은 화면에선 로고를 숨겨 종목명 자리를 확보 */}
                <div className="hidden shrink-0 sm:block">
                  <StockLogo market={row.market} code={row.code} name={row.name} size={28} />
                </div>
                <span className="truncate text-ink-1">{row.name}</span>
              </div>
              <div className="text-right text-ink-1">{fmtPriceCell(dispRow, showKrw, rate)}</div>
              <PctFlash
                key={`${market}-${sort}`}
                trigger={dispRow.price ?? null}
                changePct={lv ? lv.change_pct : row.change_pct}
                text={p.t}
                colorClass={p.c}
              />
              <div className="hidden text-right text-ink-2 sm:block">{fmtCompact(row.value)}</div>
              {!isUpbit && (
                <div className="hidden text-right text-ink-2 sm:block">{fmtCompact(row.market_cap)}</div>
              )}
              <div className="hidden lg:block">
                {typeof row.buy_ratio === "number" ? (
                  <div className="flex items-center gap-1.5 px-1">
                    <span className="w-5 text-right text-[11px] font-semibold text-up">
                      {Math.round(row.buy_ratio * 100)}
                    </span>
                    <div className="flex h-1 flex-1 overflow-hidden rounded-full">
                      <div className="h-full bg-up" style={{ width: `${row.buy_ratio * 100}%` }} />
                      <div className="h-full flex-1 bg-down" />
                    </div>
                    <span className="w-5 text-[11px] font-semibold text-down">
                      {100 - Math.round(row.buy_ratio * 100)}
                    </span>
                  </div>
                ) : (
                  <div className="text-center text-[11px] text-ink-4">-</div>
                )}
              </div>
              {!isUpbit && (
                <div className="hidden min-w-0 pl-2 xl:block">
                  {row.industry ? (
                    <span className="inline-block max-w-full truncate rounded-[6px] bg-bg-2 px-2 py-0.5 text-[12px] font-medium text-ink-3">
                      {row.industry}
                    </span>
                  ) : null}
                </div>
              )}
            </Link>
          );
        })}
      </div>

      <p className="mt-4 text-center text-[12px] text-ink-4">
        시세·랭킹·로고 제공: 토스증권 · 2초마다 자동 갱신
      </p>
    </section>
  );
}
