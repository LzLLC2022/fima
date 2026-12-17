/**
 * POST /api/alerts — 홈 '점검 필요'와 요약 숫자
 * Body: { owner, accountOwner?, account? }   (account: 계좌 하나만 점검, 없으면 전체)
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
import { AcctData, AlertItem, ClassCashTarget, ExDivInfo, FavQuote, PfItem, Quote, RebalTarget, dayChange, evaluateAlerts } from '@/lib/alerts';
import { readAllTargetRows } from '@/lib/targets';
import { buyPriceByTicker, readFavorites } from '@/lib/watchlist';
import { businessDaysBetween, estimateNextExDiv } from '@/lib/exDividend';
import { fetchDivDates, fetchQuote, isBondISIN, kstToday, quoteForTicker } from '@/lib/quotes';
import { FX_TICKERS, mapLimit } from '@/lib/performance';
import { POST as portfolioPOST } from '@/app/api/portfolio/route';

export const maxDuration = 60;

/** Master 시트 Account 열(계좌 목록) */
async function readAccounts(spreadsheetId: string): Promise<string[]> {
  try {
    const d = await getSheetValues(spreadsheetId, 'Master');
    if (d.length < 2) return [];
    const i = d[0].map((x: any) => String(x ?? '').trim().toLowerCase()).indexOf('account');
    if (i < 0) return [];
    return Array.from(new Set(d.slice(1).map(r => String(r[i] ?? '').trim()).filter(Boolean)));
  } catch { return []; }
}

async function readRebalTargets(spreadsheetId: string): Promise<RebalTarget[]> {
  let data: any[][] = [];
  try { data = await getSheetValues(spreadsheetId, 'Rebalancing'); } catch { return []; }
  if (data.length < 2) return [];
  const h = data[0].map((x: any) => String(x ?? '').trim());
  const ci = (n: string) => h.indexOf(n);
  const iR = ci('Region'), iT = ci('Ticker'), iN = ci('Name'), iW = ci('구성비중(%)'), iA = ci('Account');
  if (iT < 0 || iW < 0) return [];
  const list = data.slice(1).map(r => {
    const raw = r[iW];
    // 리밸런싱 화면과 같은 해석(1 이하 숫자는 비율로 봄)
    const n = typeof raw === 'number' ? (raw <= 1 ? raw * 100 : raw)
      : (() => { const p = parseFloat(String(raw ?? '').replace('%', '').trim()) || 0; return p > 0 && p <= 1 ? p * 100 : p; })();
    return { account: iA >= 0 ? String(r[iA] ?? '').trim() : '', region: iR >= 0 ? String(r[iR] ?? '').trim() : '', ticker: String(r[iT] ?? '').trim(), name: iN >= 0 ? String(r[iN] ?? '').trim() : '', targetPct: Math.round(n * 100) / 100 };
  }).filter(x => x.ticker);
  return list;   // 목표 합계가 0인 계좌·지역은 evaluateAlerts에서 뺀다
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  try {
    const spreadsheetId = getOwnerSheetId(body.owner);
    const run = 'alerts-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);   // 계좌별 조회에서 시트·시세 재사용
    const pfCall = (account?: string) => portfolioPOST(new NextRequest(new URL('/api/portfolio', req.nextUrl.origin), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner: body.owner, accountOwner: body.accountOwner || undefined, account: account || undefined, _memo: run }),
    })).then(r => r.json());
    const [pfRes, settings, rebal, favs, acctNames, classRows] = await Promise.all([
      pfCall(body.account || undefined),
      readAlertSettings(spreadsheetId),
      readRebalTargets(spreadsheetId),
      readFavorites(spreadsheetId),
      body.account ? Promise.resolve([String(body.account)]) : readAccounts(spreadsheetId),
      readAllTargetRows(spreadsheetId).catch(() => []),
    ]);
    if (!pfRes?.success) return NextResponse.json({ success: false, error: pfRes?.error || '현황 조회 실패' }, { status: 500 });

    // 비중 알림은 계좌별 — 계좌마다 보유·현금(계좌를 골랐으면 그 결과를 그대로 씀)
    const toAcct = (account: string, d: any): AcctData => ({
      account, totalKRW: d?.totalKRW || 0, items: [...(d?.stocks || []), ...(d?.funds || [])], cash: d?.cash || [],
    });
    const accounts: AcctData[] = body.account
      ? [toAcct(String(body.account), pfRes)]
      : (await mapLimit(acctNames, 3, async a => { const d = await pfCall(a).catch(() => null); return d?.success ? toAcct(a, d) : null; })).filter((x): x is AcctData => !!x);
    const classCashTargets: ClassCashTarget[] = classRows
      .filter(r => r.assetClass === '현금' && r.targetPct !== null)
      .map(r => ({ account: r.account, region: r.region, targetPct: r.targetPct as number }));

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
      totalKRW: pfRes.totalKRW, totalCashKRW: pfRes.totalCashKRW, items, settings, rebalTargets: rebal,
      accounts: accounts.length ? accounts : undefined, cash: (cash as any[]).map(c => ({ region: c.region || '', currency: c.currency, amountKRW: c.amountKRW })),
      classCashTargets, quotes,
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
