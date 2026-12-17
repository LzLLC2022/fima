/**
 * POST /api/alert-settings — 점검 알림 기준값(Master 시트 2행)
 *   { owner }                      → { success, settings, defaults }
 *   { owner, action: 'save', ... } → 검증 후 저장
 */
import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSheetId } from '@/lib/config';
import { DEFAULT_ALERT_SETTINGS, parseAlertSettingsInput, readAlertSettings, writeAlertSettings } from '@/lib/alertSettings';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  try {
    const spreadsheetId = getOwnerSheetId(body.owner);
    if (body.action === 'save') {
      let s;
      try { s = parseAlertSettingsInput(body); }
      catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }); }
      await writeAlertSettings(spreadsheetId, s);
      return NextResponse.json({ success: true, settings: s });
    }
    const settings = await readAlertSettings(spreadsheetId);
    return NextResponse.json({ success: true, settings, defaults: DEFAULT_ALERT_SETTINGS });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 500 });
  }
}
