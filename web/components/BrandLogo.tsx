// papertrade 자체 로고 (토스증권 로고와 다른 독자 디자인: 종이 + 상승 막대)
export function BrandLogo() {
  return (
    <span className="flex items-center gap-1.5">
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="6" fill="rgb(var(--brand))" />
        <rect x="6.5" y="13" width="2.6" height="5" rx="1.3" fill="#fff" opacity="0.7" />
        <rect x="10.7" y="10" width="2.6" height="8" rx="1.3" fill="#fff" opacity="0.85" />
        <rect x="14.9" y="6" width="2.6" height="12" rx="1.3" fill="#fff" />
      </svg>
      <span className="text-[17px] font-extrabold tracking-tight text-ink-1">
        papertrade
      </span>
    </span>
  );
}
