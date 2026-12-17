/**
 * POST /api/holdings-extras — 포트폴리오 표의 보조 정보(시트 접근 없음)
 * Body: { tickers: string[] }   (최대 200개)
 * Returns: { success, items: { [ticker]: { price, ytdBase, high52, low52, exDiv: { date, businessDays, intervalDays } | null } } }
 *   ytdBase : 전년 마지막 종가(연초 대비 수익률 기준)
 *   exDiv   : 지난 배당락 간격으로 추정한 다음 배당락일(예상)
 */
import { NextRequest, NextResponse } from 'next/server';
import { mapLimit } from '@/lib/performance';
import { fetchDivDates, fetchYtdQuote, kstToday } from '@/lib/quotes';
import { businessDaysBetween, estimateNextExDiv } from '@/lib/exDividend';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  const list: string[] = Array.isArray(body.tickers) ? body.tickers : [];
  const tickers = Array.from(new Set(list.map(t => String(t || '').trim().toUpperCase().replace(/\.(KS|KQ)$/, '')).filter(Boolean))).slice(0, 200);
  const today = kstToday();
  const items: Record<string, any> = {};
  await mapLimit(tickers, 8, async t => {
    const q = await fetchYtdQuote(t);
    if (!q) return;
    const est = estimateNextExDiv(await fetchDivDates(q.symbol), today);
    items[t] = {
      price: q.price, ytdBase: q.ytdBase, high52: q.high52, low52: q.low52,
      exDiv: est ? { date: est.date, intervalDays: est.intervalDays, businessDays: businessDaysBetween(today, est.date) } : null,
    };
  });
  return NextResponse.json({ success: true, items });
}
