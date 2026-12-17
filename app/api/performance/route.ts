/**
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 * 파일: app/api/performance/route.ts
 * 역할: 기간 수익률 API (POST /api/performance) — TWR · XIRR · MDD · 벤치마크
 *
 * ▶ 요청 바디
 *   owner        : 오너 이름 (스프레드시트 선택)
 *   accountOwner : Account Owner 필터 (선택)
 *   account      : 계좌 필터 (선택)
 *   start, end   : 'YYYY-MM-DD' 직접 지정 기간 (선택, 표준 기간 외 추가 계산)
 *   refresh      : true면 저장값을 무시하고 다시 계산
 *
 * ▶ 응답
 *   periods[]  : 1M·3M·YTD·1Y·3Y·전체 각각의 { twr, xirr, mdd, bench{KOSPI,SP500,NASDAQ}, excess }
 *   custom     : start/end 지정 시 같은 구조
 *   monthly[]  : 월말 { month, value, index(TWR 누적지수), cumFlow } — 차트용
 *   computedAt : 일별 평가액 계산 시각, cached: 저장값 사용 여부
 *   missingPrices : 시세를 못 받아 거래 단가로 평가한 종목
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 */
import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSheetId } from '@/lib/config';
import {
  BENCHMARKS, PriceSeries, fetchYahooDaily, periodMDD, periodTWR, periodXIRR,
  seriesReturn, standardPeriods, twrIndex,
} from '@/lib/performance';
import { StoredSeries, computeBreakdown, computeSeries, isFresh, readPerfStore, scopeKey, writePerfStore } from '@/lib/performanceStore';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  try {
    const spreadsheetId = getOwnerSheetId(body.owner);
    const scope = { accountOwner: String(body.accountOwner || ''), account: String(body.account || '') };
    const key = scopeKey(scope);

    // ?debug=1 숫자 대조: 지정 월 말일의 평가 내역만 반환
    if (body.breakdownMonth) {
      const [y, m] = String(body.breakdownMonth).split('-').map(Number);
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const breakdown = await computeBreakdown(spreadsheetId, scope, last);
      return NextResponse.json({ success: true, breakdown });
    }

    // ── 일별 평가액: 오늘 저장값이 있으면 사용, 없으면 계산 후 저장 ──
    const store: Record<string, StoredSeries> = await readPerfStore(spreadsheetId).catch(() => ({}));
    let series: StoredSeries = store[key];
    let cached = true;
    if (body.refresh || !isFresh(series)) {
      cached = false;
      [series] = await computeSeries(spreadsheetId, [scope]);
      await writePerfStore(spreadsheetId, [series]).catch(e => console.error('[performance] 저장 실패', e?.message));
    }

    const points = series.points;
    if (points.length === 0) {
      return NextResponse.json({ success: true, periods: [], monthly: [], computedAt: series.computedAt, cached });
    }
    const firstDate = points.find(p => p.value > 0)?.date || points[0].date;
    const endDate = points[points.length - 1].date;

    // ── 벤치마크 일별 종가 ──
    const benchList = await Promise.all(BENCHMARKS.map(b => fetchYahooDaily(b.symbol, firstDate).catch(() => null)));
    const bench: Record<string, PriceSeries | null> = {};
    BENCHMARKS.forEach((b, i) => { bench[b.key] = benchList[i]; });

    const calc = (start: string, end: string) => {
      const twr = periodTWR(points, start, end);
      const b: Record<string, number | null> = {};
      BENCHMARKS.forEach(x => { b[x.key] = seriesReturn(bench[x.key] || undefined, start, end); });
      return {
        start, end, twr,
        xirr: periodXIRR(points, start, end),
        mdd: periodMDD(points, start, end),
        bench: b,
        // 초과수익(%p): 포트폴리오 TWR − 지수 수익률
        excess: Object.fromEntries(BENCHMARKS.map(x => [x.key,
          twr !== null && b[x.key] !== null ? twr - (b[x.key] as number) : null])),
      };
    };

    const periods = standardPeriods(firstDate, endDate).map(p => ({ key: p.key, label: p.label, ...calc(p.start, endDate) }));
    const custom = body.start ? calc(String(body.start), String(body.end || endDate)) : null;

    // ── 월말 요약(차트용) ──
    const idx = twrIndex(points);
    const monthly: { month: string; value: number; index: number; cumFlow: number }[] = [];
    let cumFlow = 0;
    points.forEach((p, i) => {
      cumFlow += p.flow;
      const next = points[i + 1];
      if (!next || next.date.slice(0, 7) !== p.date.slice(0, 7)) {
        monthly.push({ month: p.date.slice(0, 7), value: p.value, index: idx[i].index, cumFlow });
      }
    });

    return NextResponse.json({
      success: true, cached, computedAt: series.computedAt,
      firstDate, endDate, lastValue: points[points.length - 1].value,
      periods, custom, monthly,
      benchmarks: BENCHMARKS.map(b => ({ key: b.key, label: b.label })),
      missingPrices: series.missingPrices || [],
    });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 500 });
  }
}
