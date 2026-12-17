/**
 * POST /api/rebalancing/targets — 계좌·지역별 자산군 목표(Targets 시트)
 *   { owner, account, region }                          → { success, targets, stored }
 *   { owner, account, region, action:'save', targets }  → 검증 후 저장
 */
import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSheetId } from '@/lib/config';
import { parseTargetsInput, readTargets, writeTargets } from '@/lib/targets';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  const account = String(body.account || '').trim();
  const region = String(body.region || '').trim().toUpperCase();
  if (!account || !region) return NextResponse.json({ success: false, error: '계좌와 지역을 모두 골라 주세요.' }, { status: 400 });
  try {
    const spreadsheetId = getOwnerSheetId(body.owner);
    if (body.action === 'save') {
      let t;
      try { t = parseTargetsInput(body.targets); }
      catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }); }
      await writeTargets(spreadsheetId, account, region, t);
      return NextResponse.json({ success: true, targets: t, stored: true });
    }
    const r = await readTargets(spreadsheetId, account, region);
    return NextResponse.json({ success: true, ...r });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 500 });
  }
}
