import { NextRequest, NextResponse } from 'next/server';
import { getSheetValues } from '@/lib/sheets';
import { getOwnerSheetId } from '@/lib/config';
import { readHoldings, resolveAssetClass } from '@/lib/holdings';
import { getStockPrice, getAnnualDividendPerShare, get52WeekHighLow, getMostRecentDividend, getTTMDividendWithTaxBase } from '@/lib/stock';

const REBALANCING_SHEET_NAME = 'Rebalancing';

/**
 * POST /api/rebalancing
 * Body: { owner, region? }
 * Returns: { items: Array<{ region, ticker, name, divCycle, divCount, targetPct, currentPrice }> }
 *
 * Rebalancing 시트 구조 (헤더 행):
 *   Region | Ticker | Name | 연배당주기 | 연배당횟수 | 구성비중(%)
 */
export async function POST(req: NextRequest) {
  try {
    const { owner, region } = await req.json().catch(() => ({}));
    if (!owner) return NextResponse.json({ error: 'owner 필요' }, { status: 400 });

    const spreadsheetId = getOwnerSheetId(owner);
    const data = await getSheetValues(spreadsheetId, REBALANCING_SHEET_NAME);

    if (!data || data.length < 2) return NextResponse.json({ items: [] });

    const headers = data[0].map((h: any) => String(h ?? '').trim());
    const rows    = data.slice(1);

    const ci = (name: string) => headers.findIndex((h: string) => h === name);
    const regionIdx = ci('Region');
    const tickerIdx = ci('Ticker');
    const nameIdx   = ci('Name');
    const freqIdx   = ci('연배당주기');
    const cntIdx    = ci('연배당횟수');
    const wgtIdx    = ci('구성비중(%)');

    const filtered = rows
      .filter((r: any[]) => {
        const tk = tickerIdx !== -1 ? String(r[tickerIdx] ?? '').trim() : '';
        if (!tk) return false;
        if (region) {
          const rg = regionIdx !== -1 ? String(r[regionIdx] ?? '').trim() : '';
          if (rg !== region) return false;
        }
        return true;
      })
      .map((r: any[]) => {
        const rawW = wgtIdx !== -1 ? r[wgtIdx] : 0;
        let numW: number;
        if (typeof rawW === 'number') {
          numW = rawW <= 1 ? rawW * 100 : rawW;
        } else {
          const parsed = parseFloat(String(rawW).replace('%', '').trim()) || 0;
          numW = parsed > 0 && parsed <= 1 ? parsed * 100 : parsed;
        }

        return {
          region:    regionIdx !== -1 ? String(r[regionIdx] ?? '').trim() : '',
          ticker:    tickerIdx !== -1 ? String(r[tickerIdx] ?? '').trim() : '',
          name:      nameIdx   !== -1 ? String(r[nameIdx]   ?? '').trim() : '',
          divCycle:  freqIdx   !== -1 ? String(r[freqIdx]   ?? '').trim() : '',
          divCount:  cntIdx    !== -1 ? (Number(r[cntIdx]   ?? 0) || 0)  : 0,
          targetPct: Math.round(numW * 100) / 100,
        };
      });

    // 현재가 + 주당연배당금(TTM) + 52주고저가 + 최근배당금(FWD계산용) 병렬 조회
    // 자산군(Holdings 시트 값 우선, 없으면 기본 분류) — 리밸런싱 1단계 묶음용
    const holdingAttrs = await readHoldings(spreadsheetId).catch(() => ({} as any));

    const [prices, divs, hls, recentDivs] = await Promise.all([
      Promise.all(filtered.map((it: any) => getStockPrice(it.ticker).catch(() => 0))),
      Promise.all(filtered.map((it: any) => getTTMDividendWithTaxBase(it.ticker).catch(() => ({ ttmAmount: 0, taxBaseTtm: 0, taxBaseRatio: 0 })))),
      Promise.all(filtered.map((it: any) => get52WeekHighLow(it.ticker).catch(() => ({ high: 0, low: 0 })))),
      Promise.all(filtered.map((it: any) => getMostRecentDividend(it.ticker).catch(() => 0))),
    ]);

    const items = filtered.map((it: any, i: number) => {
      const currentPrice = prices[i] || 0;
      const recentDiv    = recentDivs[i] || 0;
      const divCount     = it.divCount || 0;
      // FWD(%) = 최근 1회 배당금 × 연배당횟수 / 현재가 × 100
      const fwdDivYield  = (recentDiv > 0 && divCount > 0 && currentPrice > 0)
        ? Math.round(recentDiv * divCount / currentPrice * 10000) / 100
        : 0;
      return {
        ...it,
        currentPrice,
        divPerShare:  divs[i].ttmAmount || 0,
        taxBaseTtm:   divs[i].taxBaseTtm || 0,
        taxBaseRatio: divs[i].taxBaseRatio !== undefined ? divs[i].taxBaseRatio : null,
        weekHigh52:   hls[i].high || 0,
        weekLow52:    hls[i].low  || 0,
        fwdDivYield,
        assetClass: it.ticker.toUpperCase() === 'CASH' ? '현금' : resolveAssetClass(holdingAttrs, { ticker: it.ticker, name: it.name }).assetClass,
      };
    });

    return NextResponse.json({ items });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
