import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  // 동적 className 또는 JIT가 놓치는 색상 보장
  safelist: [
    "bg-green-100", "text-green-700",
    "bg-red-100", "text-red-700",
    "bg-yellow-50", "text-yellow-700",
    "bg-green-50", "text-green-700",
  ],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // 토스증권 팔레트 (globals.css의 CSS 변수 참조)
        brand: {
          DEFAULT: "rgb(var(--brand) / <alpha-value>)",
          fg: "#FFFFFF",
        },
        up: "rgb(var(--up) / <alpha-value>)", // 한국식: 상승 빨강
        down: "rgb(var(--down) / <alpha-value>)", // 한국식: 하락 파랑
        ink: {
          1: "rgb(var(--ink-1) / <alpha-value>)",
          2: "rgb(var(--ink-2) / <alpha-value>)",
          3: "rgb(var(--ink-3) / <alpha-value>)",
          4: "rgb(var(--ink-4) / <alpha-value>)",
        },
        bg: {
          1: "rgb(var(--bg-1) / <alpha-value>)",
          2: "rgb(var(--bg-2) / <alpha-value>)",
          3: "rgb(var(--bg-3) / <alpha-value>)",
        },
      },
      fontFamily: {
        sans: [
          "Pretendard Variable",
          "Pretendard",
          "-apple-system",
          "BlinkMacSystemFont",
          "Apple SD Gothic Neo",
          "Noto Sans KR",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};

export default config;
