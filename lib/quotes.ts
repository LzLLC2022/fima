/**
 * ============================================================
 * quotes.ts — Yahoo 시세 메타·배당 이력·연초 기준가 (알림·포트폴리오 공용)
 * ============================================================
 */
import type { Quote } from '@/lib/alerts';
import { yahooBarDate } from '@/lib/yahooDate';

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'application/json' };

export const isBondISIN = (t: string) => /^KR[A-Z0-9]{10}$/.test(t);
export const isKoreanCode = (t: string) => /^[0-9][0-9A-Z]{5}$/.test(t);

/** Yahoo 차트 메타 한 번으로 현재가·전일종가·52주 고저 */
export async function fetchQuote(symbol: string): Promise<Quote | null> {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const m = (await res.json())?.chart?.result?.[0]?.meta;
    if (!m || !(m.regularMarketPrice > 0)) return null;
    return {
      price: Number(m.regularMarketPrice),
      prev: Number(m.chartPreviousClose || m.previousClose || 0),
      high52: Number(m.fiftyTwoWeekHigh || 0),
      low52: Number(m.fiftyTwoWeekLow || 0),
      name: String(m.shortName || m.longName || ''),
    };
  } catch { return null; }
}

/** 시세와 함께, 시세가 나온 Yahoo 심볼(.KS/.KQ)을 돌려준다 */
export async function quoteForTicker(t: string): Promise<{ q: Quote; symbol: string } | null> {
  if (isBondISIN(t)) return null;
  const cands = isKoreanCode(t) ? [`${t}.KS`, `${t}.KQ`] : [t];
  for (const s of cands) { const q = await fetchQuote(s); if (q) return { q, symbol: s }; }
  return null;
}

/** 최근 2년 배당락일(거래소 현지 날짜) */
export async function fetchDivDates(symbol: string): Promise<string[]> {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1mo&range=2y&events=div`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) return [];
    const r = (await res.json())?.chart?.result?.[0];
    const off = Number(r?.meta?.gmtoffset) || 0;
    return Object.values((r?.events?.dividends || {}) as Record<string, { date: number }>).map(d => yahooBarDate(d.date, off));
  } catch { return []; }
}

export const kstToday = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

/**
 * 연초 기준가(전년 마지막 종가)·현재가·52주 고저. range=ytd의 chartPreviousClose가 전년 마지막 종가다.
 * 한국 코드는 .KS → .KQ 순서.
 */
export async function fetchYtdQuote(ticker: string): Promise<{ symbol: string; price: number; ytdBase: number; high52: number; low52: number } | null> {
  if (isBondISIN(ticker)) return null;
  const cands = isKoreanCode(ticker) ? [`${ticker}.KS`, `${ticker}.KQ`] : [ticker];
  for (const s of cands) {
    try {
      const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?interval=1d&range=ytd`, { headers: UA, cache: 'no-store' });
      if (!res.ok) continue;
      const r = (await res.json())?.chart?.result?.[0];
      const m = r?.meta;
      if (!m || !(m.regularMarketPrice > 0)) continue;
      // 야후에 올해 초부터의 기록이 없으면(첫 봉이 1월 15일 뒤) chartPreviousClose가 전년 종가가 아니므로 버린다.
      const firstTs = Number(r?.timestamp?.[0] || 0) * 1000;
      const jan15 = Date.UTC(new Date().getUTCFullYear(), 0, 15);
      const full = firstTs > 0 && firstTs <= jan15;
      return { symbol: s, price: Number(m.regularMarketPrice), ytdBase: full ? Number(m.chartPreviousClose || 0) : 0,
        high52: full ? Number(m.fiftyTwoWeekHigh || 0) : 0, low52: full ? Number(m.fiftyTwoWeekLow || 0) : 0 };
    } catch { /* 다음 후보 */ }
  }
  return null;
}

/** 배당 이벤트(배당락일·주당 금액, 최근 2년). 한국 코드는 .KS → .KQ 순서로 찾는다. */
export async function fetchDivEvents(ticker: string): Promise<{ symbol: string; events: { date: string; amount: number }[] } | null> {
  if (isBondISIN(ticker)) return null;
  const cands = isKoreanCode(ticker) ? [`${ticker}.KS`, `${ticker}.KQ`] : [ticker];
  for (const s of cands) {
    try {
      const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?interval=1mo&range=2y&events=div`, { headers: UA, cache: 'no-store' });
      if (!res.ok) continue;
      const r = (await res.json())?.chart?.result?.[0];
      if (!r) continue;
      const off = Number(r?.meta?.gmtoffset) || 0;
      const events = Object.values((r?.events?.dividends || {}) as Record<string, { date: number; amount: number }>)
        .map(d => ({ date: yahooBarDate(d.date, off), amount: Number(d.amount) || 0 }))
        .filter(e => e.amount > 0)
        .sort((a, b) => (a.date < b.date ? -1 : 1));
      return { symbol: s, events };
    } catch { /* 다음 후보 */ }
  }
  return null;
}
