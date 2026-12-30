/**
 * ============================================================
 * taxBaseStore.ts — 팝업에서 재수집한 과세표준액 저장소
 * ============================================================
 *
 * 운영(Vercel)에서는 public/data/tax_base.json 을 고칠 수 없으므로, 재수집한 값은
 * 공용 시트(GOOGLE_SHEET_ID)의 `_TaxBase` 탭에 둔다. 사용자와 무관한 공개 자료라 한 곳만 쓴다.
 *
 *   A: Ticker | B: Month(YYYYMM) | C: Dividend | D: TaxBase | E: UpdatedAt(ISO)
 *
 * 행은 추가만 하고, 같은 종목·월이 여러 번 있으면 아래쪽(나중) 행을 쓴다.
 * ============================================================
 */
import { getSheets, getSheetValues } from '@/lib/sheets';
import type { TaxBaseMonths } from '@/lib/taxBaseCollect';

const TAB = '_TaxBase';
const HEADER = ['Ticker', 'Month', 'Dividend', 'TaxBase', 'UpdatedAt'];
const CACHE_MS = 60_000;

type Store = Record<string, TaxBaseMonths>;
let cache: { at: number; data: Promise<Store> } | null = null;

function toStore(rows: any[][]): Store {
  const out: Store = {};
  for (const r of rows.slice(1)) {
    const ticker = String(r[0] ?? '').trim().toUpperCase();
    const month = String(r[1] ?? '').trim();
    if (!ticker || !/^\d{6}$/.test(month) || r[2] === '' || r[3] === '' || r[2] == null || r[3] == null) continue;
    const dividend = Number(r[2]), taxBase = Number(r[3]);
    if (!Number.isFinite(dividend) || !Number.isFinite(taxBase)) continue;
    (out[ticker] ||= {})[month] = { dividend, taxBase };
  }
  return out;
}

/** 저장된 값 전체. 배당 건마다 불리므로 1분간 메모리에 둔다. 탭이 없거나 못 읽으면 빈 객체 */
export function readTaxBaseStore(): Promise<Store> {
  const id = process.env.GOOGLE_SHEET_ID;
  if (!id) return Promise.resolve({});
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    cache = { at: Date.now(), data: getSheetValues(id, TAB).then(toStore).catch(() => ({})) };
  }
  return cache.data;
}

/** 새로 생겼거나 값이 바뀐 달만 추가한다 */
export async function saveTaxBase(ticker: string, months: TaxBaseMonths): Promise<void> {
  const id = process.env.GOOGLE_SHEET_ID;
  if (!id) throw new Error('GOOGLE_SHEET_ID가 설정되지 않았습니다.');
  const sheets = await getSheets();

  const meta = await sheets.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties.title' });
  const exists = (meta.data.sheets || []).some(s => s.properties?.title === TAB);
  const saved = exists ? toStore(await getSheetValues(id, TAB))[ticker] || {} : {};
  if (!exists) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: id,
      requestBody: { requests: [{ addSheet: { properties: { title: TAB } } }] },
    });
  }

  const now = new Date().toISOString();
  const rows: any[][] = Object.entries(months)
    .filter(([m, v]) => saved[m]?.dividend !== v.dividend || saved[m]?.taxBase !== v.taxBase)
    .map(([m, v]) => [ticker, m, v.dividend, v.taxBase, now]);
  if (!exists) rows.unshift(HEADER);
  if (rows.length) {
    await sheets.spreadsheets.values.append({
      spreadsheetId: id,
      range: `${TAB}!A:E`,
      valueInputOption: 'RAW',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: rows },
    });
  }
  cache = null;
}
