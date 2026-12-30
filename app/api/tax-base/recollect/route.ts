/**
 * POST /api/tax-base/recollect — 종목 하나의 과세표준액을 운용사에서 다시 수집
 *   { ticker } → { success, months: { 'YYYYMM': { dividend, taxBase } }, saved }
 * 수집은 됐는데 시트 저장만 실패하면 saved: false 로 값은 돌려준다.
 */
import { NextRequest, NextResponse } from 'next/server';
import { canCollectTaxBase, cleanTaxBaseTicker, collectTaxBase, type TaxBaseMonths } from '@/lib/taxBaseCollect';
import { saveTaxBase } from '@/lib/taxBaseStore';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;
// 운용사 사이트가 해외 접속에 응답하지 않는 경우가 있어 서울 리전에서 실행
export const preferredRegion = 'icn1';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const ticker = cleanTaxBaseTicker(body?.ticker);
  if (!canCollectTaxBase(ticker)) {
    return NextResponse.json({ success: false, error: '재수집을 지원하지 않는 종목입니다.' }, { status: 400 });
  }

  let months: TaxBaseMonths;
  try {
    months = await collectTaxBase(ticker);
  } catch (e: any) {
    console.error(`[tax-base] ${ticker} 수집 실패:`, e);
    return NextResponse.json({ success: false, error: '운용사 사이트에서 자료를 받지 못했습니다. 잠시 후 다시 시도하세요.' }, { status: 502 });
  }
  if (!Object.keys(months).length) {
    return NextResponse.json({ success: false, error: '운용사 사이트에 분배금 자료가 없습니다.' }, { status: 502 });
  }

  let saved = true;
  try {
    await saveTaxBase(ticker, months);
  } catch (e) {
    saved = false;
    console.error(`[tax-base] ${ticker} 저장 실패:`, e);
  }
  return NextResponse.json({ success: true, months, saved });
}
