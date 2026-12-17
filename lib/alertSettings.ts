/**
 * ============================================================
 * alertSettings.ts — 점검 알림 기준값(Master 시트 2행)
 * ============================================================
 *
 * 텔레그램 설정과 같은 방식으로 Master 시트 맨 뒤에 열을 추가하고 2행에 값을 둔다.
 * 기존 Master 목록 열은 건드리지 않는다. 비어 있으면 기본값을 쓴다.
 *
 *   TargetCashPct    현금 목표 비중(%). 비우면 목표 없음 → CashMaxPct 초과 시 알림
 *   CashBandPct      현금 목표 허용 범위(±%p)            기본 10
 *   CashMaxPct       목표가 없을 때 현금 과다 기준(%)     기본 25
 *   ConcentrationPct 단일 종목 집중 기준(%)              기본 20
 *   DriftBandPct     목표비중 이탈 허용 범위(±%p)         기본 5
 * ============================================================
 */
import { getSheets, getSheetValues, MASTER_SHEET_NAME } from '@/lib/sheets';

export type AlertSettings = {
  targetCashPct: number | null;
  cashBandPct: number;
  cashMaxPct: number;
  concentrationPct: number;
  driftBandPct: number;
};

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  targetCashPct: null, cashBandPct: 10, cashMaxPct: 25, concentrationPct: 20, driftBandPct: 5,
};

const COLS: { key: keyof AlertSettings; header: string }[] = [
  { key: 'targetCashPct', header: 'TargetCashPct' },
  { key: 'cashBandPct', header: 'CashBandPct' },
  { key: 'cashMaxPct', header: 'CashMaxPct' },
  { key: 'concentrationPct', header: 'ConcentrationPct' },
  { key: 'driftBandPct', header: 'DriftBandPct' },
];

function colToLetter(idx: number): string {
  let s = ''; idx++;
  while (idx > 0) { s = String.fromCharCode(65 + ((idx - 1) % 26)) + s; idx = Math.floor((idx - 1) / 26); }
  return s;
}

const parsePct = (v: any): number | null => {
  const s = String(v ?? '').trim().replace('%', '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
};

export async function readAlertSettings(spreadsheetId: string): Promise<AlertSettings> {
  const out: AlertSettings = { ...DEFAULT_ALERT_SETTINGS };
  let data: any[][] = [];
  try { data = await getSheetValues(spreadsheetId, MASTER_SHEET_NAME); } catch { return out; }
  const h = (data[0] || []).map((x: any) => String(x ?? '').trim().toLowerCase());
  for (const c of COLS) {
    const i = h.indexOf(c.header.toLowerCase());
    if (i < 0) continue;
    const v = parsePct(data[1]?.[i]);
    if (v === null) continue;
    (out as any)[c.key] = v;
  }
  return out;
}

/** 값 검증 후 저장. targetCashPct는 null이면 빈칸(목표 없음) */
export async function writeAlertSettings(spreadsheetId: string, s: AlertSettings): Promise<void> {
  const data = await getSheetValues(spreadsheetId, MASTER_SHEET_NAME);
  if (!data || data.length < 1) throw new Error('Master 시트를 읽을 수 없습니다.');
  const header = (data[0] || []).map((x: any) => String(x ?? '').trim());
  const lower = header.map((x: string) => x.toLowerCase());
  let next = header.length;
  const updates: { range: string; values: any[][] }[] = [];
  for (const c of COLS) {
    let i = lower.indexOf(c.header.toLowerCase());
    if (i < 0) {
      i = next++;
      updates.push({ range: `${MASTER_SHEET_NAME}!${colToLetter(i)}1`, values: [[c.header]] });
    }
    const v = s[c.key];
    updates.push({ range: `${MASTER_SHEET_NAME}!${colToLetter(i)}2`, values: [[v === null || v === undefined ? '' : v]] });
  }
  const sheets = await getSheets();
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: { valueInputOption: 'RAW', data: updates },
  });
}

/** 요청 바디 → 검증된 설정 (잘못된 값은 오류) */
export function parseAlertSettingsInput(body: any): AlertSettings {
  const req = (v: any, label: string, min: number, max: number): number => {
    const n = Number(String(v ?? '').replace('%', ''));
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label}은(는) ${min}~${max} 사이 숫자여야 합니다.`);
    return Math.round(n * 10) / 10;
  };
  const tc = String(body?.targetCashPct ?? '').trim();
  return {
    targetCashPct: tc === '' ? null : req(tc, '현금 목표 비중', 0, 100),
    cashBandPct: req(body?.cashBandPct, '현금 허용 범위', 1, 50),
    cashMaxPct: req(body?.cashMaxPct, '현금 과다 기준', 1, 100),
    concentrationPct: req(body?.concentrationPct, '단일 종목 집중 기준', 1, 100),
    driftBandPct: req(body?.driftBandPct, '목표비중 이탈 범위', 1, 50),
  };
}
