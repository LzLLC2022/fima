/**
 * ============================================================
 * dividendCalendar.ts — 배당 이력으로 다음 배당락일·지급일 추정 (순수 함수)
 * ============================================================
 * - 배당락 간격: 최근 기록(최대 8개) 간격의 중앙값. 기록 2개 이상, 간격 5~400일.
 * - 마지막 배당락이 '간격 × 2 + 30일'보다 오래됐으면 배당을 멈춘 것으로 보고 제외.
 * - 다음 배당락: 마지막 배당락 + 간격을 반복(주말이면 직전 금요일).
 * - 예상 지급일(경험칙, 모두 '예상'):
 *     한국 · 월배당(간격 ≤ 40일)   → 배당락 + 3영업일 (다음 달 초 지급)
 *     한국 · 분기·반기·연         → 배당락 + 50일 (기존 '지급월 +2개월' 보정과 같은 취지)
 *     해외 · 주배당(간격 ≤ 10일)   → 배당락 + 1영업일
 *     해외 · 그 외                 → 배당락 + 5영업일
 * - 예상 금액: 최근 4번 주당 배당의 중앙값 × 보유 수량(세전). 특별배당 한 번에 끌려가지 않게 중앙값을 쓴다.
 */
const DAY = 86400000;
const toUTC = (k: string) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
const toKey = (t: number) => new Date(t).toISOString().slice(0, 10);

function prevWeekday(t: number): number { while ([0, 6].includes(new Date(t).getUTCDay())) t -= DAY; return t; }
function addBusinessDays(t: number, n: number): number {
  let x = t, k = 0;
  while (k < n) { x += DAY; if (![0, 6].includes(new Date(x).getUTCDay())) k++; }
  return x;
}
function nextWeekday(t: number): number { while ([0, 6].includes(new Date(t).getUTCDay())) t += DAY; return t; }

export type DivProjection = { exDate: string; payDate: string; perShare: number; intervalDays: number; past: boolean };

export function projectDividends(
  events: { date: string; amount: number }[], today: string,
  opts: { korean: boolean; etf?: boolean; horizonDays?: number; lookbackDays?: number; payUntil?: string },   // payUntil: 이 날짜(포함)까지 지급되는 것만
): DivProjection[] {
  const horizon = opts.horizonDays ?? 90, lookback = opts.lookbackDays ?? 60;
  const payEnd = opts.payUntil ? toUTC(opts.payUntil) : Infinity;
  const ev = Array.from(new Map(events.filter(e => e.amount > 0).map(e => [e.date, e])).values())
    .sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-8);
  if (ev.length < 2) return [];
  const gaps: number[] = [];
  for (let i = 1; i < ev.length; i++) gaps.push(Math.round((toUTC(ev[i].date) - toUTC(ev[i - 1].date)) / DAY));
  const med = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  if (med < 5 || med > 400) return [];
  const t0 = toUTC(today), last = ev[ev.length - 1];
  if (t0 - toUTC(last.date) > (med * 2 + 30) * DAY) return [];
  const recent = ev.slice(-4).map(e => e.amount).sort((a, b) => a - b);
  const perShare = recent.length % 2 ? recent[(recent.length - 1) / 2] : (recent[recent.length / 2 - 1] + recent[recent.length / 2]) / 2;

  const payOf = (ex: number): number => {
    // 한국 ETF 분배금은 주기와 상관없이 기준일 뒤 며칠 안에 지급, 한국 주식 분기·반기 배당은 약 50일 뒤
    if (opts.korean) return med <= 40 || opts.etf ? addBusinessDays(ex, 3) : nextWeekday(ex + 50 * DAY);
    return med <= 10 ? addBusinessDays(ex, 1) : addBusinessDays(ex, 5);
  };

  const out: DivProjection[] = [];
  // 이미 배당락이 지났지만 아직 지급 전인 최근 기록
  for (const e of ev) {
    const ex = toUTC(e.date);
    if (ex < t0 - lookback * DAY || ex > t0) continue;
    const pay = payOf(ex);
    if (pay >= t0 && pay <= payEnd) out.push({ exDate: e.date, payDate: toKey(pay), perShare: e.amount, intervalDays: med, past: true });
  }
  // 앞으로의 배당락
  let ex = toUTC(last.date);
  for (let i = 0; i < 200; i++) {
    ex = prevWeekday(toUTC(last.date) + med * DAY * (i + 1));
    if (ex <= t0) continue;
    if (opts.payUntil ? ex > payEnd : ex > t0 + horizon * DAY) break;
    const pay = payOf(ex);
    if (pay > payEnd) continue;
    out.push({ exDate: toKey(ex), payDate: toKey(pay), perShare, intervalDays: med, past: false });
  }
  return out;
}
