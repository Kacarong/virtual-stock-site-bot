"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Chart } from "@/components/Chart";
import { OrderBook } from "@/components/OrderBook";
import { RecentTrades } from "@/components/RecentTrades";
import { FxModal } from "@/components/FxModal";
import { api, fmtPrice, fmtQty, pctClass, fmtKRW, fmtSmart, fmtNum, isUnauthorized } from "@/lib/api";
import { LoginRequired } from "@/components/LoginRequired";
import { useUsdToKrw } from "@/lib/useUsdToKrw";
import { useFxRate } from "@/lib/useIndicators";
import { addRecent } from "@/lib/recent";
import { range52w } from "@/lib/range52w";
import { StockLogo } from "@/components/StockLogo";

type Quote = {
  market: string;
  code: string;
  name: string;
  symbol_id: number | null;
  currency: string;
  price: string;
  prev_close: string | null;
};

type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

type MarketStatus = {
  [m: string]: {
    open: boolean;
    next_open: string | null;
    session?: string | null;
  };
};

const fetcher = (u: string) => api(u);

type TF = "1m" | "5m" | "1h" | "1d" | "1w" | "1mo" | "all";
const TFS: { key: TF; label: string }[] = [
  { key: "1m", label: "1분" },
  { key: "5m", label: "5분" },
  { key: "1h", label: "1시간" },
  { key: "1d", label: "일" },
  { key: "1w", label: "주" },
  { key: "1mo", label: "월" },
  { key: "all", label: "전체" },
];

export default function SymbolPage({
  params,
}: {
  params: { market: string; code: string };
}) {
  const { market, code: rawCode } = params;
  const code = decodeURIComponent(rawCode);

  const [tf, setTf] = useState<TF>("1d");

  const { data: q } = useSWR<Quote>(`/market/quote/${market}/${code}`, fetcher, {
    refreshInterval: 3000,
    keepPreviousData: true,
  });
  // keepPreviousData를 쓰지 않음 → 종목/봉(market+code+interval) 변경 시 이전 차트가
  // 남지 않고 즉시 로딩 상태로 바뀐다(다른 종목 차트가 새 종목에 잔상으로 남는 문제 방지).
  // 같은 키 자동 갱신 시엔 데이터가 유지되므로 깜빡이지 않는다.
  const { data: candles, isLoading: candlesLoading } = useSWR<Candle[]>(
    `/market/history/${market}/${code}?interval=${tf}`,
    fetcher,
    // 국내 분봉은 종목을 처음 열면 30일치를 받기 전 임시 차트가 오므로 10초마다 다시 받아 곧 바꾼다
    {
      refreshInterval:
        tf === "1m" || (market === "KRX" && (tf === "5m" || tf === "1h")) ? 10000 : 60000,
    }
  );
  // 마지막 봉(거래량 포함)은 3초마다 따로 받아 갱신 — 실시간 분봉을 싸게 받을 수 있는
  // 국내 분봉·코인만 (그 외 시장/봉은 위 전체 갱신 주기로만 바뀜)
  const tailOk =
    (market === "KRX" && (tf === "1m" || tf === "5m" || tf === "1h")) ||
    (market === "UPBIT" && (tf === "1m" || tf === "5m" || tf === "1h" || tf === "1d"));
  const { data: tail } = useSWR<Candle[]>(
    tailOk ? `/market/history/${market}/${code}/tail?interval=${tf}` : null,
    fetcher,
    { refreshInterval: 3000 }
  );
  const { data: hits } = useSWR<any[]>(
    `/market/search?q=${encodeURIComponent(code)}`,
    fetcher
  );
  const { data: mstatus } = useSWR<MarketStatus>("/market/status", fetcher, {
    refreshInterval: 15000,
    keepPreviousData: true,
  });
  const { data: watchlist, mutate: mutateWatch } = useSWR<any[]>(
    "/watchlist",
    fetcher,
    { refreshInterval: 30000 }
  );
  const sym = hits?.find((h: any) => h.market === market && h.code === code);
  // 장 상태를 받기 전에는 '마감'으로 단정하지 않는다 (장중 새로고침 시 예약주문으로 고정되던 문제)
  const statusKnown = market === "UPBIT" || !!mstatus?.[market];
  const isOpen = mstatus?.[market]?.open ?? (market === "UPBIT");
  const nextOpen = mstatus?.[market]?.next_open;
  const session = mstatus?.[market]?.session;

  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [orderType, setOrderType] = useState<"MARKET" | "LIMIT" | "SCHEDULED">(
    "MARKET"
  );
  const [qty, setQty] = useState("1");
  const [limitPrice, setLimitPrice] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [needLogin, setNeedLogin] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false); // 같은 렌더 안의 연속 클릭도 막도록 ref로 즉시 잠금

  // 미국주식 원화 보기 토글 (대시보드와 공유)
  const isUS = market === "NASDAQ" || market === "NYSE" || market === "AMEX";
  const [showKrw, setShowKrw] = useUsdToKrw();
  const [fxOpen, setFxOpen] = useState(false);
  // 포트폴리오 — 환율 + 현재 종목 보유 수량(전량매도용) + 현금 잔액
  const { data: pf, error: pfError, mutate: mutatePf } = useSWR<{
    usdkrw: string;
    cash_krw: string;
    cash_usd: string;
    holdings: { symbol_id: number; code: string; market: string; qty: string }[];
  }>("/portfolio", fetcher, { refreshInterval: 10000 });
  // 비로그인이면 포트폴리오 환율이 없으니 공개 지표 환율로 원화 환산을 보여 준다.
  const fxRate = useFxRate();
  const rate = pf?.usdkrw ? Number(pf.usdkrw) : fxRate;
  const myHolding = pf?.holdings?.find(
    (h) => h.market === market && h.code === code
  );
  const holdingQty = myHolding ? Number(myHolding.qty) : 0;
  // 판매 가능 수량 = 보유 − 이 종목 매도 대기 (서버 매도 검증과 같은 기준). 대기 주문을 못 받으면 null → 서버 검증에 맡긴다.
  const { data: pendingOrders, mutate: mutatePending } = useSWR<{ side: string; market: string; code: string; qty: string }[]>(
    pf ? "/orders?status=PENDING" : null,
    fetcher,
    { refreshInterval: 10000 }
  );
  const pendingSell = pendingOrders
    ? pendingOrders
        .filter((o) => o.side === "SELL" && o.market === market && o.code === code)
        .reduce((sum, o) => sum + Number(o.qty), 0)
    : null;
  const sellableQty =
    pendingSell == null ? null : Math.max(0, Number((holdingQty - pendingSell).toFixed(8)));
  const sellBase = sellableQty ?? holdingQty;

  useEffect(() => {
    if (q?.price && !limitPrice) {
      const n = Number(q.price);
      setLimitPrice(isFinite(n) ? String(n) : q.price);
    }
  }, [q?.price]);

  // 장 상태에 맞춰 시장가 ↔ 예약주문 전환 (마감 중엔 시장가 대신 예약, 개장하면 다시 시장가)
  useEffect(() => {
    if (!statusKnown) return;
    if (!isOpen && orderType === "MARKET") setOrderType("SCHEDULED");
    if (isOpen && orderType === "SCHEDULED") setOrderType("MARKET");
  }, [isOpen, statusKnown]);

  async function submit() {
    if (submittingRef.current || !statusKnown) return; // 연타·장 상태 확인 전 주문 방지
    setMsg(null);
    setErr(null);
    setNeedLogin(null);
    if (isUnauthorized(pfError)) {
      setNeedLogin("주문하려면 로그인이 필요합니다.");
      return;
    }
    // symbol_id 우선순위: quote 응답 → search 결과
    const symbolId = q?.symbol_id ?? sym?.id;
    if (!symbolId) {
      setErr("종목 정보를 찾는 중입니다. 잠시 후 다시 시도하세요.");
      return;
    }
    if (orderType === "SCHEDULED" && !nextOpen) {
      setErr("다음 개장 시각을 확인하는 중입니다. 잠시 후 다시 시도하세요.");
      return;
    }
    const qn = Number(qty);
    // 주식 소수 수량은 받지 않는다 (예외: 예전에 생긴 소수 보유분을 남김없이 전부 파는 경우)
    const leftoverSell = side === "SELL" && (sellableQty == null || qn === sellableQty);
    if (!(qn > 0) || (!isUpbit && !Number.isInteger(qn) && !leftoverSell)) {
      setErr(isUpbit ? "수량을 입력해 주세요." : "수량을 1주 이상 정수로 입력해 주세요.");
      return;
    }
    if (orderType === "LIMIT" && !(Number(limitPrice) > 0)) {
      setErr("가격을 입력해 주세요.");
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const body: any = {
        symbol_id: symbolId,
        side,
        order_type: orderType,
        qty,
      };
      if (orderType === "LIMIT") body.limit_price = limitPrice;
      if (orderType === "SCHEDULED") body.scheduled_at = nextOpen; // 개장 시 시장가 체결 — 가격은 보내지 않음
      const r = await api<any>("/orders", {
        method: "POST",
        body: JSON.stringify(body),
      });
      const sideKo = side === "BUY" ? "구매" : "판매";
      const stateKo =
        r.status === "FILLED"
          ? "체결됨"
          : r.status === "PENDING" && orderType === "SCHEDULED"
          ? "예약 완료"
          : "접수됨";
      const qStr = fmtQty(r.qty, market);
      setMsg(`${r.name || code} ${sideKo} ${qStr}${isUpbit ? "개" : "주"} — ${stateKo}`);
      mutatePending(); // 판매 가능 수량(보유 − 매도 대기)을 바로 갱신
    } catch (e: any) {
      if (isUnauthorized(e)) setNeedLogin("주문하려면 로그인이 필요합니다.");
      else setErr(e.message);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const symbolIdAny = q?.symbol_id ?? sym?.id;
  const isWatched = !!(
    symbolIdAny && watchlist?.find((w: any) => w.symbol_id === symbolIdAny)
  );

  async function toggleWatch() {
    if (!symbolIdAny) return;
    setMsg(null);
    setErr(null);
    setNeedLogin(null);
    try {
      if (isWatched) {
        await api(`/watchlist/${symbolIdAny}`, { method: "DELETE" });
        setMsg("관심종목에서 제거됨");
      } else {
        await api(`/watchlist/${symbolIdAny}`, { method: "POST" });
        setMsg("관심종목에 추가됨 ⭐");
      }
      mutateWatch();
    } catch (e: any) {
      if (isUnauthorized(e)) setNeedLogin("관심종목을 쓰려면 로그인이 필요합니다.");
      else setErr(e.message);
    }
  }

  // 코인은 실시간 스트림(SSE)으로 현재가 갱신 → 헤더/차트/주문 모두 실시간
  const [coinLive, setCoinLive] = useState<number | null>(null);
  useEffect(() => {
    setCoinLive(null);
    if (market !== "UPBIT") return;
    const es = new EventSource("/api/market/stream/coin");
    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        const entry = d[code];
        if (entry && typeof entry.price === "number") setCoinLive(entry.price);
      } catch {}
    };
    return () => es.close();
  }, [market, code]);

  const rawPrice = q?.price ? Number(q.price) : null;
  const price =
    market === "UPBIT" && coinLive !== null ? coinLive : rawPrice;
  const prev = q?.prev_close ? Number(q.prev_close) : null;
  const change = price !== null && prev !== null ? price - prev : null;
  const changePct = change !== null && prev ? (change / prev) * 100 : null;

  // 종목명: 한글 우선 — quote/hit 중 영문/code가 아닌 것 선택
  function pickName(n: string | undefined | null): boolean {
    if (!n) return false;
    if (n === code) return false;
    return true;
  }
  // 한글 포함 여부
  const hasHangul = (s: string) => /[\u3131-\uD79D]/.test(s);
  const candidates = [q?.name, sym?.name].filter(pickName) as string[];
  const hangul = candidates.find(hasHangul);
  const displayName = hangul || candidates[0] || code;

  // 최근 본 종목 기록 (사이드 패널 · 검색 창에서 사용)
  useEffect(() => {
    if (displayName && displayName !== code) addRecent({ market, code, name: displayName });
  }, [market, code, displayName]);

  // 시세 요약 — 1일 범위·거래량은 일봉 마지막 봉, 52주 범위는 최근 52주 일봉으로 계산한다.
  // (코인 일봉은 서버가 두 번 받아 1년 이상 준다. 1년치가 없으면 52주 범위를 숨긴다.)
  const { data: daily } = useSWR<Candle[]>(
    `/market/history/${market}/${code}?interval=1d`,
    fetcher,
    { refreshInterval: 60000 }
  );
  const stats = (() => {
    if (!daily || daily.length === 0) return null;
    const rows = [...daily].sort((x, y) => x.time - y.time);
    const last = rows[rows.length - 1];
    const dayLow = price != null ? Math.min(last.low, price) : last.low;
    const dayHigh = price != null ? Math.max(last.high, price) : last.high;
    const y = range52w(rows, [dayLow, dayHigh]);
    return { dayLow, dayHigh, yLow: y?.low ?? null, yHigh: y?.high ?? null, volume: last.volume ?? null };
  })();

  // 화면 표시 통화 (해외 주식을 원화로 볼 때 환율 적용)
  const krwView = isUS && showKrw && !!rate;
  const dispMarket = krwView ? "KRX" : market;
  const dispCur = krwView ? "KRW" : sym?.currency || q?.currency;
  const showP = (v: number) =>
    fmtPrice(krwView ? v * (rate as number) : v, dispMarket, dispCur);

  // 주문: 참고 가격 · 수수료 · 주문 가능 금액
  const isUpbit = market === "UPBIT";
  const refPrice = (() => {
    if (orderType === "LIMIT" && limitPrice) {
      const lp = Number(limitPrice);
      if (isFinite(lp) && lp > 0) return lp;
    }
    return price ?? (q?.price ? Number(q.price) : 0);
  })();
  const cashKrw = pf?.cash_krw ? Number(pf.cash_krw) : 0;
  const cashUsd = pf?.cash_usd ? Number(pf.cash_usd) : 0;
  // 미국주식은 USD 현금 + (원화를 환전한 여력)까지 매수여력에 포함 → 원화만 있어도 비율매수 가능
  const buyCash = isUS ? cashUsd + (rate ? cashKrw / (rate * 1.01) : 0) : cashKrw;
  // 수수료율(체결 시 gross+fee가 잔액을 넘지 않도록 여유 반영)
  const feeRate = market === "KRX" ? 0.00015 : isUS ? 0.0025 : isUpbit ? 0.0005 : 0;
  const loggedOut = isUnauthorized(pfError);

  function applyPct(pct: number) {
    let raw: number;
    if (side === "BUY") {
      if (!(refPrice > 0) || buyCash <= 0) return;
      // 시장가·예약은 누른 뒤 체결 전까지 가격이 오를 수 있어 0.5% 여유를 둔다 (잔액 부족 거절 방지)
      const slip = orderType === "LIMIT" ? 1 : 1.005;
      raw = (buyCash * pct) / 100 / (refPrice * (1 + feeRate) * slip);
    } else {
      if (sellBase <= 0) return;
      raw = (sellBase * pct) / 100;
    }
    if (!isFinite(raw) || raw <= 0) return;
    if (isUpbit) {
      setQty(raw.toFixed(8).replace(/\.?0+$/, ""));
      return;
    }
    // 주식은 1주 단위. 판매는 비율이 1주 미만이어도 1주로 (5주의 10% → 0주가 되던 문제),
    // 판매 최대는 소수 보유분까지 전부.
    if (side === "SELL" && pct === 100) {
      setQty(String(sellBase));
      return;
    }
    const n = Math.floor(raw);
    if (n >= 1) setQty(String(n));
    else if (side === "SELL") setQty(String(Math.min(1, sellBase)));
    else setErr("주문 가능 금액으로는 1주를 살 수 없어요.");
  }

  function stepPrice(dir: 1 | -1) {
    const cur = Number(limitPrice) || refPrice;
    if (!(cur > 0)) return;
    let next: number;
    if (dir > 0) {
      // 올릴 때: 현재 가격대의 호가 단위 (199,900 → 200,000, 200,000 → 200,500)
      const t = tickSize(market, cur);
      next = Math.floor(cur / t + 1e-9) * t + t;
    } else {
      // 내릴 때: 바로 아래 가격대의 호가 단위 (200,000 → 199,900)
      const t = tickSize(market, cur * (1 - 1e-9));
      next = Math.max(t, Math.ceil(cur / t - 1e-9) * t - t);
    }
    setLimitPrice(String(Number(next.toFixed(8))));
  }

  function stepQty(dir: 1 | -1) {
    const cur = Math.floor(Number(qty) || 0);
    setQty(String(Math.max(1, cur + dir)));
  }

  const qtyNum = Number(qty);
  const orderTotal =
    isFinite(qtyNum) && qtyNum > 0 && refPrice > 0
      ? (isUS && rate ? refPrice * rate : refPrice) * qtyNum
      : null;
  const krwCell = (v: number) => (isUpbit ? fmtSmart(v) + "원" : Math.round(v).toLocaleString() + "원");
  const sideKo = side === "BUY" ? "구매" : "판매";

  return (
    <div className="space-y-3 pb-2">
      {/* 종목 헤더 (토스증권식: 로고·이름·코드 / 현재가·전일 대비 / 시세 요약) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-1 pt-2 md:gap-x-8">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <StockLogo market={market} code={code} name={displayName} size={24} />
            <h1 className="truncate text-[15px] font-bold text-ink-1">{displayName}</h1>
            <span className="text-[13px] font-semibold text-ink-3">{code}</span>
            <span
              className={`rounded-[5px] px-1.5 py-0.5 text-[11px] font-semibold ${
                isOpen ? "bg-[#03b26c]/10 text-[#03b26c]" : "bg-bg-3/70 text-ink-3"
              }`}
              title={!isOpen && nextOpen ? "다음 개장: " + new Date(nextOpen).toLocaleString("ko-KR") : ""}
            >
              {session || (isOpen ? "거래 가능" : "장 닫힘")}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-[24px] font-bold text-ink-1">
              {price !== null ? showP(price) : "-"}
            </span>
            {change !== null && changePct !== null && (
              <span className={`text-[14px] font-medium ${pctClass(changePct.toString())}`}>
                <span className="text-ink-3">{isUpbit ? "전일(오전 9시 기준)보다" : "전일보다"} </span>
                {change > 0 ? "+" : change < 0 ? "-" : ""}
                {showP(Math.abs(change))} ({Math.abs(changePct).toFixed(2)}%)
              </span>
            )}
          </div>
        </div>

        {stats && (
          <dl className="order-last flex w-full min-w-0 flex-wrap gap-x-6 gap-y-2 text-[12px] md:order-none md:w-auto md:flex-1">
            <div className="shrink-0">
              <dt className="text-ink-3">1일 범위</dt>
              <dd className="mt-0.5 font-semibold text-ink-1">
                {showP(stats.dayLow)} ~ {showP(stats.dayHigh)}
              </dd>
            </div>
            {stats.yLow != null && stats.yHigh != null && (
              <div className="shrink-0">
                <dt className="text-ink-3">52주 범위</dt>
                <dd className="mt-0.5 font-semibold text-ink-1">
                  {showP(stats.yLow)} ~ {showP(stats.yHigh)}
                </dd>
              </div>
            )}
            {stats.volume != null && stats.volume > 0 && (
              <div className="shrink-0">
                <dt className="text-ink-3">거래량</dt>
                <dd className="mt-0.5 font-semibold text-ink-1">
                  {isUpbit ? fmtSmart(stats.volume) : Math.round(stats.volume).toLocaleString()}
                  {isUpbit ? "" : "주"}
                </dd>
              </div>
            )}
          </dl>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {isUS && rate && (
            <>
              <div className="seg w-[76px]">
                <button data-on={!showKrw} aria-pressed={!showKrw} onClick={() => setShowKrw(false)} className="!px-0">
                  $
                </button>
                <button data-on={showKrw} aria-pressed={showKrw} onClick={() => setShowKrw(true)} className="!px-0">
                  원
                </button>
              </div>
              {pf && (
                <button onClick={() => setFxOpen(true)} className="chip chip-on !px-3 !py-1.5">
                  환전
                </button>
              )}
            </>
          )}
          <button
            onClick={toggleWatch}
            aria-label={isWatched ? "관심 종목에서 빼기" : "관심 종목에 담기"}
            title={isWatched ? "관심 종목에서 빼기" : "관심 종목에 담기"}
            className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
              isWatched ? "text-up" : "text-ink-4 hover:text-ink-3"
            }`}
            style={{ backgroundColor: "rgb(var(--chip) / 0.05)" }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z" />
            </svg>
          </button>
        </div>
      </div>

      {/* 차트 · 호가 · 주문 (토스증권식 패널) */}
      <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-[minmax(0,1fr)_280px_340px]">
        {/* 차트 */}
        <section className="panel min-w-0 overflow-hidden lg:col-span-2 2xl:col-span-1">
          <PanelHead title="차트" />
          <div className="flex flex-wrap items-center gap-0.5 px-3 pt-2">
            {TFS.map((iv, i) => (
              <span key={iv.key} className="flex items-center">
                {i === 3 && <span className="mx-1.5 h-3 w-px bg-bg-3" />}
                <button
                  onClick={() => setTf(iv.key)}
                  className={`chip ${tf === iv.key ? "chip-on" : "!text-ink-3"}`}
                >
                  {iv.label}
                </button>
              </span>
            ))}
          </div>
          <div className="px-2 pb-2 pt-1">
            {candles && candles.length > 0 ? (
              <Chart
                data={candles}
                viewKey={`${market}/${code}/${tf}`}
                priceScale={isUS && showKrw && rate ? rate : 1}
                unitLabel={
                  isUS
                    ? showKrw && rate
                      ? "원"
                      : "달러"
                    : market === "UPBIT" || market === "KRX"
                    ? "원"
                    : undefined
                }
                integerOnly={market === "KRX" || (isUS && showKrw && !!rate)}
                livePrice={price ?? undefined}
                tail={tail}
                tailEnabled={tailOk}
                intervalSec={tf === "1m" ? 60 : tf === "5m" ? 300 : tf === "1h" ? 3600 : undefined}
              />
            ) : (
              <div className="flex h-[420px] flex-col items-center justify-center gap-3 text-sm text-ink-3">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-bg-3 border-t-brand" />
                <span>{candlesLoading ? "차트 불러오는 중…" : "차트 데이터가 없습니다"}</span>
              </div>
            )}
          </div>
        </section>

        {/* 호가 */}
        <OrderBook
          market={market}
          code={code}
          price={price}
          prevClose={prev}
          onPick={(p) => {
            setOrderType("LIMIT");
            setLimitPrice(String(p));
          }}
        />

        {/* 주문 */}
        <section className="panel min-w-0">
          <PanelHead title="주문하기" />
          <div className="space-y-3 p-4">
            <div className="grid grid-cols-2 gap-1 rounded-[10px] p-[3px]" style={{ backgroundColor: "rgb(var(--chip) / 0.05)" }}>
              {(["BUY", "SELL"] as const).map((sd) => (
                <button
                  key={sd}
                  aria-pressed={side === sd}
                  onClick={() => setSide(sd)}
                  className={`rounded-[8px] py-2 text-[14px] font-semibold transition ${
                    side === sd
                      ? sd === "BUY"
                        ? "bg-up text-white"
                        : "bg-down text-white"
                      : "text-ink-3 hover:text-ink-2"
                  }`}
                >
                  {sd === "BUY" ? "구매" : "판매"}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-[72px_1fr] items-center gap-x-2 gap-y-2.5 text-[13px]">
              <span className="font-medium text-ink-2">주문 유형</span>
              <div className="seg">
                {(isOpen ? (["LIMIT", "MARKET"] as const) : (["LIMIT", "SCHEDULED"] as const)).map((t) => (
                  <button key={t} data-on={orderType === t} aria-pressed={orderType === t} onClick={() => setOrderType(t)}>
                    {t === "MARKET" ? "시장가" : t === "LIMIT" ? "지정가" : "예약"}
                  </button>
                ))}
              </div>

              <span className="font-medium text-ink-2">{sideKo} 가격</span>
              {orderType === "LIMIT" ? (
                <div className="flex items-center gap-1">
                  <div className="relative min-w-0 flex-1">
                    <input
                      value={withCommas(limitPrice)}
                      onChange={(e) => setLimitPrice(e.target.value.replace(/[^\d.]/g, ""))}
                      inputMode="decimal"
                      aria-label="가격"
                      className="field pr-9 text-right font-semibold"
                    />
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-3">
                      {isUS ? "$" : "원"}
                    </span>
                  </div>
                  <Stepper onMinus={() => stepPrice(-1)} onPlus={() => stepPrice(1)} label="가격" />
                </div>
              ) : (
                <div className="field cursor-default !bg-bg-2 text-ink-3">
                  {orderType === "MARKET" ? "시장가로 바로 체결돼요" : "개장하면 시장가로 체결돼요"}
                </div>
              )}

              <span className="font-medium text-ink-2">수량</span>
              <div className="flex items-center gap-1">
                <div className="relative min-w-0 flex-1">
                  <input
                    value={withCommas(qty)}
                    onChange={(e) =>
                      setQty(e.target.value.replace(/[^\d.]/g, ""))
                    }
                    inputMode={isUpbit ? "decimal" : "numeric"}
                    aria-label="수량"
                    placeholder="수량 입력"
                    className="field pr-9 text-right font-semibold"
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-3">
                    {isUpbit ? "개" : "주"}
                  </span>
                </div>
                {!isUpbit && <Stepper onMinus={() => stepQty(-1)} onPlus={() => stepQty(1)} label="수량" />}
              </div>

              <span />
              <div className="grid grid-cols-4 gap-1">
                {[10, 25, 50, 100].map((p) => (
                  <button
                    key={p}
                    onClick={() => applyPct(p)}
                    className="chip chip-on !py-1.5 disabled:opacity-40"
                    disabled={side === "BUY" ? !(refPrice > 0 && buyCash > 0) : sellBase <= 0}
                  >
                    {p === 100 ? "최대" : `${p}%`}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-bg-3 pt-3 text-[13px]">
              <div className="flex justify-between">
                <span className="text-ink-3">{side === "BUY" ? "주문 가능 금액" : "판매 가능 수량"}</span>
                <span className="font-semibold text-ink-1">
                  {loggedOut
                    ? "-"
                    : side === "BUY"
                    ? isUS
                      ? `$${fmtNum(cashUsd)} · ${fmtKRW(cashKrw)}`
                      : krwCell(cashKrw)
                    : `${fmtQty(sellBase, market)}${isUpbit ? "개" : "주"}`}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-3">
                  {orderType === "LIMIT" ? "총 주문 금액" : "예상 주문 금액"}
                </span>
                <span className="text-[15px] font-bold text-ink-1">
                  {orderTotal == null ? "0원" : isUS && !rate ? fmtPrice(orderTotal, market) : krwCell(orderTotal)}
                </span>
              </div>
              {isUS && rate && orderTotal != null && (
                <p className="text-right text-[11px] text-ink-4">
                  ${fmtNum(refPrice)} × {fmtQty(qtyNum, market)}주 · 환율 {fmtKRW(rate)}
                </p>
              )}
            </div>

            <button
              onClick={submit}
              disabled={submitting || !statusKnown}
              className={`h-11 w-full rounded-[10px] text-[15px] font-semibold text-white transition hover:brightness-95 disabled:opacity-60 ${
                side === "BUY" ? "bg-up" : "bg-down"
              }`}
            >
              {!statusKnown
                ? "장 상태 확인 중…"
                : submitting
                ? "주문 중…"
                : loggedOut
                ? `로그인하고 ${sideKo}하기`
                : orderType === "SCHEDULED"
                ? `예약 ${sideKo}하기`
                : `${sideKo}하기`}
            </button>
            {orderType === "SCHEDULED" && nextOpen && (
              <p className="text-center text-[12px] text-ink-3">
                다음 개장({new Date(nextOpen).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}) 직후 자동으로 체결돼요
              </p>
            )}

            {msg && (
              <p className="rounded-[10px] bg-[#03b26c]/10 p-3 text-[13px] font-medium text-[#03b26c]">{msg}</p>
            )}
            {err && <p className="rounded-[10px] bg-up/10 p-3 text-[13px] font-medium text-up">{err}</p>}
            {needLogin && <LoginRequired compact message={needLogin} />}
          </div>
        </section>
      </div>

      {/* 시세 (실시간 체결) */}
      <RecentTrades market={market} code={code} prevClose={prev} />

      {fxOpen && pf && rate && (
        <FxModal
          cashKrw={pf.cash_krw}
          cashUsd={pf.cash_usd}
          rate={rate}
          onClose={() => setFxOpen(false)}
          onDone={() => mutatePf()}
        />
      )}
    </div>
  );
}

/** 패널 머리 (토스증권식 회색 칩 제목) */
function PanelHead({ title, right }: { title: string; right?: React.ReactNode }) {
  return (
    <div className="flex h-11 items-center justify-between border-b border-bg-3 px-3">
      <span className="chip chip-on">{title}</span>
      {right}
    </div>
  );
}

/** − / + 버튼 묶음 */
function Stepper({ onMinus, onPlus, label }: { onMinus: () => void; onPlus: () => void; label: string }) {
  const cls =
    "flex h-[38px] w-8 items-center justify-center rounded-[8px] text-ink-2 transition hover:text-ink-1";
  const bg = { backgroundColor: "rgb(var(--chip) / 0.05)" };
  return (
    <div className="flex shrink-0 gap-1">
      <button aria-label={`${label} 내리기`} onClick={onMinus} className={cls} style={bg}>
        <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 6h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
      <button aria-label={`${label} 올리기`} onClick={onPlus} className={cls} style={bg}>
        <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 6h8M6 2v8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

/** 입력칸 표시용 천 단위 쉼표 (상태값은 쉼표 없는 숫자 문자열) */
function withCommas(v: string): string {
  if (!v) return v;
  const [i, d] = v.split(".");
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return d !== undefined ? `${int}.${d}` : int;
}

/** 호가 단위 (KRX 2023 개편 기준 · 미국 0.01달러 · 코인은 가격대별 근사) */
function tickSize(market: string, p: number): number {
  if (market === "KRX") {
    if (p < 2000) return 1;
    if (p < 5000) return 5;
    if (p < 20000) return 10;
    if (p < 50000) return 50;
    if (p < 200000) return 100;
    if (p < 500000) return 500;
    return 1000;
  }
  if (market === "UPBIT") {
    if (p >= 1e6) return 1000;
    if (p >= 1e5) return 100;
    if (p >= 1e4) return 10;
    if (p >= 1e3) return 1;
    if (p >= 100) return 0.1;
    if (p >= 10) return 0.01;
    if (p >= 1) return 0.001;
    return 0.0001;
  }
  return 0.01;
}
