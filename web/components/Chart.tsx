"use client";

import { useEffect, useRef, useState } from "react";
import {
  createChart,
  ColorType,
  IChartApi,
  ISeriesApi,
} from "lightweight-charts";

type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

// 토스증권 차트 색 (globals.css의 --up/--down 값과 같게 유지)
function palette(dark: boolean) {
  return dark
    ? { bg: "#17171C", text: "#888D97", grid: "#222329", up: "#F5445A", down: "#4391FF" }
    : { bg: "#FFFFFF", text: "#6B7684", grid: "#F2F4F6", up: "#F04452", down: "#3182F6" };
}

type Props = {
  data: Candle[];
  /** 가격 배수 — USD 캔들을 KRW로 표시할 때 환율 등을 곱함. 기본 1 */
  priceScale?: number;
  /** 가격 단위 표기 ("원" / "달러" 등). 없으면 단위 없이 숫자만 표기 */
  unitLabel?: string;
  /** KRW 모드: 정수 + ","; USD 모드: 소수점 2자리. 기본 auto */
  integerOnly?: boolean;
  /** 실시간 현재가(원 통화 기준, priceScale 적용 전). 마지막 봉을 실시간 갱신. */
  livePrice?: number;
  /** 봉 간격(초). 분/5분/1시간봉이면 시간 넘어갈 때 새 봉 생성. 일봉 등은 미지정. */
  intervalSec?: number;
  /** 종목·봉 단위 식별자. 같으면 데이터 갱신 때 보던 확대/스크롤 위치를 유지, 바뀌면 전체 맞춤. */
  viewKey?: string;
  /** 최근 봉 몇 개(몇 초마다 새로 받음). 마지막 봉의 OHLC·거래량을 전체 재생성 없이 갱신. */
  tail?: Candle[];
  /** tail을 받는 차트인지 (응답 도착 여부와 무관). true면 새 봉은 현재가가 아니라 tail이 만든다. */
  tailEnabled?: boolean;
};

export function Chart({
  data,
  priceScale = 1,
  unitLabel,
  integerOnly,
  livePrice,
  intervalSec,
  viewKey,
  tail,
  tailEnabled = false,
}: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  // 가장 최근 실시간 현재가(priceScale 적용 후) — tail로 마지막 봉을 갱신할 때 종가로 씀
  const livePriceRef = useRef<number | null>(null);
  const lastCandleRef = useRef<{
    time: any;
    open: number;
    high: number;
    low: number;
    close: number;
  } | null>(null);
  const [isDark, setIsDark] = useState(false);
  // 차트를 다시 만들 때 복원할 보던 구간 (atEnd=최신 봉을 보고 있었는지)
  const viewRef = useRef<{ key?: string; range: any; atEnd: boolean } | null>(null);

  // 다크모드 감지 (<html>.dark 클래스) — 토글 시 차트 색도 갱신
  useEffect(() => {
    const el = document.documentElement;
    const update = () => setIsDark(el.classList.contains("dark"));
    update();
    const obs = new MutationObserver(update);
    obs.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!ref.current) return;
    const pal = palette(isDark);
    const bgColor = pal.bg;
    const textColor = pal.text;
    const gridColor = pal.grid;
    const chart = createChart(ref.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: bgColor },
        textColor: textColor,
        fontFamily: "'Pretendard Variable', Pretendard, -apple-system, sans-serif",
        fontSize: 11,
      },
      grid: {
        horzLines: { color: gridColor },
        vertLines: { color: gridColor },
      },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.05, bottom: 0.25 },
      },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        // 봉이 많아도(분봉 수천 개) fitContent가 전체 범위를 화면 폭에 압축해
        // 다 보여주도록 최소 간격을 크게 낮춘다. (기본 0.5px면 최근 일부만 보이고
        // 나머지가 스크롤 밖으로 밀려 "당일치만 나온다"처럼 보였음)
        minBarSpacing: 0.02,
        rightOffset: 3,
      },
      localization: {
        // 십자선 시간 라벨을 한국식 "2026.11.27 14:25"로 (기본은 "27 11월 '26 14:25:00").
        // 시간은 아래에서 "가짜 UTC = 로컬시간"으로 넣으므로 UTC 게터로 읽는다.
        timeFormatter: (t: number) => {
          const d = new Date(t * 1000);
          const p2 = (n: number) => String(n).padStart(2, "0");
          const date = `${d.getUTCFullYear()}.${p2(d.getUTCMonth() + 1)}.${p2(d.getUTCDate())}`;
          return intervalSec ? `${date} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}` : date;
        },
        priceFormatter: (p: number) => {
          if (!isFinite(p)) return "-";
          // 거래량 영역 확보용 아래 여백 때문에 축에 음수 가격 눈금이 생기는 것을 숨김
          if (p < 0) return "";
          let s: string;
          if (integerOnly) {
            s = Math.round(p).toLocaleString();
          } else {
            const abs = Math.abs(p);
            const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : smallDigits(abs);
            s = p.toLocaleString(undefined, {
              minimumFractionDigits: 0,
              maximumFractionDigits: digits,
            });
          }
          return unitLabel ? `${s} ${unitLabel}` : s;
        },
      },
    });
    chartRef.current = chart;

    // 유효한 캔들만 (null/NaN/timestamp 누락 방어 + 시간 오름차순 + 중복 제거)
    const isNum = (v: any) => typeof v === "number" && isFinite(v);
    const clean = data
      .filter(
        (d) =>
          isNum(d?.time) &&
          isNum(d?.open) &&
          isNum(d?.high) &&
          isNum(d?.low) &&
          isNum(d?.close)
      )
      .sort((a, b) => a.time - b.time)
      .filter((d, i, arr) => i === 0 || d.time !== arr[i - 1].time);

    // 1 미만 가격(예: 0.0005원 코인)은 기본 단위(0.01)로는 축 눈금이 하나도 안 생겨 단위를 낮춘다
    const maxClose = clean.reduce((m, d) => Math.max(m, Math.abs(d.close * priceScale)), 0);
    const small = maxClose > 0 && maxClose < 1 ? smallDigits(maxClose) : null;

    // 메인 캔들 (한국식 상승=빨강, 하락=파랑)
    const candle = chart.addCandlestickSeries({
      upColor: pal.up,
      downColor: pal.down,
      wickUpColor: pal.up,
      wickDownColor: pal.down,
      borderVisible: false,
      ...(small != null
        ? { priceFormat: { type: "price" as const, precision: small, minMove: 10 ** -small } }
        : {}),
    });
    // lightweight-charts는 시간축을 UTC로 렌더 → 로컬(KST 등) 표시를 위해
    // 각 시간에 로컬 오프셋(초)을 더해 "가짜 UTC = 로컬시간"으로 만든다.
    const tz = -new Date().getTimezoneOffset() * 60;
    const scaled = clean.map((d) => ({
      time: (d.time + tz) as any,
      open: d.open * priceScale,
      high: d.high * priceScale,
      low: d.low * priceScale,
      close: d.close * priceScale,
    }));
    candle.setData(scaled as any);
    candleRef.current = candle;
    volumeRef.current = null;
    lastCandleRef.current = scaled.length ? scaled[scaled.length - 1] : null;

    // 거래량 막대 (오버레이 — 화면 하단 25% 차지)
    const hasVolume = clean.some((d) => isNum(d.volume) && (d.volume as number) > 0);
    if (hasVolume) {
      const volume = chart.addHistogramSeries({
        priceFormat: { type: "volume" },
        priceScaleId: "", // 오버레이
        color: pal.down,
        // 오른쪽 축의 마지막 값 라벨은 가격 포맷("원")으로 찍혀 헷갈리므로 숨김
        lastValueVisible: false,
        priceLineVisible: false,
      });
      volume.priceScale().applyOptions({
        scaleMargins: { top: 0.78, bottom: 0 },
      });
      volume.setData(
        clean.map((d) => ({
          time: (d.time + tz) as any,
          value: isNum(d.volume) ? (d.volume as number) : 0,
          // 양봉=빨강, 음봉=파랑 (반투명)
          color: (d.close >= d.open ? pal.up : pal.down) + "66",
        })) as any
      );
      volumeRef.current = volume;
    }

    const saved = viewRef.current;
    if (saved && saved.key === viewKey && saved.range) {
      // 같은 종목·봉의 주기 갱신: 보던 구간 유지, 최신 봉을 보고 있었으면 계속 최신으로
      chart.timeScale().setVisibleRange(saved.range);
      if (saved.atEnd) chart.timeScale().scrollToRealTime();
    } else {
      chart.timeScale().fitContent();
    }
    const lastTime = scaled.length ? Number(scaled[scaled.length - 1].time) : 0;
    return () => {
      const range = chart.timeScale().getVisibleRange();
      viewRef.current = { key: viewKey, range, atEnd: !!range && Number(range.to) >= lastTime };
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
    };
  }, [data, priceScale, unitLabel, integerOnly, isDark, viewKey, intervalSec]);

  // 실시간 현재가로 봉 갱신 (전체 재생성 없이 update만).
  // 분/5분/1시간봉이면 시간이 다음 봉으로 넘어갈 때 새 봉을 append.
  useEffect(() => {
    if (livePrice == null || !isFinite(livePrice)) return;
    const c = candleRef.current;
    const last = lastCandleRef.current;
    if (!c || !last) return;
    const p = livePrice * priceScale;
    livePriceRef.current = p;
    let bucket: number | null = null;
    if (intervalSec && intervalSec < 86400) {
      // 캔들 시간이 로컬 오프셋만큼 shift돼 있으므로 버킷도 동일하게 맞춘다.
      const tz = -new Date().getTimezoneOffset() * 60;
      const nowShifted = Math.floor(Date.now() / 1000) + tz;
      // 봉 경계는 데이터의 마지막 봉 시각을 기준으로 잡는다 — 미국 1시간봉은 hh:30에 시작해서
      // 정시로 자르면 매시 00~30분에 시가=종가인 가짜 봉이 생겼다.
      const lt = Number(last.time);
      bucket = lt + Math.max(0, Math.floor((nowShifted - lt) / intervalSec)) * intervalSec;
    }
    // 마지막 봉과 너무 벌어지면(장 마감 등) 새 봉을 만들지 않는다 —
    // 현재시각에 유령 봉이 찍혀 차트가 어색해지는 것 방지. 다음 봉으로 넘어간
    // 직후(활성 거래 중, 몇 개 간격 이내)만 새 봉을 append.
    const nearby =
      bucket != null && bucket - Number(last.time) <= (intervalSec || 60) * 3;
    if (bucket != null && bucket > Number(last.time) && tailEnabled) {
      // 다음 봉으로 넘어감 — tail을 받는 차트면 직전 봉을 현재가로 건드리지 않고 tail을 기다린다.
      // (현재가로 먼저 새 봉을 만들면 그보다 오래된 직전 봉은 update할 수 없어
      //  tail이 주는 직전 봉 확정값(OHLC·거래량)이 반영되지 않음)
      return;
    }
    if (bucket != null && bucket > Number(last.time) && nearby) {
      const nc = { time: bucket, open: p, high: p, low: p, close: p } as any;
      try {
        c.update(nc);
        lastCandleRef.current = nc;
      } catch {}
    } else {
      const updated = {
        time: last.time,
        open: last.open,
        high: Math.max(last.high, p),
        low: Math.min(last.low, p),
        close: p,
      };
      try {
        c.update(updated as any);
        lastCandleRef.current = updated;
      } catch {}
    }
  }, [livePrice, priceScale, intervalSec, tailEnabled]);

  // 최근 봉(tail)으로 마지막 봉과 거래량 갱신 — 현재가만으로는 거래량을 알 수 없어서.
  // 마지막 봉보다 오래된 봉은 update할 수 없으므로 건너뛰고, 다음 전체 갱신 때 맞춰진다.
  useEffect(() => {
    const c = candleRef.current;
    if (!c || !tail?.length) return;
    const tz = -new Date().getTimezoneOffset() * 60;
    const rows = [...tail].sort((a, b) => a.time - b.time);
    for (let i = 0; i < rows.length; i++) {
      const d = rows[i];
      const last = lastCandleRef.current;
      const t = d.time + tz;
      if (!last || t < Number(last.time)) continue;
      const bar = {
        time: t as any,
        open: d.open * priceScale,
        high: d.high * priceScale,
        low: d.low * priceScale,
        close: d.close * priceScale,
      };
      // 진행 중인 봉은 실시간 현재가가 더 최신이므로 종가·고가·저가에 반영.
      // 이미 끝난 봉(장 마감 뒤 마지막 봉 등)은 덮지 않는다 — tail이 준 확정값이 맞는 값이다.
      const lp = livePriceRef.current;
      const nowShifted = Math.floor(Date.now() / 1000) + tz;
      const inProgress = !intervalSec || t + intervalSec > nowShifted;
      if (i === rows.length - 1 && lp != null && inProgress) {
        bar.close = lp;
        bar.high = Math.max(bar.high, lp);
        bar.low = Math.min(bar.low, lp);
      }
      try {
        c.update(bar);
        lastCandleRef.current = bar;
        if (volumeRef.current && typeof d.volume === "number" && isFinite(d.volume)) {
          volumeRef.current.update({
            time: t as any,
            value: d.volume,
            color: (bar.close >= bar.open ? palette(isDark).up : palette(isDark).down) + "66",
          });
        }
      } catch {}
    }
  }, [tail, priceScale, intervalSec, isDark]);

  return <div ref={ref} className="h-[420px] w-full" />;
}

/** 1 미만 가격의 소수 자릿수 (0.0123 → 4, 0.000513 → 6). */
function smallDigits(abs: number): number {
  return abs >= 0.01 ? 4 : abs >= 0.0001 ? 6 : 8;
}
