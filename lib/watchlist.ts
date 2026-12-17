/**
 * ============================================================
 * watchlist.ts — 관심종목(Favorate 시트) 읽기와 매수 희망가·메모 저장
 * ============================================================
 *
 * Favorate 시트: Group | Region | Ticker | BuyPrice | Memo
 *   BuyPrice·Memo 열은 처음 저장할 때 헤더 맨 뒤에 추가된다(기존 열은 그대로).
 * ============================================================
 */
import { getSheets, getSheetValues } from '@/lib/sheets';

export const WATCHLIST_SHEET_NAME = 'Favorate';

export type FavRow = {
  row: number;          // 시트 행 번호(1부터, 헤더=1)
  group: string; region: string; ticker: string;
  buyPrice: number | null; memo: string;
};

function colToLetter(idx: number): string {
  let s = ''; idx++;
  while (idx > 0) { s = String.fromCharCode(65 + ((idx - 1) % 26)) + s; idx = Math.floor((idx - 1) / 26); }
  return s;
}

const num = (v: any): number | null => {
  const s = String(v ?? '').replace(/,/g, '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function parseFavorites(data: any[][]): FavRow[] {
  if (!data || data.length < 2) return [];
  const h = data[0].map((x: any) => String(x ?? '').trim().toLowerCase());
  const iG = h.indexOf('group'), iR = h.indexOf('region'), iT = h.indexOf('ticker'), iB = h.indexOf('buyprice'), iM = h.indexOf('memo');
  if (iT < 0) return [];
  return data.slice(1).map((r, i) => ({
    row: i + 2,
    group: iG >= 0 ? String(r[iG] ?? '').trim() : '',
    region: iR >= 0 ? String(r[iR] ?? '').trim() : '',
    ticker: String(r[iT] ?? '').trim().toUpperCase(),
    buyPrice: iB >= 0 ? num(r[iB]) : null,
    memo: iM >= 0 ? String(r[iM] ?? '').trim() : '',
  })).filter(x => x.ticker);
}

export async function readFavorites(spreadsheetId: string): Promise<FavRow[]> {
  try { return parseFavorites(await getSheetValues(spreadsheetId, WATCHLIST_SHEET_NAME)); }
  catch { return []; }
}

/** 티커별 매수 희망가(여러 그룹에 있으면 가장 높은 값) */
export function buyPriceByTicker(favs: FavRow[]): Map<string, { buyPrice: number; region: string }> {
  const m = new Map<string, { buyPrice: number; region: string }>();
  favs.forEach(f => {
    if (!f.buyPrice) return;
    const cur = m.get(f.ticker);
    if (!cur || f.buyPrice > cur.buyPrice) m.set(f.ticker, { buyPrice: f.buyPrice, region: f.region });
  });
  return m;
}

/**
 * 매수 희망가·메모 갱신. (ticker, group)이 같은 행을 바꾼다. 열이 없으면 헤더 뒤에 만든다.
 * buyPrice: null이면 빈칸으로 지운다.
 */
export async function updateFavoriteAttrs(
  spreadsheetId: string,
  updates: { ticker: string; group: string; buyPrice: number | null; memo: string }[],
): Promise<number> {
  const data = await getSheetValues(spreadsheetId, WATCHLIST_SHEET_NAME);
  if (!data || data.length < 1) throw new Error('Favorate 시트를 읽을 수 없습니다.');
  const header = (data[0] || []).map((x: any) => String(x ?? '').trim());
  const lower = header.map(x => x.toLowerCase());
  let next = header.length;
  const writes: { range: string; values: any[][] }[] = [];
  let iB = lower.indexOf('buyprice');
  if (iB < 0) { iB = next++; writes.push({ range: `${WATCHLIST_SHEET_NAME}!${colToLetter(iB)}1`, values: [['BuyPrice']] }); }
  let iM = lower.indexOf('memo');
  if (iM < 0) { iM = next++; writes.push({ range: `${WATCHLIST_SHEET_NAME}!${colToLetter(iM)}1`, values: [['Memo']] }); }

  const favs = parseFavorites(data);
  let changed = 0;
  for (const u of updates) {
    const t = String(u.ticker || '').trim().toUpperCase();
    const g = String(u.group ?? '').trim();
    favs.filter(f => f.ticker === t && f.group === g).forEach(f => {
      writes.push({ range: `${WATCHLIST_SHEET_NAME}!${colToLetter(iB)}${f.row}`, values: [[u.buyPrice ?? '']] });
      writes.push({ range: `${WATCHLIST_SHEET_NAME}!${colToLetter(iM)}${f.row}`, values: [[u.memo ?? '']] });
      changed++;
    });
  }
  if (!changed) return 0;
  const sheets = await getSheets();
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: 'RAW', data: writes } });
  return changed;
}
