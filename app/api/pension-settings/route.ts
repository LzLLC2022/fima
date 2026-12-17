/**
 * POST /api/pension-settings — 연금 정보·로드맵 가정값·배당 목표(Master 시트 2행)
 *   { owner }                                  → { success, settings, stored }
 *   { owner, action: 'save', values: {...} }   → 보낸 항목만 검증 후 저장, { success, settings }
 */
import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSheetId } from '@/lib/config';
import { parsePensionInput, readPensionSettings, writePensionSettings } from '@/lib/pensionSettings';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  try {
    const spreadsheetId = getOwnerSheetId(body.owner);
    if (body.action === 'save') {
      let patch;
      try { patch = parsePensionInput(body.values); }
      catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }); }
      await writePensionSettings(spreadsheetId, patch);
      const r = await readPensionSettings(spreadsheetId);
      return NextResponse.json({ success: true, ...r });
    }
    const r = await readPensionSettings(spreadsheetId);
    return NextResponse.json({ success: true, ...r });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 500 });
  }
}
