"use client";

import useSWR from "swr";
import { api } from "@/lib/api";

export type Indicator = {
  key: string;
  label: string;
  price: number;
  change_pct: number;
  spark: number[];
  currency: string;
};

/** 시장 지표 (코스피·코스닥·나스닥·S&P 500·달러 환율). 여러 화면이 같은 키로 공유한다. */
export function useIndicators() {
  return useSWR<Indicator[]>("/market/indicators", (u: string) => api(u), {
    refreshInterval: 15000,
    keepPreviousData: true,
  });
}

/** 공개 원/달러 환율 (로그인 없이도 쓰는 표시용). 못 받으면 null. */
export function useFxRate(): number | null {
  const { data } = useIndicators();
  const r = data?.find((i) => i.key === "USDKRW")?.price;
  return r && isFinite(r) ? r : null;
}
