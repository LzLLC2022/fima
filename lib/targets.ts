/**
 * ============================================================
 * targets.ts — 리밸런싱 자산군 목표(Targets 시트)
 * ============================================================
 *
 * Targets 시트(계좌·지역·자산군별 1행):
 *   Account | Region | AssetClass | TargetPct | BandPct
 *
 * 리밸런싱은 계좌·지역 단위로 계산하므로 목표도 그 단위로 둔다.
 * 종목별 목표비중은 지금처럼 Rebalancing 시트에 둔다(종목 목표 = 2단계).
 * 시트가 없으면 처음 저장할 때 만든다. 다른 계좌·지역의 행은 건드리지 않는다.
 * ============================================================
 */
import { getSheets, getSheetValues } from '@/lib/sheets';
import { ASSET_CLASSES, AssetClass, isAssetClass } from '@/lib/assetClass';

export const TARGETS_SHEET = 'Targets';
const HEADERS = ['Account', 'Region', 'AssetClass', 'TargetPct', 'BandPct'];
export const DEFAULT_BAND_PCT = 5;

export type ClassTarget = { targetPct: number | null; bandPct: number };
export type ClassTargets = Record<AssetClass, ClassTarget>;

type Row = { account: string; region: string; assetClass: AssetClass; targetPct: number | null; bandPct: number };

const numOrNull = (v: any): number | null => {
  const s = String(v ?? '').replace(/[%,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

export function emptyTargets(): ClassTargets {
  const o = {} as ClassTargets;
  for (const c of ASSET_CLASSES) o[c] = { targetPct: null, bandPct: DEFAULT_BAND_PCT };
  return o;
}

async function readRows(spreadsheetId: string): Promise<Row[]> {
  let data: any[][] = [];
  try { data = await getSheetValues(spreadsheetId, TARGETS_SHEET); } catch { return []; }
  if (data.length < 2) return [];
  const h = data[0].map((x: any) => String(x ?? '').trim().toLowerCase());
  const c = (n: string) => h.indexOf(n.toLowerCase());
  const iA = c('Account'), iR = c('Region'), iC = c('AssetClass'), iT = c('TargetPct'), iB = c('BandPct');
  const out: Row[] = [];
  for (const r of data.slice(1)) {
    const ac = String(iC >= 0 ? r[iC] ?? '' : '').trim();
    if (!isAssetClass(ac)) continue;
    const band = numOrNull(iB >= 0 ? r[iB] : '');
    out.push({
      account: String(iA >= 0 ? r[iA] ?? '' : '').trim(),
      region: String(iR >= 0 ? r[iR] ?? '' : '').trim().toUpperCase(),
      assetClass: ac,
      targetPct: numOrNull(iT >= 0 ? r[iT] : ''),
      bandPct: band !== null && band > 0 ? band : DEFAULT_BAND_PCT,
    });
  }
  return out;
}

/** Targets 시트 전체 행(알림에서 계좌·지역별 현금 목표를 찾을 때) */
export async function readAllTargetRows(spreadsheetId: string): Promise<Row[]> { return readRows(spreadsheetId); }

/** 계좌·지역의 자산군 목표(없는 자산군은 목표 없음·기본 밴드) */
export async function readTargets(spreadsheetId: string, account: string, region: string): Promise<{ targets: ClassTargets; stored: boolean }> {
  const t = emptyTargets();
  const rows = (await readRows(spreadsheetId)).filter(r => r.account === account && r.region === region.toUpperCase());
  rows.forEach(r => { t[r.assetClass] = { targetPct: r.targetPct, bandPct: r.bandPct }; });
  return { targets: t, stored: rows.length > 0 };
}

/** 입력 검증: 목표 0~100(빈칸=목표 없음), 밴드 0.5~50, 목표 합계 100 초과 불가 */
export function parseTargetsInput(body: any): ClassTargets {
  const t = emptyTargets();
  const src = body && typeof body === 'object' ? body : {};
  let sum = 0;
  for (const c of ASSET_CLASSES) {
    const v = src[c] || {};
    const tp = numOrNull(v.targetPct);
    if (tp !== null && (tp < 0 || tp > 100)) throw new Error(`${c} 목표비중은 0~100 사이여야 합니다.`);
    const bp = numOrNull(v.bandPct);
    if (bp !== null && (bp < 0.5 || bp > 50)) throw new Error(`${c} 허용 범위는 0.5~50%p 사이여야 합니다.`);
    t[c] = { targetPct: tp === null ? null : Math.round(tp * 100) / 100, bandPct: bp === null ? DEFAULT_BAND_PCT : Math.round(bp * 10) / 10 };
    sum += tp || 0;
  }
  if (sum > 100.05) throw new Error(`자산군 목표 합계가 ${Math.round(sum * 100) / 100}%로 100%를 넘습니다.`);
  return t;
}

/** 계좌·지역의 목표를 통째로 바꿔 저장(다른 계좌·지역 행은 유지) */
export async function writeTargets(spreadsheetId: string, account: string, region: string, t: ClassTargets): Promise<void> {
  const reg = region.toUpperCase();
  const keep = (await readRows(spreadsheetId)).filter(r => !(r.account === account && r.region === reg));
  for (const c of ASSET_CLASSES) {
    if (t[c].targetPct === null && t[c].bandPct === DEFAULT_BAND_PCT) continue;
    keep.push({ account, region: reg, assetClass: c, targetPct: t[c].targetPct, bandPct: t[c].bandPct });
  }
  const order = (c: AssetClass) => ASSET_CLASSES.indexOf(c);
  keep.sort((a, b) => a.account.localeCompare(b.account) || a.region.localeCompare(b.region) || order(a.assetClass) - order(b.assetClass));
  const rows: any[][] = [HEADERS, ...keep.map(r => [r.account, r.region, r.assetClass, r.targetPct ?? '', r.bandPct])];

  const sheets = await getSheets();
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const found = (meta.data.sheets || []).some((s: any) => s.properties?.title === TARGETS_SHEET);
  if (!found) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title: TARGETS_SHEET } } }] } });
  }
  await sheets.spreadsheets.values.clear({ spreadsheetId, range: TARGETS_SHEET });
  await sheets.spreadsheets.values.update({ spreadsheetId, range: `${TARGETS_SHEET}!A1`, valueInputOption: 'RAW', requestBody: { values: rows } });
}
