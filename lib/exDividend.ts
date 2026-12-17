/**
 * ============================================================
 * exDividend.ts — 다음 배당락일 추정
 * ============================================================
 *
 * Yahoo는 앞으로의 배당락일을 로그인 없이 주지 않는다. 그래서 지난 배당락일 간격의
 * 중앙값으로 다음 날짜를 추정한다(화면·텔레그램에 '예상'으로 표시).
 *   - 간격이 25~200일(월·분기·반기 배당)일 때만 추정한다. 주배당은 늘 임박이라 제외.
 *   - 최근 3번 이상 기록이 있어야 한다.
 *   - 추정일이 이미 지났으면(새 배당이 아직 기록 전) 추정하지 않는다.
 * ============================================================
 */

const DAY = 86400000;
const toUTC = (d: string) => Date.parse(d + 'T00:00:00Z');
const toKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** 주말을 건너뛴 영업일 수: from 다음 날부터 to까지 (to ≤ from이면 0) */
export function businessDaysBetween(from: string, to: string): number {
  let n = 0;
  for (let t = toUTC(from) + DAY; t <= toUTC(to); t += DAY) {
    const w = new Date(t).getUTCDay();
    if (w !== 0 && w !== 6) n++;
  }
  return n;
}

export function estimateNextExDiv(pastDates: string[], today: string): { date: string; intervalDays: number } | null {
  const ds = Array.from(new Set(pastDates)).sort().slice(-7);
  if (ds.length < 3) return null;
  const gaps: number[] = [];
  for (let i = 1; i < ds.length; i++) gaps.push(Math.round((toUTC(ds[i]) - toUTC(ds[i - 1])) / DAY));
  const sorted = [...gaps].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  if (med < 25 || med > 200) return null;
  let next = toUTC(ds[ds.length - 1]) + med * DAY;
  // 주말이면 직전 금요일로(배당락은 영업일)
  while ([0, 6].includes(new Date(next).getUTCDay())) next -= DAY;
  const date = toKey(next);
  if (date <= today) return null;
  return { date, intervalDays: med };
}
