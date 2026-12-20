// API helpers. Next.js rewrites /api/* → backend.

/** HTTP 상태를 보존하는 에러 — 메시지(detail)만으론 401 여부를 알 수 없어서. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 비로그인(401) 에러인지. */
export function isUnauthorized(e: unknown): boolean {
  return (e as any)?.status === 401;
}

// 401을 받은 GET 경로. 비로그인 방문자가 모든 페이지에서 1~5초마다 로그인 필요 API를 계속
// 호출하던 문제 → 같은 경로는 다시 보내지 않고 바로 401로 처리한다.
// 로그인·로그아웃은 전체 페이지 이동(window.location)이라 이 기록도 그때 초기화된다.
const unauthorizedPaths = new Set<string>();

// 탭으로 돌아오면(다른 탭에서 로그인했을 수 있음) 기록을 지워 다시 확인하게 한다.
// capture 단계로 등록해 SWR의 포커스 재검증보다 먼저 지워지게 한다.
if (typeof window !== "undefined") {
  const reset = () => {
    if (document.visibilityState === "visible") unauthorizedPaths.clear();
  };
  window.addEventListener("focus", reset, { capture: true });
  document.addEventListener("visibilitychange", reset, { capture: true });
}

// 미리 받아 둔 GET 응답 (종목 링크에 마우스를 올리거나 손가락을 댔을 때 warmGet으로 시작).
// 시작한 지 WARM_MS 안에 같은 경로를 부르면 새로 요청하지 않고 그 응답을 한 번 쓴다.
const warm = new Map<string, { at: number; p: Promise<any> }>();
const WARM_MS = 5000;

/** 곧 부를 GET 경로를 미리 요청해 둔다 (실패해도 조용히 무시, 실제 호출 때 다시 시도). */
export function warmGet(path: string): void {
  const w = warm.get(path);
  if (w && Date.now() - w.at < WARM_MS) return;
  const p = api(path);
  // 실패한 미리 받기는 바로 버려서, 그 뒤 클릭은 새로 요청한다
  p.catch(() => {
    if (warm.get(path)?.p === p) warm.delete(path);
  });
  warm.set(path, { at: Date.now(), p });
}

export async function api<T = any>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const isGet = !init?.method || init.method.toUpperCase() === "GET";
  if (!init) {
    const w = warm.get(path);
    if (w) {
      warm.delete(path);
      // 받는 중에 실패하면 기다린 쪽에 오류를 넘기지 않고 실제 요청으로 다시 받는다
      if (Date.now() - w.at < WARM_MS) return w.p.catch(() => api<T>(path));
    }
  }
  if (isGet && unauthorizedPaths.has(path)) {
    throw new ApiError(401, "not authenticated");
  }
  const r = await fetch(`/api${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    ...init,
  });
  if (!r.ok) {
    let msg = `API ${r.status}`;
    try {
      const j = await r.json();
      // 검증 오류(422)는 detail이 [{msg, loc, …}] 배열이라 그대로 쓰면 "[object Object]"가 된다
      if (Array.isArray(j.detail)) {
        msg = j.detail.map((d: any) => d?.msg).filter(Boolean).join(", ") || "입력값을 확인해 주세요.";
      } else if (typeof j.detail === "string") {
        msg = j.detail;
      }
    } catch {}
    if (r.status === 401 && isGet) unauthorizedPaths.add(path);
    throw new ApiError(r.status, msg);
  }
  if (r.status === 204) return undefined as T;
  return r.json();
}

export function fmtKRW(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "-";
  const n = Number(v);
  if (!isFinite(n)) return "-";
  return Math.round(n).toLocaleString() + "원";
}

export function fmtUSD(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "-";
  const n = Number(v);
  if (!isFinite(n)) return "-";
  return "$" + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function fmtNum(v: string | number | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return "-";
  const n = Number(v);
  if (!isFinite(n)) return "-";
  return n.toLocaleString(undefined, { maximumFractionDigits: digits });
}

/** 코인용 가격대별 소수점 자동 조정 (BTC 100M원 ~ SHIB 0.04원 모두 자연스럽게). */
export function fmtSmart(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "-";
  const n = Number(v);
  if (!isFinite(n)) return "-";
  const abs = Math.abs(n);
  let digits: number;
  if (abs >= 1000) digits = 0;
  else if (abs >= 100) digits = 1;
  else if (abs >= 1) digits = 2;
  else if (abs >= 0.01) digits = 4;
  else if (abs >= 0.0001) digits = 6;
  else digits = 8;
  return n.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
}

/** 시장/통화에 맞춰 가격 + 단위 표기.
 *  - KRX (주식, KRW): 정수 + "원"
 *  - UPBIT (코인, KRW): 가격대별 소수점 + "원"
 *  - NASDAQ/NYSE (USD): "$" + 소수점 2자리
 */
export function fmtPrice(
  v: string | number | null | undefined,
  market?: string,
  currency?: string
): string {
  if (v === null || v === undefined) return "-";
  const n = Number(v);
  if (!isFinite(n)) return "-";
  const m = (market || "").toUpperCase();
  const cur = (currency || "").toUpperCase();
  if (cur === "USD" || m === "NASDAQ" || m === "NYSE" || m === "AMEX") {
    const sign = n < 0 ? "-" : "";
    return (
      sign + "$" + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  }
  if (m === "UPBIT") {
    return fmtSmart(n) + "원";
  }
  // KRX 등 KRW 주식 — 정수 원 (토스증권처럼 숫자에 "원"을 붙여 쓴다)
  return Math.round(n).toLocaleString() + "원";
}

/** 수량 표기 — 주식/ETF는 정수, 코인은 trailing 0 제거. */
export function fmtQty(qty: string | number | null | undefined, market?: string): string {
  if (qty === null || qty === undefined) return "-";
  const n = Number(qty);
  if (!isFinite(n)) return "-";
  if ((market || "").toUpperCase() === "UPBIT") {
    // 코인: 의미있는 소수점까지만
    const s = n.toFixed(8);
    return s.replace(/\.?0+$/, "") || "0";
  }
  // 주식은 정수. 예전 규칙으로 생긴 소수 보유분은 내림하지 않고 그대로 (0.5주가 "0주"로 보이던 문제)
  return n.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

export function pctClass(pct: string | number): string {
  const n = Number(pct);
  if (n > 0) return "text-up";
  if (n < 0) return "text-down";
  return "text-ink-2";
}
