/**
 * POST /api/alerts — 홈 '점검 필요'와 요약 숫자
 * Body: { owner, accountOwner? }
 * Returns: {
 *   success, checkedAt,
 *   alerts: AlertItem[]                       (심각도 순, 전체)
 *   summary: { totalKRW, totalCashKRW, totalReturnKRW, totalPurchaseKRW,
 *              dayChangeKRW, dayChangePct, allocation: [{ assetClass, valueKRW, pct, defaultCount }] }
 *   settings
 * }
 * 텔레그램 일일 리포트도 같은 규칙(evaluateAlerts)을 쓴다.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSheetId } from '@/lib/config';
import { getSheetValues } from '@/lib/sheets';
import { readAlertSettings } from '@/lib/alertSettings';
import { ASSET_CLASSES } from '@/lib/assetClass';
import { AlertItem, ExDivInfo, FavQuote, PfItem, Quote, RebalTarget, dayChange, evaluateAlerts } from '@/lib/alerts';
import { buyPriceByTicker, readFavorites } from '@/lib/watchlist';
import { businessDaysBetween, estimateNextExDiv } from '@/lib/exDividend';
import { yahooBarDate } from '@/lib/yahooDate';
import { FX_TICKERS, mapLimit } from '@/lib/performance';
import { POST as portfolioPOST } from '@/app/api/portfolio/route';

export const maxDuration = 60;

const isBondISIN = (t: string) => /^KR[A-Z0-9]{10}$/.test(t);
const isKoreanCode = (t: string) => /^[0-9][0-9A-Z]{5}$/.test(t);

/** Yahoo 차트 메타 한 번으로 현재가·전일종가·52주 고저 */
async function fetchQuote(symbol: string): Promise<Quote | null> {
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
async function quoteForTicker(t: string): Promise<{ q: Quote; symbol: string } | null> {
  if (isBondISIN(t)) return null;
  const cands = isKoreanCode(t) ? [`${t}.KS`, `${t}.KQ`] : [t];
  for (const s of cands) { const q = await fetchQuote(s); if (q) return { q, symbol: s }; }
  return null;
}

/** 최근 2년 배당락일(거래소 현지 날짜) */
async function fetchDivDates(symbol: string): Promise<string[]> {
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

const kstToday = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

async function readRebalTargets(spreadsheetId: string): Promise<RebalTarget[]> {
  let data: any[][] = [];
  try { data = await getSheetValues(spreadsheetId, 'Rebalancing'); } catch { return []; }
  if (data.length < 2) return [];
  const h = data[0].map((x: any) => String(x ?? '').trim());
  const ci = (n: string) => h.indexOf(n);
  const iR = ci('Region'), iT = ci('Ticker'), iN = ci('Name'), iW = ci('구성비중(%)');
  if (iT < 0 || iW < 0) return [];
  const list = data.slice(1).map(r => {
    const raw = r[iW];
    // 리밸런싱 화면과 같은 해석(1 이하 숫자는 비율로 봄)
    const n = typeof raw === 'number' ? (raw <= 1 ? raw * 100 : raw)
      : (() => { const p = parseFloat(String(raw ?? '').replace('%', '').trim()) || 0; return p > 0 && p <= 1 ? p * 100 : p; })();
    return { region: iR >= 0 ? String(r[iR] ?? '').trim() : '', ticker: String(r[iT] ?? '').trim(), name: iN >= 0 ? String(r[iN] ?? '').trim() : '', targetPct: Math.round(n * 100) / 100 };
  }).filter(x => x.ticker);
  // 목표를 하나도 안 정한 지역은 이탈 판단에서 뺀다
  const sumBy: Record<string, number> = {};
  list.forEach(x => { sumBy[x.region] = (sumBy[x.region] || 0) + x.targetPct; });
  return list.filter(x => sumBy[x.region] > 0);
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  try {
    const spreadsheetId = getOwnerSheetId(body.owner);
    const pfReq = new NextRequest(new URL('/api/portfolio', req.nextUrl.origin), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner: body.owner, accountOwner: body.accountOwner || undefined }),
    });
    const [pfRes, settings, rebal, favs] = await Promise.all([
      portfolioPOST(pfReq).then(r => r.json()),
      readAlertSettings(spreadsheetId),
      readRebalTargets(spreadsheetId),
      readFavorites(spreadsheetId),
    ]);
    if (!pfRes?.success) return NextResponse.json({ success: false, error: pfRes?.error || '현황 조회 실패' }, { status: 500 });

    const items: (PfItem & { assetClass?: string; assetClassDefault?: boolean })[] = [...(pfRes.stocks || []), ...(pfRes.funds || [])];
    const cash: { currency: string; amountKRW: number }[] = pfRes.cash || [];

    // 시세(전일종가·52주) — 티커·통화별 1회
    const tickers = Array.from(new Set(items.map(i => String(i.ticker).toUpperCase().replace(/\.(KS|KQ)$/, ''))));
    const quotes: Record<string, Quote> = {};
    const symbols: Record<string, string> = {};
    await mapLimit(tickers, 8, async t => { const r = await quoteForTicker(t); if (r) { quotes[t] = r.q; symbols[t] = r.symbol; } });

    // 배당락 예상(보유 종목) · 관심종목 매수 희망가
    const today = kstToday();
    const exDivs: Record<string, ExDivInfo> = {};
    await mapLimit(Object.keys(symbols), 8, async t => {
      const est = estimateNextExDiv(await fetchDivDates(symbols[t]), today);
      if (est) exDivs[t] = { date: est.date, intervalDays: est.intervalDays, businessDays: businessDaysBetween(today, est.date) };
    });
    const favQuotes: FavQuote[] = [];
    await mapLimit(Array.from(buyPriceByTicker(favs).entries()), 8, async ([t, f]) => {
      const q = quotes[t] || (await quoteForTicker(t))?.q;
      if (q) favQuotes.push({ ticker: t, name: items.find(i => i.ticker.toUpperCase() === t)?.name || q.name || t, region: f.region, price: q.price, buyPrice: f.buyPrice });
    });
    const currencies = Array.from(new Set([...items.map(i => i.currency), ...cash.map(c => c.currency)].filter(c => c && c !== 'KRW')));
    const fx: Record<string, Quote> = {};
    await mapLimit(currencies, 4, async c => { const s = FX_TICKERS[c]; if (!s) return; const q = await fetchQuote(s); if (q) fx[c] = q; });

    const alerts: AlertItem[] = evaluateAlerts({
      totalKRW: pfRes.totalKRW, totalCashKRW: pfRes.totalCashKRW, items, settings, rebalTargets: rebal, quotes,
      favorites: favQuotes, exDivs,
    });
    const dc = dayChange({ items, cash, quotes, fx });

    // 자산군 배분
    const alloc: Record<string, { valueKRW: number; defaultCount: number }> = {};
    ASSET_CLASSES.forEach(c => { alloc[c] = { valueKRW: 0, defaultCount: 0 }; });
    alloc['현금'].valueKRW = pfRes.totalCashKRW || 0;
    items.forEach(i => {
      const c = i.assetClass && alloc[i.assetClass] ? i.assetClass : '성장주';
      alloc[c].valueKRW += i.marketValue || 0;
      if (i.assetClassDefault) alloc[c].defaultCount++;
    });
    const total = pfRes.totalKRW || 0;

    return NextResponse.json({
      success: true,
      checkedAt: new Date().toISOString(),
      alerts,
      settings,
      summary: {
        totalKRW: total, totalCashKRW: pfRes.totalCashKRW, totalReturnKRW: pfRes.totalReturnKRW, totalPurchaseKRW: pfRes.totalPurchaseKRW,
        totalDividendKRW: pfRes.totalDividendKRW,
        dayChangeKRW: Math.round(dc.changeKRW),
        dayChangePct: dc.prevKRW > 0 ? dc.changeKRW / dc.prevKRW * 100 : 0,
        quoteMissing: tickers.filter(t => !quotes[t] && !isBondISIN(t)),
        allocation: ASSET_CLASSES.map(c => ({ assetClass: c, valueKRW: alloc[c].valueKRW, pct: total > 0 ? alloc[c].valueKRW / total * 100 : 0, defaultCount: alloc[c].defaultCount })),
      },
    });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 500 });
  }
}
