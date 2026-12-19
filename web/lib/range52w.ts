// 52주 범위 계산 (일봉 기준).
export type Bar = { time: number; high: number; low: number };

const DAY = 86400;
const WINDOW_DAYS = 364; // 52주

/**
 * 최신 일봉 시각을 기준으로 최근 52주(364일) 안의 일봉만으로 최저·최고를 구한다.
 * 기준일 포함 364일 = 일봉 시각이 (기준 − 364일)보다 뒤인 봉. 그 이전 봉은 넣지 않는다.
 * 데이터가 52주 시작까지 닿지 않으면(1년치가 없으면) null — 틀린 범위 대신 숨긴다.
 * extra: 현재가처럼 일봉에 아직 반영 안 된 값(오늘 범위)을 함께 넣을 때.
 */
export function range52w(
  daily: Bar[],
  extra: number[] = []
): { low: number; high: number } | null {
  if (!daily.length) return null;
  const rows = [...daily].sort((a, b) => a.time - b.time);
  const base = rows[rows.length - 1].time;
  const start = base - WINDOW_DAYS * DAY; // 이 시각의 봉은 기간 밖
  if (rows[0].time > start) return null; // 1년치가 없음
  const inWin = rows.filter((r) => r.time > start);
  const lows = inWin.map((r) => r.low).concat(extra);
  const highs = inWin.map((r) => r.high).concat(extra);
  return { low: Math.min(...lows), high: Math.max(...highs) };
}
