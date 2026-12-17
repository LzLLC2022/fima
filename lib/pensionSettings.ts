/**
 * ============================================================
 * pensionSettings.ts — 연금 정보·로드맵 가정값·배당 목표(Master 시트 2행)
 * ============================================================
 *
 * 점검 알림 기준값(alertSettings)과 같은 방식: Master 시트 맨 뒤에 열을 추가하고 2행에 값을 둔다.
 * 어느 기기에서 접속해도 같은 값을 쓰도록 브라우저(localStorage) 대신 여기에 저장한다.
 * 저장은 보낸 항목만 고친다(연금 정보 창과 가정값 입력칸이 서로 값을 덮어쓰지 않게).
 *
 *   NpsStartYear / NpsStartMonth   국민연금 수령 시작 연·월
 *   NpsMonthlyAmt                  국민연금 예상 월 수령액(원)
 *   NpsInflationPct                국민연금 물가 연동률(%/년)
 *   PensionTargetMonthly           연금계좌 월 목표(원)
 *   PensionDivGrowthPct            로드맵: 배당 성장률(%/년, 음수 가능)
 *   PensionAnnualContrib           로드맵: 연간 추가 납입(원)
 *   PensionWithdrawYear            로드맵: 인출 시작 연도
 *   PensionInflationPct            로드맵: 현재 가치 환산 물가상승률(%)
 *   DivTargetMonthly               배당 탭: 목표 월 현금흐름(원)
 * ============================================================
 */
import { getSheets, getSheetValues, MASTER_SHEET_NAME } from '@/lib/sheets';

export type PensionSettings = {
  npsStartYear: number | null; npsStartMonth: number | null; npsMonthlyAmt: number | null; npsInflationPct: number | null;
  pensionTargetMonthly: number | null;
  divGrowthPct: number | null; annualContrib: number | null; withdrawYear: number | null; inflationPct: number | null;
  divTargetMonthly: number | null;
};

const COLS: { key: keyof PensionSettings; header: string; label: string; min: number; max: number; int?: boolean }[] = [
  { key: 'npsStartYear', header: 'NpsStartYear', label: '국민연금 시작 연도', min: 1990, max: 2200, int: true },
  { key: 'npsStartMonth', header: 'NpsStartMonth', label: '국민연금 시작 월', min: 1, max: 12, int: true },
  { key: 'npsMonthlyAmt', header: 'NpsMonthlyAmt', label: '국민연금 월 수령액', min: 0, max: 1e10, int: true },
  { key: 'npsInflationPct', header: 'NpsInflationPct', label: '국민연금 물가 연동률', min: 0, max: 20 },
  { key: 'pensionTargetMonthly', header: 'PensionTargetMonthly', label: '연금계좌 월 목표', min: 0, max: 1e10, int: true },
  { key: 'divGrowthPct', header: 'PensionDivGrowthPct', label: '배당 성장률', min: -50, max: 50 },
  { key: 'annualContrib', header: 'PensionAnnualContrib', label: '연간 추가 납입', min: 0, max: 1e11, int: true },
  { key: 'withdrawYear', header: 'PensionWithdrawYear', label: '인출 시작 연도', min: 1990, max: 2200, int: true },
  { key: 'inflationPct', header: 'PensionInflationPct', label: '물가상승률', min: 0, max: 30 },
  { key: 'divTargetMonthly', header: 'DivTargetMonthly', label: '목표 월 현금흐름', min: 0, max: 1e11, int: true },
];

export const EMPTY_PENSION_SETTINGS: PensionSettings = Object.fromEntries(COLS.map(c => [c.key, null])) as PensionSettings;

function colToLetter(idx: number): string {
  let s = ''; idx++;
  while (idx > 0) { s = String.fromCharCode(65 + ((idx - 1) % 26)) + s; idx = Math.floor((idx - 1) / 26); }
  return s;
}
const toNum = (v: any): number | null => {
  const s = String(v ?? '').replace(/[,%\s원]/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** 저장된 값(없으면 null)과, 한 항목이라도 저장돼 있는지 */
export async function readPensionSettings(spreadsheetId: string): Promise<{ settings: PensionSettings; stored: boolean }> {
  const out: PensionSettings = { ...EMPTY_PENSION_SETTINGS };
  let data: any[][] = [];
  try { data = await getSheetValues(spreadsheetId, MASTER_SHEET_NAME); } catch { return { settings: out, stored: false }; }
  const h = (data[0] || []).map((x: any) => String(x ?? '').trim().toLowerCase());
  let stored = false;
  for (const c of COLS) {
    const i = h.indexOf(c.header.toLowerCase());
    if (i < 0) continue;
    const v = toNum(data[1]?.[i]);
    if (v === null) continue;
    out[c.key] = v; stored = true;
  }
  return { settings: out, stored };
}

/** 요청의 values 중 알려진 항목만 검증. null·''은 '비움' */
export function parsePensionInput(values: any): Partial<PensionSettings> {
  const out: Partial<PensionSettings> = {};
  if (!values || typeof values !== 'object') return out;
  for (const c of COLS) {
    if (!(c.key in values)) continue;
    const raw = values[c.key];
    if (raw === null || raw === undefined || String(raw).trim() === '') { out[c.key] = null; continue; }
    const n = toNum(raw);
    if (n === null || n < c.min || n > c.max) throw new Error(`${c.label} 값이 올바르지 않습니다.`);
    out[c.key] = c.int ? Math.round(n) : Math.round(n * 100) / 100;
  }
  return out;
}

/** 보낸 항목만 저장(없는 열은 맨 뒤에 추가) */
export async function writePensionSettings(spreadsheetId: string, patch: Partial<PensionSettings>): Promise<void> {
  const keys = COLS.filter(c => c.key in patch);
  if (!keys.length) return;
  const data = await getSheetValues(spreadsheetId, MASTER_SHEET_NAME);
  if (!data || data.length < 1) throw new Error('Master 시트를 읽을 수 없습니다.');
  const lower = (data[0] || []).map((x: any) => String(x ?? '').trim().toLowerCase());
  let next = lower.length;
  const updates: { range: string; values: any[][] }[] = [];
  for (const c of keys) {
    let i = lower.indexOf(c.header.toLowerCase());
    if (i < 0) {
      i = next++;
      updates.push({ range: `${MASTER_SHEET_NAME}!${colToLetter(i)}1`, values: [[c.header]] });
    }
    const v = patch[c.key];
    updates.push({ range: `${MASTER_SHEET_NAME}!${colToLetter(i)}2`, values: [[v === null || v === undefined ? '' : v]] });
  }
  const sheets = await getSheets();
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: 'RAW', data: updates } });
}
