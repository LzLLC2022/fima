/**
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 * 파일: app/api/performance/precompute/route.ts
 * 역할: 일별 평가액 미리 계산 (POST, GitHub Actions 일 1회 호출)
 *
 * ▶ 인증: Authorization: Bearer <REPORT_SECRET>
 * ▶ 바디: { owner?: string }  — 없으면 OWNER_CONFIG 전체(Sample 제외)
 * ▶ 범위: 각 Owner의 전체(빈 Account Owner) + Account Owner별(계좌 전체)
 *         화면에서 특정 계좌를 고르면 /api/performance가 그때 계산해 저장한다.
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 */
import { NextRequest, NextResponse } from 'next/server';
import { OWNER_CONFIG, getOwnerSheetId } from '@/lib/config';
import { Scope, computeSeries, listAccountOwners, writePerfStore } from '@/lib/performanceStore';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const secret = String(process.env.REPORT_SECRET ?? '').trim();
  if (!secret || token !== secret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const params = await req.json().catch(() => ({} as any));
  const target = String(params?.owner ?? '').trim();
  const owners = target ? [target] : Object.keys(OWNER_CONFIG).filter(o => o !== 'Sample');

  const summary: any[] = [];
  for (const owner of owners) {
    const started = Date.now();
    try {
      const spreadsheetId = getOwnerSheetId(owner);
      const aos = await listAccountOwners(spreadsheetId);
      const scopes: Scope[] = [{}, ...aos.map(ao => ({ accountOwner: ao }))];
      const series = await computeSeries(spreadsheetId, scopes);
      await writePerfStore(spreadsheetId, series);
      summary.push({
        owner, ok: true, scopes: series.map(s => ({ key: s.key, days: s.points.length, missing: s.missingPrices })),
        ms: Date.now() - started,
      });
    } catch (e: any) {
      summary.push({ owner, ok: false, error: e.message, ms: Date.now() - started });
    }
  }
  return NextResponse.json({ success: summary.every(s => s.ok), summary });
}
