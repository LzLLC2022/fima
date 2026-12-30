/**
 * GET /api/tax-base/source?ticker= — 운용사 사이트에서 과세표준액 조회(저장하지 않음)
 *   → { months } 또는 { error }
 * 일부 운용사가 해외 접속에 자료를 주지 않아 서울에서 실행한다. preferredRegion은 Edge 함수에만
 * 적용되고(Node 함수는 iad1에서 실행됨) googleapis는 Edge에서 못 쓰므로 저장(recollect)과 나눴다.
 */
import { canCollectTaxBase, collectTaxBase } from '@/lib/taxBaseCollect';

export const runtime = 'edge';
export const preferredRegion = 'icn1';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const ticker = new URL(req.url).searchParams.get('ticker') || '';
  if (!canCollectTaxBase(ticker)) return Response.json({ error: '재수집을 지원하지 않는 종목입니다.' }, { status: 400 });
  try {
    return Response.json({ months: await collectTaxBase(ticker) });
  } catch (e: any) {
    console.error(`[tax-base] ${ticker} 수집 실패:`, e);
    // 502·504는 Cloudflare가 자체 오류 페이지로 바꾸므로 쓰지 않는다
    return Response.json({ error: `운용사 사이트에서 자료를 받지 못했습니다(${e?.message || '접속 실패'}).` }, { status: 424 });
  }
}
