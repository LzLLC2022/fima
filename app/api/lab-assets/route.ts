import { NextRequest, NextResponse } from 'next/server';
import { getSheets, getSheetValues, bulkDeleteRows, deleteRow } from '@/lib/sheets';
import { getOwnerSheetId, LAB_ASSETS_SHEET_NAME } from '@/lib/config';

const LAB_ASSETS_HEADERS = [
  'Account Owner',
  'Category',
  'Name',
  'PurchaseDate',
  'PurchaseAmount',
  'CurrentAmount',
  'UpdatedAt',
];

export interface RealEstateItem {
  id: number;
  sheetRow?: number;
  type: string;
  date: string;
  inv: number;
  mkt: number;
}

export interface LabAssetsData {
  realEstates: RealEstateItem[];
  finAsset: number;
  otherAsset: number;
  liabMort: number;
  liabCred: number;
  liabOther: number;
  updatedAt?: string;
}

function emptyLabAssets(): LabAssetsData {
  return {
    realEstates: [],
    finAsset: 0,
    otherAsset: 0,
    liabMort: 0,
    liabCred: 0,
    liabOther: 0,
  };
}

function parseNum(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const cleaned = String(v ?? '').replace(/,/g, '').trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

async function sheetTabExists(spreadsheetId: string, sheetName: string): Promise<boolean> {
  const sheets = await getSheets();
  const res = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets.properties.title',
  });
  return (res.data.sheets || []).some(s => s.properties?.title === sheetName);
}

interface ColIndices {
  headers: string[];
  aoIdx: number;
  catIdx: number;
  nameIdx: number;
  dateIdx: number;
  purAmtIdx: number;
  curAmtIdx: number;
  updIdx: number;
}

function resolveColIndices(headerRow: unknown[]): ColIndices {
  const headers = headerRow.map(h => String(h ?? '').trim());
  const lower = headers.map(h => h.toLowerCase());
  const find = (candidates: string[], fallback: number) => {
    const idx = lower.findIndex(h => candidates.includes(h));
    return idx >= 0 ? idx : fallback;
  };
  return {
    headers: headers.length >= LAB_ASSETS_HEADERS.length ? headers : [...LAB_ASSETS_HEADERS],
    aoIdx:     find(['account owner', 'accountowner', 'owner'], 0),
    catIdx:    find(['category', '분류'], 1),
    nameIdx:   find(['name', '구분', '항목'], 2),
    dateIdx:   find(['purchasedate', 'purchase date', 'date', '매입시기'], 3),
    purAmtIdx: find(['purchaseamount', 'purchase amount', 'inv', '매입가격'], 4),
    curAmtIdx: find(['currentamount', 'current amount', 'mkt', '현재가격', '금액'], 5),
    updIdx:    find(['updatedat', 'updated at'], 6),
  };
}

function parseLabAssetsFromRows(rows: unknown[][], targetAo: string): {
  data: LabAssetsData;
  matchingRowNumbers: number[];
} {
  if (!rows || rows.length < 2) {
    return { data: emptyLabAssets(), matchingRowNumbers: [] };
  }

  const cols = resolveColIndices(rows[0]);
  const result = emptyLabAssets();
  const matchingRowNumbers: number[] = [];
  let latestUpd = '';

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const rowAo = String(r[cols.aoIdx] ?? '').trim();
    if (rowAo !== targetAo) continue;

    const sheetRow = i + 1;
    matchingRowNumbers.push(sheetRow);

    const cat    = String(r[cols.catIdx] ?? '').trim();
    const name   = String(r[cols.nameIdx] ?? '').trim();
    const date   = String(r[cols.dateIdx] ?? '').trim();
    const purAmt = parseNum(r[cols.purAmtIdx]);
    const curAmt = parseNum(r[cols.curAmtIdx]);
    const upd    = String(r[cols.updIdx] ?? '').trim();
    if (upd && (!latestUpd || upd > latestUpd)) latestUpd = upd;

    if (cat === '부동산') {
      result.realEstates.push({
        id: sheetRow,
        sheetRow,
        type: name,
        date,
        inv: purAmt,
        mkt: curAmt,
      });
    } else if (cat === '기타자산') {
      const amt = curAmt || purAmt;
      if (name === '금융자산') result.finAsset += amt;
      else result.otherAsset += amt;
    } else if (cat === '부채') {
      const amt = curAmt || purAmt;
      if (name === '담보대출') result.liabMort += amt;
      else if (name === '신용대출') result.liabCred += amt;
      else result.liabOther += amt;
    }
  }

  if (latestUpd) result.updatedAt = latestUpd;
  return { data: result, matchingRowNumbers };
}

/**
 * GET /api/lab-assets?owner=Lz&accountOwner=Lz
 * 관리 스프레드시트의 LabAssets 시트에서 해당 Account Owner의 자산 및 부채 정보를 조회합니다.
 */
export async function GET(req: NextRequest) {
  try {
    const owner = String(req.nextUrl.searchParams.get('owner') || '').trim();
    const rawAo = String(req.nextUrl.searchParams.get('accountOwner') || '').trim();
    if (!owner) {
      return NextResponse.json({ success: false, error: 'owner 파라미터가 필요합니다.' }, { status: 400 });
    }

    const spreadsheetId = getOwnerSheetId(owner);
    const targetAo = rawAo || owner;

    const exists = await sheetTabExists(spreadsheetId, LAB_ASSETS_SHEET_NAME);
    if (!exists) {
      return NextResponse.json({
        success: true,
        exists: false,
        data: emptyLabAssets(),
      });
    }

    const rows = await getSheetValues(spreadsheetId, LAB_ASSETS_SHEET_NAME);
    const { data } = parseLabAssetsFromRows(rows, targetAo);

    return NextResponse.json({
      success: true,
      exists: true,
      data,
    });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message || '조회 실패' }, { status: 500 });
  }
}

/**
 * POST /api/lab-assets
 * Body: { owner, accountOwner?, data: LabAssetsData }
 * 관리 스프레드시트의 LabAssets 시트에 해당 Account Owner의 자산 및 부채 정보를 저장(추가/수정)합니다.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({} as any));
    const owner = String(body?.owner || '').trim();
    const rawAo = String(body?.accountOwner || '').trim();
    if (!owner) {
      return NextResponse.json({ success: false, error: 'owner가 필요합니다.' }, { status: 400 });
    }

    const spreadsheetId = getOwnerSheetId(owner);
    const targetAo = rawAo || owner;
    const input = (body?.data || {}) as Partial<LabAssetsData>;

    const sheets = await getSheets();
    const exists = await sheetTabExists(spreadsheetId, LAB_ASSETS_SHEET_NAME);

    let rows: unknown[][] = [];
    if (!exists) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
          requests: [{ addSheet: { properties: { title: LAB_ASSETS_SHEET_NAME } } }],
        },
      });
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${LAB_ASSETS_SHEET_NAME}!A1`,
        valueInputOption: 'RAW',
        requestBody: { values: [LAB_ASSETS_HEADERS] },
      });
      rows = [LAB_ASSETS_HEADERS];
    } else {
      rows = await getSheetValues(spreadsheetId, LAB_ASSETS_SHEET_NAME);
      if (!rows || rows.length === 0) {
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${LAB_ASSETS_SHEET_NAME}!A1`,
          valueInputOption: 'RAW',
          requestBody: { values: [LAB_ASSETS_HEADERS] },
        });
        rows = [LAB_ASSETS_HEADERS];
      }
    }

    const cols = resolveColIndices(rows[0]);
    const { matchingRowNumbers } = parseLabAssetsFromRows(rows, targetAo);

    // 기존 Account Owner 행 삭제 (다른 Account Owner 행은 보존)
    if (matchingRowNumbers.length > 0) {
      await bulkDeleteRows(spreadsheetId, LAB_ASSETS_SHEET_NAME, matchingRowNumbers);
    }

    const now = new Date().toISOString();
    const rowLen = Math.max(cols.headers.length, LAB_ASSETS_HEADERS.length);
    const buildRow = (
      category: string,
      name: string,
      purchaseDate: string,
      purchaseAmount: number,
      currentAmount: number,
    ): unknown[] => {
      const row = new Array(rowLen).fill('');
      row[cols.aoIdx]     = targetAo;
      row[cols.catIdx]    = category;
      row[cols.nameIdx]   = name;
      row[cols.dateIdx]   = purchaseDate;
      row[cols.purAmtIdx] = purchaseAmount;
      row[cols.curAmtIdx] = currentAmount;
      row[cols.updIdx]    = now;
      return row;
    };

    const newRows: unknown[][] = [];
    const realEstates = Array.isArray(input.realEstates) ? input.realEstates : [];
    for (const item of realEstates) {
      const type = String(item?.type ?? '').trim();
      const date = String(item?.date ?? '').trim();
      const inv  = parseNum(item?.inv);
      const mkt  = parseNum(item?.mkt);
      if (type || date || inv > 0 || mkt > 0) {
        newRows.push(buildRow('부동산', type, date, inv, mkt));
      }
    }

    const finAsset   = parseNum(input.finAsset);
    const otherAsset = parseNum(input.otherAsset);
    const liabMort   = parseNum(input.liabMort);
    const liabCred   = parseNum(input.liabCred);
    const liabOther  = parseNum(input.liabOther);

    if (finAsset > 0)   newRows.push(buildRow('기타자산', '금융자산', '', finAsset, finAsset));
    if (otherAsset > 0) newRows.push(buildRow('기타자산', '기타자산', '', otherAsset, otherAsset));
    if (liabMort > 0)   newRows.push(buildRow('부채', '담보대출', '', liabMort, liabMort));
    if (liabCred > 0)   newRows.push(buildRow('부채', '신용대출', '', liabCred, liabCred));
    if (liabOther > 0)  newRows.push(buildRow('부채', '기타대출', '', liabOther, liabOther));

    if (newRows.length > 0) {
      await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: `${LAB_ASSETS_SHEET_NAME}!A:A`,
        valueInputOption: 'RAW',
        insertDataOption: 'INSERT_ROWS',
        requestBody: { values: newRows },
      });
    }

    // 저장된 최신 상태 다시 읽어 반환 (정확한 sheetRow 반영)
    const latestRows = await getSheetValues(spreadsheetId, LAB_ASSETS_SHEET_NAME);
    const { data: savedData } = parseLabAssetsFromRows(latestRows, targetAo);

    return NextResponse.json({
      success: true,
      exists: true,
      savedRows: newRows.length,
      deletedRows: matchingRowNumbers.length,
      data: savedData,
    });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message || '저장 실패' }, { status: 500 });
  }
}

/**
 * DELETE /api/lab-assets
 * Body: { owner, accountOwner?, sheetRow? }
 * sheetRow 지정 시 해당 1행 삭제, 미지정 시 해당 Account Owner의 모든 자산/부채 행 삭제
 */
export async function DELETE(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({} as any));
    const owner = String(body?.owner || req.nextUrl.searchParams.get('owner') || '').trim();
    const rawAo = String(body?.accountOwner || req.nextUrl.searchParams.get('accountOwner') || '').trim();
    const rawRow = body?.sheetRow ?? req.nextUrl.searchParams.get('sheetRow');
    const sheetRow = rawRow !== undefined && rawRow !== null && rawRow !== '' ? Number(rawRow) : null;

    if (!owner) {
      return NextResponse.json({ success: false, error: 'owner가 필요합니다.' }, { status: 400 });
    }

    const spreadsheetId = getOwnerSheetId(owner);
    const targetAo = rawAo || owner;

    const exists = await sheetTabExists(spreadsheetId, LAB_ASSETS_SHEET_NAME);
    if (!exists) {
      return NextResponse.json({
        success: true,
        exists: false,
        deletedRows: 0,
        data: emptyLabAssets(),
      });
    }

    const rows = await getSheetValues(spreadsheetId, LAB_ASSETS_SHEET_NAME);
    const { matchingRowNumbers } = parseLabAssetsFromRows(rows, targetAo);

    let deletedRows = 0;
    if (sheetRow !== null) {
      if (!Number.isInteger(sheetRow) || sheetRow < 2) {
        return NextResponse.json({ success: false, error: '유효하지 않은 행 번호입니다.' }, { status: 400 });
      }
      if (!matchingRowNumbers.includes(sheetRow)) {
        return NextResponse.json({ success: false, error: '삭제할 권한이 없거나 존재하지 않는 행입니다.' }, { status: 404 });
      }
      await deleteRow(spreadsheetId, LAB_ASSETS_SHEET_NAME, sheetRow);
      deletedRows = 1;
    } else if (matchingRowNumbers.length > 0) {
      await bulkDeleteRows(spreadsheetId, LAB_ASSETS_SHEET_NAME, matchingRowNumbers);
      deletedRows = matchingRowNumbers.length;
    }

    const latestRows = await getSheetValues(spreadsheetId, LAB_ASSETS_SHEET_NAME);
    const { data: remainingData } = parseLabAssetsFromRows(latestRows, targetAo);

    return NextResponse.json({
      success: true,
      exists: true,
      deletedRows,
      data: remainingData,
    });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message || '삭제 실패' }, { status: 500 });
  }
}
