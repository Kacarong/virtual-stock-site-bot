import "./globals.css";
import type { Metadata } from "next";
import { BottomBar } from "@/components/BottomBar";
import { Nav } from "@/components/Nav";
import { RemotePanel } from "@/components/RemotePanel";
import { SupportNotifications } from "@/components/SupportNotifications";
import { SwrProvider } from "@/components/SwrProvider";
import { SymbolPrefetch } from "@/components/SymbolPrefetch";
import { TradeAnnouncer } from "@/components/TradeAnnouncer";

export const metadata: Metadata = {
  title: "papertrade",
  description: "개인용 가상 주식·코인 모의투자",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko" suppressHydrationWarning>
      <head>
        {/* 초기 테마 적용 (하이드레이션 전 깜빡임 방지) */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem('theme');if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark')}}catch(e){}`,
          }}
        />
        {/* 본문 글꼴: Pretendard (토스 전용 글꼴 대신 쓰는 공개 글꼴) */}
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
      </head>
      <body className="min-h-screen bg-bg-2 font-sans text-ink-1">
        <SwrProvider>
          <SymbolPrefetch />
          <TradeAnnouncer />
          <SupportNotifications />
          <div className="flex w-full">
            <div className="flex min-h-screen min-w-0 flex-1 flex-col">
              <Nav />
              <main className="min-w-0 flex-1 px-3 pt-2 sm:px-4">{children}</main>
              <BottomBar />
            </div>
            {/* 오른쪽 사이드 패널 (내 투자 · 관심 · 최근 본) — lg 이상 */}
            <RemotePanel />
          </div>
        </SwrProvider>
      </body>
    </html>
  );
}
