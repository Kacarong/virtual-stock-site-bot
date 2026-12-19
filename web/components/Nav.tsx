"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "@/lib/api";
import { BrandLogo } from "@/components/BrandLogo";
import { SearchDialog } from "@/components/SearchDialog";
import { ThemeToggle } from "@/components/ThemeToggle";

type Me = {
  id: number;
  username: string;
  is_admin: boolean;
};

const TABS = [
  { href: "/", label: "홈" },
  { href: "/categories", label: "종류별 종목" },
  { href: "/account", label: "내 계좌" },
  { href: "/ranking", label: "자산 랭킹" },
  { href: "/watchlist", label: "관심" },
];

export function Nav() {
  const path = usePathname();
  const [me, setMe] = useState<Me | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    const load = () =>
      api<Me>("/auth/me")
        .then(setMe)
        .catch(() => setMe(null));
    load();
    // 다른 탭에서 로그인·로그아웃했을 수 있으니 탭으로 돌아오면 다시 확인
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [path]);

  // "/" 키로 검색 열기 (입력칸에 타이핑 중일 때는 제외)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      setSearchOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const tabs = me?.is_admin ? [...TABS, { href: "/admin", label: "관리자" }] : TABS;
  const isActive = (href: string) =>
    href === "/" ? path === "/" : path === href || path.startsWith(href + "/");

  return (
    <>
      <nav className="sticky top-0 z-30 bg-bg-2/90 backdrop-blur">
        <div className="flex h-[52px] items-center gap-2 px-4">
          <Link href="/" className="mr-3 shrink-0" aria-label="papertrade 홈">
            <BrandLogo />
          </Link>
          <ul className="no-scrollbar hidden min-w-0 items-center overflow-x-auto md:flex">
            {tabs.map((t) => (
              <li key={t.href} className="shrink-0">
                <Link
                  href={t.href}
                  className={`block rounded-[9px] px-3 py-2 text-[14px] font-semibold transition hover:bg-bg-3/60 ${
                    isActive(t.href) ? "text-ink-1" : "text-ink-3"
                  }`}
                >
                  {t.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <div className="lg:hidden">
              <ThemeToggle />
            </div>
            <button
              onClick={() => setSearchOpen(true)}
              aria-label="검색"
              className="flex h-9 items-center gap-2 rounded-[9px] px-3 text-[14px] text-ink-3 transition hover:text-ink-2 sm:w-[200px]"
              style={{ backgroundColor: "rgb(var(--chip) / 0.05)" }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="shrink-0">
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
              </svg>
              <span className="hidden items-center gap-1 sm:flex">
                <kbd className="rounded-[5px] bg-bg-3/80 px-1.5 text-[12px] font-semibold text-ink-3">/</kbd>
                를 눌러 검색하세요
              </span>
            </button>
            {me ? (
              <button
                onClick={logout}
                className="h-8 rounded-[8px] px-3 text-[14px] font-semibold text-ink-2 transition hover:bg-bg-3/60"
              >
                로그아웃
              </button>
            ) : (
              <Link
                href="/login"
                className="flex h-8 items-center rounded-[8px] bg-brand px-3 text-[14px] font-semibold text-white transition hover:brightness-95"
              >
                로그인
              </Link>
            )}
          </div>
        </div>
        {/* 좁은 화면: 메뉴를 둘째 줄 가로 스크롤로 */}
        <ul className="no-scrollbar flex items-center gap-1 overflow-x-auto px-3 pb-2 md:hidden">
          {tabs.map((t) => (
            <li key={t.href} className="shrink-0">
              <Link
                href={t.href}
                className={`block rounded-[9px] px-3 py-1.5 text-[14px] font-semibold ${
                  isActive(t.href) ? "bg-bg-1 text-ink-1 shadow-sm" : "text-ink-3"
                }`}
              >
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {/* nav의 backdrop-blur가 fixed 자식의 기준이 되므로 body로 포털 */}
      {searchOpen && createPortal(<SearchDialog onClose={() => setSearchOpen(false)} />, document.body)}
    </>
  );
}
