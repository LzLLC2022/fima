import { NextRequest, NextResponse } from 'next/server';
import { getSheetValues } from '@/lib/sheets';
import { getOwnerSheetId } from '@/lib/config';
import { readHoldings, resolveAssetClass } from '@/lib/holdings';
import { getStockPrice, getAnnualDividendPerShare, get52WeekHighLow, getMostRecentDividend, getTTMDividendWithTaxBase } from '@/lib/stock';

const REBALANCING_SHEET_NAME = 'Rebalancing';

/**
 * POST /api/rebalancing
 * Body: { owner, region?, account? }
 *   account를 주면 그 계좌 행(Account 열 = 계좌명)을 돌려주고, 없으면 계좌가 빈 '공통' 행을 돌려준다.
 *   응답 source: 'account'(계좌 목표) | 'shared'(공통 목표로 대신) | 'none'
 *   quoteTickers를 주면 시트 행 대신 그 티커들의 시세·배당·52주 값만 돌려준다
 *   (화면에서 방금 추가해 아직 시트에 없는 종목용, source: 'quote').
 * Returns: { items: Array<{ region, ticker, name, divCycle, divCount, targetPct, currentPrice }> }
 *
 * Rebalancing 시트 구조 (헤더 행):
 *   Region | Ticker | Name | 연배당주기 | 연배당횟수 | 구성비중(%)
 */
export async function POST(req: NextRequest) {
  try {
    const { owner, region, account, quoteTickers } = await req.json().catch(() => ({}));
    const acct = String(account ?? '').trim();
    if (!owner) return NextResponse.json({ error: 'owner 필요' }, { status: 400 });

    const spreadsheetId = getOwnerSheetId(owner);
    const quoteOnly: string[] | null = Array.isArray(quoteTickers)
      ? quoteTickers.map((t: any) => String(t ?? '').trim().toUpperCase()).filter(Boolean).slice(0, 30)
      : null;
    const data = quoteOnly ? [[]] : await getSheetValues(spreadsheetId, REBALANCING_SHEET_NAME);

    if (!quoteOnly && (!data || data.length < 2)) return NextResponse.json({ items: [], source: 'none' });

    const headers = data[0].map((h: any) => String(h ?? '').trim());
    const rows    = data.slice(1);

    const ci = (name: string) => headers.findIndex((h: string) => h === name);
    const regionIdx = ci('Region');
    const tickerIdx = ci('Ticker');
    const nameIdx   = ci('Name');
    const freqIdx   = ci('연배당주기');
    const cntIdx    = ci('연배당횟수');
    const wgtIdx    = ci('구성비중(%)');
    const acctIdx   = ci('Account');
    const rowAcct   = (r: any[]) => acctIdx !== -1 ? String(r[acctIdx] ?? '').trim() : '';

    const inScope = rows
      .filter((r: any[]) => {
        const tk = tickerIdx !== -1 ? String(r[tickerIdx] ?? '').trim() : '';
        if (!tk) return false;
        if (region) {
          const rg = regionIdx !== -1 ? String(r[regionIdx] ?? '').trim() : '';
          if (rg !== region) return false;
        }
        return true;
      });
    // 계좌 목표가 있으면 그것, 없으면 공통(계좌 빈칸) 목표
    const own = acct ? inScope.filter((r: any[]) => rowAcct(r) === acct) : [];
    const source = own.length ? 'account' : 'shared';
    const filtered = quoteOnly
      ? quoteOnly.map(ticker => ({ region: String(region ?? ''), account: acct, ticker, name: '', divCycle: '', divCount: 0, targetPct: 0 }))
      : (own.length ? own : inScope.filter((r: any[]) => rowAcct(r) === ''))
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
          account:   rowAcct(r),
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
      // FWD 연간 주당배당금(화면의 예상 연배당 FWD 계산용)
      const fwdDivPerShare = Math.round(recentDiv * divCount * 10000) / 10000;
      return {
        ...it,
        currentPrice,
        divPerShare:  divs[i].ttmAmount || 0,
        taxBaseTtm:   divs[i].taxBaseTtm || 0,
        taxBaseRatio: divs[i].taxBaseRatio !== undefined ? divs[i].taxBaseRatio : null,
        weekHigh52:   hls[i].high || 0,
        weekLow52:    hls[i].low  || 0,
        fwdDivYield,
        fwdDivPerShare,
        assetClass: it.ticker.toUpperCase() === 'CASH' ? '현금' : resolveAssetClass(holdingAttrs, { ticker: it.ticker, name: it.name }).assetClass,
      };
    });

    return NextResponse.json({ items, source: quoteOnly ? 'quote' : items.length ? source : 'none' });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
