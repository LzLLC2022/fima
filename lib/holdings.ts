/**
 * ============================================================
 * holdings.ts — 종목 속성(Holdings 시트) 읽기·저장
 * ============================================================
 *
 * Holdings 시트(티커별 1행):
 *   Ticker | Name | AssetClass | StrategyTag | TargetPrice | StopPrice | Memo
 *
 * 시트가 없어도 앱은 기본 분류(assetClass.ts)로 동작한다. 사용자가 저장할 때
 * 처음 만들어진다. 기존 Ledger·Master는 건드리지 않는다.
 * ============================================================
 */
import { getSheets, getSheetValues } from '@/lib/sheets';
import { AssetClass, defaultAssetClass, isAssetClass } from '@/lib/assetClass';

export const HOLDINGS_SHEET = 'Holdings';
const HEADERS = ['Ticker', 'Name', 'AssetClass', 'StrategyTag', 'TargetPrice', 'StopPrice', 'Memo'];

export type HoldingAttr = {
  ticker: string; name: string; assetClass: AssetClass | ''; strategyTag: string;
  targetPrice: number | null; stopPrice: number | null; memo: string;
};

const normTicker = (t: any) => String(t ?? '').trim().toUpperCase().replace(/\.(KS|KQ)$/, '');

/** 시트의 종목 속성(티커 → 속성). 시트가 없으면 빈 맵 */
export async function readHoldings(spreadsheetId: string): Promise<Record<string, HoldingAttr>> {
  const out: Record<string, HoldingAttr> = {};
  let data: any[][] = [];
  try { data = await getSheetValues(spreadsheetId, HOLDINGS_SHEET); } catch { return out; }
  if (data.length < 2) return out;
  const h = data[0].map((x: any) => String(x ?? '').trim().toLowerCase());
  const c = (n: string) => h.indexOf(n.toLowerCase());
  const iT = c('Ticker'), iN = c('Name'), iA = c('AssetClass'), iS = c('StrategyTag'), iP = c('TargetPrice'), iX = c('StopPrice'), iM = c('Memo');
  const num = (v: any) => { const n = Number(String(v ?? '').replace(/,/g, '')); return v !== '' && v != null && Number.isFinite(n) && n > 0 ? n : null; };
  for (const r of data.slice(1)) {
    const ticker = normTicker(iT >= 0 ? r[iT] : '');
    if (!ticker) continue;
    const ac = String(iA >= 0 ? r[iA] ?? '' : '').trim();
    out[ticker] = {
      ticker,
      name: String(iN >= 0 ? r[iN] ?? '' : '').trim(),
      assetClass: isAssetClass(ac) ? ac : '',
      strategyTag: String(iS >= 0 ? r[iS] ?? '' : '').trim(),
      targetPrice: iP >= 0 ? num(r[iP]) : null,
      stopPrice: iX >= 0 ? num(r[iX]) : null,
      memo: String(iM >= 0 ? r[iM] ?? '' : '').trim(),
    };
  }
  return out;
}

/** 종목의 자산군: 시트 값 우선, 없으면 기본 분류 */
export function resolveAssetClass(attrs: Record<string, HoldingAttr>, o: { ticker: string; name?: string; assetType?: string }): { assetClass: AssetClass; isDefault: boolean } {
  const a = attrs[normTicker(o.ticker)];
  if (a && a.assetClass) return { assetClass: a.assetClass, isDefault: false };
  return { assetClass: defaultAssetClass(o), isDefault: true };
}

/**
 * 종목 속성 저장(전달한 티커만 갱신·추가, 다른 행은 유지). 시트가 없으면 만든다.
 */
export async function writeHoldings(spreadsheetId: string, items: HoldingAttr[]): Promise<void> {
  const existing = await readHoldings(spreadsheetId);
  for (const it of items) {
    const t = normTicker(it.ticker);
    if (!t) continue;
    existing[t] = { ...it, ticker: t };
  }
  const rows: any[][] = [HEADERS];
  Object.values(existing)
    .sort((a, b) => a.ticker.localeCompare(b.ticker))
    .forEach(a => rows.push([a.ticker, a.name, a.assetClass, a.strategyTag, a.targetPrice ?? '', a.stopPrice ?? '', a.memo]));

  const sheets = await getSheets();
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const found = (meta.data.sheets || []).some((s: any) => s.properties?.title === HOLDINGS_SHEET);
  if (!found) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: [{ addSheet: { properties: { title: HOLDINGS_SHEET } } }] },
    });
  }
  await sheets.spreadsheets.values.clear({ spreadsheetId, range: HOLDINGS_SHEET });
  await sheets.spreadsheets.values.update({
    spreadsheetId, range: `${HOLDINGS_SHEET}!A1`, valueInputOption: 'RAW', requestBody: { values: rows },
  });
}
