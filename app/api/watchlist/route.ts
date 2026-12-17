import { NextRequest, NextResponse } from 'next/server';
import { getSheetValues } from '@/lib/sheets';
import { getOwnerSheetId } from '@/lib/config';
import { getStockInfo, get52WeekHighLow } from '@/lib/stock';
import { parseFavorites } from '@/lib/watchlist';
import { fetchDivEvents, isBondISIN } from '@/lib/quotes';

const WATCHLIST_SHEET_NAME = 'Favorate';

/**
 * POST /api/watchlist
 * Body: { owner }
 *
 * Watchlist 시트 구조 (헤더):
 *   Group | Region | Ticker | BuyPrice | Memo   (BuyPrice·Memo는 선택)
 *
 * 반환: { items: [{ group, region, ticker, name, price, changePct, currency, weekHigh52, weekLow52, ttmDiv, divYield, buyPrice, memo }] }
 *   ttmDiv: 최근 12개월 주당 배당 합계(현지통화), divYield: ttmDiv ÷ 현재가 × 100
 */
export async function POST(req: NextRequest) {
  try {
    const { owner } = await req.json().catch(() => ({}));
    if (!owner) return NextResponse.json({ error: 'owner 필요' }, { status: 400 });

    const spreadsheetId = getOwnerSheetId(owner);

    let data: any[][];
    try {
      data = await getSheetValues(spreadsheetId, WATCHLIST_SHEET_NAME);
    } catch {
      // 시트가 아직 없으면 빈 목록 반환
      return NextResponse.json({ items: [] });
    }

    if (!data || data.length < 2) return NextResponse.json({ items: [] });

    const headers   = data[0].map((h: any) => String(h ?? '').trim());
    const rows      = data.slice(1);
    const groupIdx  = headers.findIndex((h: string) => h === 'Group');
    const regionIdx = headers.findIndex((h: string) => h === 'Region');
    const tickerIdx = headers.findIndex((h: string) => h === 'Ticker');

    if (tickerIdx === -1) return NextResponse.json({ error: 'Ticker 컬럼 없음' }, { status: 400 });

    void rows; void groupIdx; void regionIdx;
    const rawItems = parseFavorites(data);

    if (rawItems.length === 0) return NextResponse.json({ items: [] });

    // 시세 + 52주 고저 + 최근 12개월 배당 병렬 조회
    const cutoff = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
    const [infoResults, hlResults, divResults] = await Promise.all([
      Promise.all(rawItems.map((it: any) => getStockInfo(it.ticker).catch(() => null))),
      Promise.all(rawItems.map((it: any) => get52WeekHighLow(it.ticker).catch(() => ({ high: 0, low: 0 })))),
      Promise.all(rawItems.map((it: any) => isBondISIN(String(it.ticker)) ? null : fetchDivEvents(String(it.ticker)).catch(() => null))),
    ]);

    const items = rawItems.map((it: any, i: number) => {
      const info = infoResults[i];
      const hl   = hlResults[i];
      const dv   = divResults[i];
      const ttmDiv = dv ? dv.events.filter((e: any) => e.date > cutoff).reduce((a: number, e: any) => a + (e.amount || 0), 0) : 0;
      const price = info?.price || 0;
      return {
        group:      it.group,
        region:     it.region,
        ticker:     it.ticker,
        name:       (info?.name) || it.ticker,
        price:      info?.price      || 0,
        change:     info?.change     || 0,
        changePct:  info?.changepct  || 0,
        currency:   info?.currency   || (it.region === 'USA' ? 'USD' : 'KRW'),
        weekHigh52: hl?.high || 0,
        weekLow52:  hl?.low  || 0,
        ttmDiv:     Math.round(ttmDiv * 10000) / 10000,
        divYield:   price > 0 && ttmDiv > 0 ? Math.round(ttmDiv / price * 10000) / 100 : 0,
        buyPrice:   it.buyPrice,
        memo:       it.memo,
      };
    });

    return NextResponse.json({ items });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
