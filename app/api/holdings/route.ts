/**
 * POST /api/holdings — 종목 속성(자산군·전략 태그·목표가·손절가·메모)
 *   { owner, action: 'get' }                → { success, items: HoldingAttr[], classes }
 *   { owner, action: 'save', items: [...] } → 전달한 티커만 갱신(시트 없으면 생성)
 */
import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSheetId } from '@/lib/config';
import { ASSET_CLASSES, isAssetClass } from '@/lib/assetClass';
import { HoldingAttr, readHoldings, writeHoldings } from '@/lib/holdings';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  try {
    const spreadsheetId = getOwnerSheetId(body.owner);
    if (body.action === 'save') {
      const list: any[] = Array.isArray(body.items) ? body.items : [];
      if (list.length === 0 || list.length > 500) {
        return NextResponse.json({ success: false, error: '저장할 종목이 없습니다.' }, { status: 400 });
      }
      const num = (v: any) => {
        const s = String(v ?? '').replace(/,/g, '').trim();
        if (s === '') return null;
        const n = Number(s);
        if (!Number.isFinite(n) || n <= 0) throw new Error('목표가·손절가는 0보다 큰 숫자여야 합니다.');
        return n;
      };
      const items: HoldingAttr[] = list.map(x => {
        const ac = String(x.assetClass ?? '').trim();
        if (ac && !isAssetClass(ac)) throw new Error(`알 수 없는 자산군: ${ac}`);
        return {
          ticker: String(x.ticker ?? '').trim(),
          name: String(x.name ?? '').trim().slice(0, 100),
          assetClass: ac as HoldingAttr['assetClass'],
          strategyTag: String(x.strategyTag ?? '').trim().slice(0, 50),
          targetPrice: num(x.targetPrice),
          stopPrice: num(x.stopPrice),
          memo: String(x.memo ?? '').trim().slice(0, 500),
        };
      }).filter(x => x.ticker);
      await writeHoldings(spreadsheetId, items);
      return NextResponse.json({ success: true, saved: items.length });
    }
    const map = await readHoldings(spreadsheetId);
    return NextResponse.json({ success: true, items: Object.values(map), classes: ASSET_CLASSES });
  } catch (e: any) {
    const bad = /알 수 없는|숫자여야/.test(e.message);
    return NextResponse.json({ success: false, error: e.message }, { status: bad ? 400 : 500 });
  }
}
