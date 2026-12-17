/**
 * ============================================================
 * performanceStore.ts — 일별 평가액 계산·저장(_PerfDaily 탭)
 * ============================================================
 *
 * 일별 평가액은 모든 보유 종목의 전 기간 시세를 받아야 해서 매번 계산하면 느리다.
 * 그래서 하루 한 번 계산해 각 Owner 스프레드시트의 `_PerfDaily` 탭에 저장하고,
 * 화면(/api/performance)은 저장값을 읽는다. 저장값이 오늘(KST) 계산된 것이 아니면
 * 그 자리에서 다시 계산해 저장한다.
 *
 * 시트 구조 (`_PerfDaily` 탭):
 *   A: Key(범위: "accountOwner|account", 빈 값은 전체) | B: Date | C: Value(KRW) | D: Flow(KRW)
 *   E: ComputedAt(ISO, 각 범위의 첫 행에만) | F: MissingPrices | G: Div(그날 받은 현금 배당 KRW)
 *   G열이 없는 옛 저장값은 오늘 계산분이어도 다시 계산한다.
 * ============================================================
 */
import { getSheets, getSheetValues, LEDGER_SHEET_NAME, MASTER_SHEET_NAME } from '@/lib/sheets';
import {
  BreakdownItem, ContribSnapshot, DailyPoint, PriceSeries, FX_TICKERS, buildDailySeries, fetchTickerDaily, fetchYahooDaily,
  filterLedgerRows, kstToday, ledgerColumns, mapLimit, scanLedger,
} from '@/lib/performance';

export const PERF_SHEET = '_PerfDaily';

export type Scope = { accountOwner?: string; account?: string };
export const scopeKey = (s: Scope) => `${s.accountOwner || ''}|${s.account || ''}`;

export type StoredSeries = { key: string; computedAt: string; points: DailyPoint[]; missingPrices: string[] };

/** 저장된 모든 범위의 일별 평가액 */
export async function readPerfStore(spreadsheetId: string): Promise<Record<string, StoredSeries>> {
  const out: Record<string, StoredSeries> = {};
  let data: any[][] = [];
  try { data = await getSheetValues(spreadsheetId, PERF_SHEET); } catch { return out; }
  for (let i = 1; i < data.length; i++) {
    const r = data[i] || [];
    const key = String(r[0] ?? '');
    const date = String(r[1] ?? '');
    if (!date) continue;
    if (!out[key]) out[key] = { key, computedAt: '', points: [], missingPrices: [] };
    if (r[4]) out[key].computedAt = String(r[4]);
    if (r[5]) out[key].missingPrices = String(r[5]).split(',').filter(Boolean);
    out[key].points.push({ date, value: Number(r[2]) || 0, flow: Number(r[3]) || 0, div: Number(r[6]) || 0 });
  }
  Object.values(out).forEach(s => s.points.sort((a, b) => (a.date < b.date ? -1 : 1)));
  // 배당(G열)이 없는 옛 형식이면 오늘 계산분이어도 다시 계산하게 한다
  if (String(data[0]?.[6] ?? '') !== 'Div') Object.values(out).forEach(s => { s.computedAt = ''; });
  return out;
}

/** 범위별 시리즈를 저장(지정한 범위만 교체, 다른 범위는 유지) */
export async function writePerfStore(spreadsheetId: string, series: StoredSeries[]): Promise<void> {
  const existing = await readPerfStore(spreadsheetId);
  series.forEach(s => { existing[s.key] = s; });

  const rows: any[][] = [['Key', 'Date', 'Value', 'Flow', 'ComputedAt', 'MissingPrices', 'Div']];
  Object.values(existing).forEach(s => {
    s.points.forEach((p, i) => rows.push([
      s.key, p.date, p.value, p.flow,
      i === 0 ? s.computedAt : '', i === 0 ? s.missingPrices.join(',') : '', p.div || 0,
    ]));
  });

  // 탭이 없으면 만들고, 행 수가 모자라면 늘린다(새 탭 기본 1,000행)
  const sheets = await getSheets();
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const found = (meta.data.sheets || []).find((s: any) => s.properties?.title === PERF_SHEET);
  const needRows = rows.length + 50;
  if (!found) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: [{ addSheet: { properties: { title: PERF_SHEET, gridProperties: { rowCount: needRows, columnCount: 7 } } } }] },
    });
  } else if ((found.properties?.gridProperties?.rowCount || 0) < needRows) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: [{ updateSheetProperties: {
        properties: { sheetId: found.properties!.sheetId!, gridProperties: { rowCount: needRows } },
        fields: 'gridProperties.rowCount',
      } }] },
    });
  }
  await sheets.spreadsheets.values.clear({ spreadsheetId, range: PERF_SHEET });
  await sheets.spreadsheets.values.update({
    spreadsheetId, range: `${PERF_SHEET}!A1`, valueInputOption: 'RAW', requestBody: { values: rows },
  });
}

/** 저장값이 오늘(KST) 계산된 것인지 */
export function isFresh(s: StoredSeries | undefined): boolean {
  if (!s || !s.computedAt || s.points.length === 0) return false;
  const computedKst = new Date(new Date(s.computedAt).getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  return computedKst === kstToday();
}

/**
 * Owner 원장을 읽어 여러 범위의 일별 평가액을 계산한다.
 * 시세는 Owner 원장 전체 종목 기준으로 한 번만 받아 범위마다 재사용한다.
 */
async function loadInputs(spreadsheetId: string) {
  const [ledger, master] = await Promise.all([
    getSheetValues(spreadsheetId, LEDGER_SHEET_NAME),
    getSheetValues(spreadsheetId, MASTER_SHEET_NAME).catch(() => [] as any[][]),
  ]);
  if (!ledger || ledger.length < 2) return null;

  const cols = ledgerColumns(ledger[0]);
  const allRows = ledger.slice(1);

  const currencyMap: Record<string, string> = {};
  if (master.length > 1) {
    const mh = master[0].map((h: any) => String(h ?? '').trim().toLowerCase());
    const mr = mh.indexOf('region'), mc = mh.indexOf('currency');
    master.slice(1).forEach((r: any[]) => {
      const reg = String(r[mr] ?? '').trim(), cur = String(r[mc] ?? '').trim();
      if (reg && cur) currencyMap[reg] = cur;
    });
  }

  const scan = scanLedger(allRows, cols);
  if (!scan.firstDate) return null;

  // 종목 시세(동시 6건 제한) + 외화 환율
  const tickers = Object.keys(scan.tickers);
  const priceList = await mapLimit(tickers, 6, tk => fetchTickerDaily(tk, scan.firstDate!).catch(() => null));
  const prices: Record<string, PriceSeries> = {};
  const missing: string[] = [];
  tickers.forEach((tk, i) => {
    if (priceList[i]) prices[tk] = priceList[i]!;
    else missing.push(tk);
  });
  const currencies = Array.from(new Set(scan.regions.map(r => currencyMap[r] || 'KRW'))).filter(c => c !== 'KRW');
  const fxList = await Promise.all(currencies.map(c => FX_TICKERS[c] ? fetchYahooDaily(FX_TICKERS[c], scan.firstDate!).catch(() => null) : Promise.resolve(null)));
  const fx: Record<string, PriceSeries> = {};
  currencies.forEach((c, i) => { if (fxList[i]) fx[c] = fxList[i]!; });

  return { cols, allRows, currencyMap, prices, fx, missing };
}

export async function computeSeries(
  spreadsheetId: string, scopes: Scope[],
  contrib?: { dates: string[]; out: Record<string, ContribSnapshot> },   // 첫 범위의 종목별 누적 기여(선택)
): Promise<StoredSeries[]> {
  const inp = await loadInputs(spreadsheetId);
  const computedAt = new Date().toISOString();
  if (!inp) return scopes.map(s => ({ key: scopeKey(s), computedAt, points: [], missingPrices: [] }));
  const { cols, allRows, currencyMap, prices, fx, missing } = inp;
  return scopes.map((scope, si) => {
    const rows = filterLedgerRows(allRows, cols, scope);
    const points = buildDailySeries({ rows, cols, currencyMap, prices, fx,
      ...(contrib && si === 0 ? { contribDates: contrib.dates, contribOut: contrib.out } : {}) });
    const scopeTickers = new Set(Object.keys(scanLedger(rows, cols).tickers));
    return { key: scopeKey(scope), computedAt, points, missingPrices: missing.filter(t => scopeTickers.has(t)) };
  });
}

/** 지정 날짜의 평가 내역(숫자 대조용). 시세를 새로 받아 계산한다. */
export async function computeBreakdown(spreadsheetId: string, scope: Scope, date: string) {
  const inp = await loadInputs(spreadsheetId);
  if (!inp) return { date, items: [] as BreakdownItem[], totalKRW: 0 };
  const items: BreakdownItem[] = [];
  const rows = filterLedgerRows(inp.allRows, inp.cols, scope);
  const end = date < kstToday() ? date : kstToday();
  const pts = buildDailySeries({ rows, cols: inp.cols, currencyMap: inp.currencyMap, prices: inp.prices, fx: inp.fx, endDate: end, breakdownDate: end, breakdownOut: items });
  return { date: end, items, totalKRW: pts.length ? pts[pts.length - 1].value : 0 };
}

/** Ledger의 Account Owner 고유값 */
export async function listAccountOwners(spreadsheetId: string): Promise<string[]> {
  const ledger = await getSheetValues(spreadsheetId, LEDGER_SHEET_NAME);
  if (!ledger || ledger.length < 2) return [];
  const cols = ledgerColumns(ledger[0]);
  if (cols.ao < 0) return [];
  return Array.from(new Set(ledger.slice(1).map(r => String(r[cols.ao] ?? '').trim()).filter(Boolean)));
}
