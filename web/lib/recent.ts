// 최근 본 종목 (브라우저 localStorage). 종목 상세에 들어갈 때 기록한다.
export type RecentItem = { market: string; code: string; name: string };

const KEY = "recent-symbols";
const EVENT = "recent-symbols-change";
const MAX = 20;

export function getRecent(): RecentItem[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function addRecent(item: RecentItem) {
  try {
    const rest = getRecent().filter(
      (r) => !(r.market === item.market && r.code === item.code)
    );
    localStorage.setItem(KEY, JSON.stringify([item, ...rest].slice(0, MAX)));
    window.dispatchEvent(new Event(EVENT));
  } catch {}
}

export function removeRecent(market: string, code: string) {
  try {
    const rest = getRecent().filter((r) => !(r.market === market && r.code === code));
    localStorage.setItem(KEY, JSON.stringify(rest));
    window.dispatchEvent(new Event(EVENT));
  } catch {}
}

/** 변경 구독 (같은 탭 + 다른 탭). 해제 함수를 돌려준다. */
export function onRecentChange(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", fn);
  };
}
