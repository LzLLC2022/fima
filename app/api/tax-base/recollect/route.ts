/**
 * POST /api/tax-base/recollect — 종목 하나의 과세표준액을 운용사에서 다시 수집
 *   { ticker } → { success, months: { 'YYYYMM': { dividend, taxBase } }, saved }
 * 운용사 조회는 서울에서 도는 /api/tax-base/source 에 맡기고 여기서는 저장만 한다.
 * 실패 상태 코드는 424: 502·504는 Cloudflare가 자체 오류 페이지로 바꿔 안내 문구가 사라진다.
 * 수집은 됐는데 시트 저장만 실패하면 saved: false 로 값은 돌려준다.
 */
import { NextRequest, NextResponse } from 'next/server';
import { canCollectTaxBase, cleanTaxBaseTicker, type TaxBaseMonths } from '@/lib/taxBaseCollect';
import { saveTaxBase } from '@/lib/taxBaseStore';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const ticker = cleanTaxBaseTicker(body?.ticker);
  if (!canCollectTaxBase(ticker)) {
    return NextResponse.json({ success: false, error: '재수집을 지원하지 않는 종목입니다.' }, { status: 400 });
  }

  let months: TaxBaseMonths;
  try {
    const url = new URL('/api/tax-base/source', req.nextUrl.origin);
    url.searchParams.set('ticker', ticker);
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(25000) });
    const data = await res.json();
    if (!res.ok) return NextResponse.json({ success: false, error: data.error }, { status: 424 });
    months = data.months;
  } catch (e) {
    console.error(`[tax-base] ${ticker} 조회 호출 실패:`, e);
    return NextResponse.json({ success: false, error: '수집 서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.' }, { status: 424 });
  }
  if (!Object.keys(months).length) {
    return NextResponse.json({ success: false, error: '운용사 사이트에서 분배금 자료가 오지 않았습니다.' }, { status: 424 });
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
