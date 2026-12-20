"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { api, isUnauthorized } from "@/lib/api";
import { getRecent, onRecentChange, removeRecent, type RecentItem } from "@/lib/recent";
import { useFxRate } from "@/lib/useIndicators";
import { useUsdToKrw } from "@/lib/useUsdToKrw";
import { MyInvestmentPanel } from "@/components/MyInvestmentPanel";
import { SymbolRow } from "@/components/SymbolRow";
import { ThemeToggle } from "@/components/ThemeToggle";

const fetcher = (u: string) => api(u);

type Tab = "invest" | "watch" | "recent";

const TABS: { key: Tab; label: string; icon: React.ReactNode }[] = [
  {
    key: "invest",
    label: "내 투자",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
        <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5V8h-4.5a3.5 3.5 0 0 0 0 7H20v1.5a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5v-9Z" />
        <path d="M15.5 10H21v3h-5.5a1.5 1.5 0 0 1 0-3Z" />
      </svg>
    ),
  },
  {
    key: "watch",
    label: "관심",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z" />
      </svg>
    ),
  },
  {
    key: "recent",
    label: "최근 본",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm.9 4.5v4.1l3 2.2-1 1.4-3.7-2.7V7.5h1.7Z" />
      </svg>
    ),
  },
];

/** 해외 가격 원/달러 전환 ($ | 원) */
function CurrencySeg() {
  const [showKrw, setShowKrw] = useUsdToKrw();
  return (
    <div className="seg w-[68px] !p-[2px]">
      <button data-on={!showKrw} aria-pressed={!showKrw} onClick={() => setShowKrw(false)} className="!px-0 !py-0.5 !text-[12px]">
        $
      </button>
      <button data-on={showKrw} aria-pressed={showKrw} onClick={() => setShowKrw(true)} className="!px-0 !py-0.5 !text-[12px]">
        원
      </button>
    </div>
  );
}

function LoginCta({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
      <p className="text-[14px] text-ink-3">{text}</p>
      <Link
        href="/login"
        className="rounded-[8px] px-3 py-1.5 text-[13px] font-semibold text-ink-1"
        style={{ backgroundColor: "rgb(var(--chip) / 0.06)" }}
      >
        로그인하기
      </Link>
    </div>
  );
}

function WatchTab() {
  const [showKrw] = useUsdToKrw();
  const rate = useFxRate();
  const { data, error, mutate } = useSWR<any[]>("/watchlist", fetcher, {
    refreshInterval: 5000,
    shouldRetryOnError: false,
  });
  if (isUnauthorized(error)) return <LoginCta text="관심 종목을 보려면 로그인이 필요해요" />;
  if (!data) return <p className="px-4 py-10 text-center text-[13px] text-ink-3">불러오는 중…</p>;
  if (data.length === 0)
    return (
      <p className="px-4 py-16 text-center text-[14px] leading-relaxed text-ink-3">
        종목 화면이나 목록의 하트를 눌러
        <br />
        관심 종목을 담아보세요
      </p>
    );
  async function remove(e: React.MouseEvent, id: number) {
    e.preventDefault();
    e.stopPropagation();
    try {
      await api(`/watchlist/${id}`, { method: "DELETE" });
      mutate();
    } catch {}
  }
  return (
    <ul className="px-1">
      {data.map((w) => (
        <SymbolRow
          key={w.symbol_id}
          market={w.market}
          code={w.code}
          name={w.name}
          price={w.price != null ? Number(w.price) : null}
          prevClose={w.prev_close != null ? Number(w.prev_close) : null}
          showKrw={showKrw}
          rate={rate}
          action={
            <button
              aria-label="관심 종목에서 빼기"
              onClick={(e) => remove(e, w.symbol_id)}
              className="shrink-0 text-up/90 hover:text-up"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z" />
              </svg>
            </button>
          }
        />
      ))}
    </ul>
  );
}

function RecentRow({ item }: { item: RecentItem }) {
  const [showKrw] = useUsdToKrw();
  const rate = useFxRate();
  const { data: q } = useSWR<{ price: string; prev_close: string | null }>(
    `/market/quote/${item.market}/${encodeURIComponent(item.code)}`,
    fetcher,
    { refreshInterval: 10000, keepPreviousData: true }
  );
  return (
    <SymbolRow
      market={item.market}
      code={item.code}
      name={item.name}
      price={q?.price ? Number(q.price) : null}
      prevClose={q?.prev_close ? Number(q.prev_close) : null}
      showKrw={showKrw}
      rate={rate}
      action={
        <button
          aria-label="최근 본 종목에서 지우기"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            removeRecent(item.market, item.code);
          }}
          className="hidden shrink-0 text-ink-4 hover:text-ink-2 group-hover:block"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      }
    />
  );
}

function RecentTab() {
  const [items, setItems] = useState<RecentItem[]>([]);
  useEffect(() => {
    const load = () => setItems(getRecent().slice(0, 15));
    load();
    return onRecentChange(load);
  }, []);
  if (items.length === 0)
    return <p className="px-4 py-16 text-center text-[14px] text-ink-3">최근 본 종목이 없어요</p>;
  return (
    <ul className="px-1">
      {items.map((it) => (
        <RecentRow key={`${it.market}-${it.code}`} item={it} />
      ))}
    </ul>
  );
}

/** 토스증권식 오른쪽 사이드 패널(리모컨): 아이콘 레일 + 펼침 패널. lg 이상에서만 보인다. */
export function RemotePanel() {
  const [tab, setTab] = useState<Tab>("invest");
  const [open, setOpen] = useState(true);

  useEffect(() => {
    try {
      const t = localStorage.getItem("remote-tab") as Tab | null;
      if (t && TABS.some((x) => x.key === t)) setTab(t);
      if (localStorage.getItem("remote-open") === "0") setOpen(false);
    } catch {}
  }, []);

  function pick(t: Tab) {
    // 열린 상태에서 같은 탭을 다시 누르면 접는다
    const nextOpen = open && t === tab ? false : true;
    setTab(t);
    setOpen(nextOpen);
    try {
      localStorage.setItem("remote-tab", t);
      localStorage.setItem("remote-open", nextOpen ? "1" : "0");
    } catch {}
  }
  function toggleOpen() {
    setOpen((o) => {
      try {
        localStorage.setItem("remote-open", o ? "0" : "1");
      } catch {}
      return !o;
    });
  }

  const title = TABS.find((t) => t.key === tab)?.label;

  return (
    <aside className="sticky top-0 hidden h-screen shrink-0 border-l border-bg-3 bg-bg-1 lg:flex">
      {open && (
        <div className="flex w-[300px] flex-col border-r border-bg-3">
          <div className="flex h-[52px] shrink-0 items-center justify-between px-4">
            <h2 className="text-[15px] font-bold text-ink-1">{title}</h2>
            {tab !== "invest" && <CurrencySeg />}
          </div>
          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto pb-6">
            {tab === "invest" && <MyInvestmentPanel />}
            {tab === "watch" && <WatchTab />}
            {tab === "recent" && <RecentTab />}
          </div>
        </div>
      )}
      <nav className="flex w-[64px] flex-col items-center py-2">
        <button
          onClick={toggleOpen}
          aria-label={open ? "패널 접기" : "패널 펼치기"}
          className="mb-2 flex h-9 w-9 items-center justify-center rounded-[9px] text-ink-3 hover:bg-bg-2"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {open ? <path d="M6 6l6 6-6 6M12 6l6 6-6 6" /> : <path d="M18 6l-6 6 6 6M12 6l-6 6 6 6" />}
          </svg>
        </button>
        {TABS.map((t) => {
          const on = open && tab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => pick(t.key)}
              className={`mb-1 flex w-[56px] flex-col items-center gap-1 rounded-[10px] py-2 text-[11px] font-medium transition ${
                on ? "text-ink-1" : "text-ink-4 hover:text-ink-2"
              }`}
            >
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-[9px] ${on ? "bg-bg-2" : ""}`}
              >
                {t.icon}
              </span>
              {t.label}
            </button>
          );
        })}
        <div className="mt-auto">
          <ThemeToggle />
        </div>
      </nav>
    </aside>
  );
}
