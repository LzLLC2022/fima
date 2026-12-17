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
 *   contrib      : true면 종목별 기여(기간별 상위·하위)만 계산해 반환 — 시세를 새로 받으므로 느림
 *
 * ▶ 응답
 *   periods[]  : 1M·3M·YTD·1Y·3Y·전체 각각의 { twr, xirr, mdd, bench{KOSPI,SP500,NASDAQ}, excess }
 *   custom     : start/end 지정 시 같은 구조
 *   monthly[]  : 월말 { month, value, index(TWR 누적지수), cumFlow, flow(순입금), div(배당), change(평가액 변화) } — 차트용
 *                change = flow + div + 가격·기타(나머지)
 *   daily[]    : [날짜, TWR 누적지수] · benchDaily: { KOSPI: [[날짜, 종가]] … } — 기간별 누적 차트용
 *   computedAt : 일별 평가액 계산 시각, cached: 저장값 사용 여부
 *   missingPrices : 시세를 못 받아 거래 단가로 평가한 종목
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 */
import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSheetId } from '@/lib/config';
import {
  BENCHMARKS, ContribSnapshot, PriceSeries, addDays, fetchYahooDaily, periodMDD, periodTWR, periodXIRR,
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

    // ── 종목별 기여: 시세를 새로 받아 계산(저장값도 함께 갱신) ──
    if (body.contrib) {
      const snaps: Record<string, ContribSnapshot> = {};
      // 날짜는 시리즈를 만들어 봐야 알 수 있으므로, 표준 기간 후보를 넉넉히(오늘 기준) 잡는다
      const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
      const cand = standardPeriods('1900-01-01', today).map(p => addDays(p.start, -1));
      if (body.start) cand.push(addDays(String(body.start), -1));
      const dates = Array.from(new Set([...cand, today, body.end ? String(body.end) : today]));
      const [fresh] = await computeSeries(spreadsheetId, [scope], { dates, out: snaps });
      await writePerfStore(spreadsheetId, [fresh]).catch(e => console.error('[performance] 저장 실패', e?.message));
      const pts = fresh.points;
      if (!pts.length) return NextResponse.json({ success: true, contrib: {} });
      const first = pts.find(p => p.value > 0)?.date || pts[0].date;
      const end = pts[pts.length - 1].date;
      const pick = (start: string, e: string) => {
        const a = snaps[addDays(start, -1)] || {}, b = snaps[e] || snaps[end] || {};
        const list = Array.from(new Set([...Object.keys(a), ...Object.keys(b)]))
          .map(t => ({ ticker: t, name: (b[t] || a[t]).name, krw: Math.round((b[t]?.c || 0) - (a[t]?.c || 0)) }))
          .filter(x => Math.abs(x.krw) >= 1);
        const total = list.reduce((s2, x) => s2 + x.krw, 0);
        // 평가액 변화 − 순입금 − 종목 기여 = 현금 환율·이자 등
        const vPrev = (() => { let v = 0; for (const p of pts) { if (p.date >= start) break; v = p.value; } return v; })();
        const vEnd = (pts.filter(p => p.date <= e).pop() || pts[pts.length - 1]).value;
        const flows = pts.filter(p => p.date >= start && p.date <= e).reduce((s2, p) => s2 + p.flow, 0);
        return {
          start, end: e, total, other: Math.round(vEnd - vPrev - flows - total),
          top: list.filter(x => x.krw > 0).sort((x, y) => y.krw - x.krw).slice(0, 5),
          bottom: list.filter(x => x.krw < 0).sort((x, y) => x.krw - y.krw).slice(0, 5),
        };
      };
      const contrib: Record<string, any> = {};
      standardPeriods(first, end).forEach(p => { contrib[p.key] = pick(p.start < first ? first : p.start, end); });
      if (body.start) contrib.CUSTOM = pick(String(body.start), String(body.end || end));
      return NextResponse.json({ success: true, contrib, computedAt: fresh.computedAt });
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
      // 기간 금액 분해: 끝 평가액 − 시작 직전 평가액 = 순입금 + 배당 + 가격·기타
      let vStart = 0, vEnd = 0, flowSum = 0, divSum = 0;
      for (const p of points) {
        if (p.date < start) { vStart = p.value; continue; }
        if (p.date > end) break;
        vEnd = p.value; flowSum += p.flow; divSum += p.div || 0;
      }
      return {
        start, end, twr, vStart, vEnd, flowSum, divSum, priceSum: vEnd - vStart - flowSum - divSum,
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
    const monthly: { month: string; value: number; index: number; cumFlow: number; flow: number; div: number; change: number }[] = [];
    let cumFlow = 0, mFlow = 0, mDiv = 0, prevValue = 0;
    points.forEach((p, i) => {
      cumFlow += p.flow; mFlow += p.flow; mDiv += p.div || 0;
      const next = points[i + 1];
      if (!next || next.date.slice(0, 7) !== p.date.slice(0, 7)) {
        monthly.push({ month: p.date.slice(0, 7), value: p.value, index: idx[i].index, cumFlow, flow: mFlow, div: mDiv, change: p.value - prevValue });
        prevValue = p.value; mFlow = 0; mDiv = 0;
      }
    });
    const daily = idx.map(x => [x.date, Math.round(x.index * 1e6) / 1e6]);
    const benchDaily: Record<string, [string, number][]> = {};
    BENCHMARKS.forEach(b => {
      const sr = bench[b.key];
      benchDaily[b.key] = sr ? Array.from(sr.entries()).filter(([d]) => d >= addDays(firstDate, -10)).sort((x, y) => (x[0] < y[0] ? -1 : 1)) : [];
    });

    return NextResponse.json({
      success: true, cached, computedAt: series.computedAt,
      firstDate, endDate, lastValue: points[points.length - 1].value,
      periods, custom, monthly, daily, benchDaily,
      benchmarks: BENCHMARKS.map(b => ({ key: b.key, label: b.label })),
      missingPrices: series.missingPrices || [],
    });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 500 });
  }
}
