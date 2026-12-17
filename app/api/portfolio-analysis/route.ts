import { NextRequest, NextResponse } from 'next/server';
import { getSheetValues } from '@/lib/sheets';
import { getOwnerSheetId, LEDGER_SHEET_NAME, MASTER_SHEET_NAME } from '@/lib/config';
import { yahooBarDate, yahooBarMonth } from '@/lib/yahooDate';
import { getExchangeRate, getStockPrice, getStockInfo, isKoreanCode, getMonthlyDivPerShare } from '@/lib/stock';

// ── 한국 채권 ISIN 판별 (KR + 10자리) ────────────────────────────────────
function isKoreanBondISIN(ticker: string): boolean {
  return /^KR[A-Z0-9]{10}$/i.test(ticker.trim());
}

// ── 한국 종목 Yahoo 티커 변환 (476550 → 476550.KS) ─────────────────────
// 채권 ISIN(KR...)은 Yahoo로 조회하지 않으므로 변환 제외
function toYahooTicker(ticker: string, currency: string): string {
  if (isKoreanBondISIN(ticker)) return ticker; // ISIN은 변환 불필요
  if (currency === 'KRW' && !ticker.includes('.')) return `${ticker}.KS`;
  return ticker;
}

// ── YTD/MTD 기준가 조회 (1d interval) — stock-info 팝업과 동일한 기준 ──────
// YTD: 당해년 1월 1일 이후 첫 거래일 종가
// MTD: 이번 달 1일 이후 첫 거래일 종가
async function fetchPeriodStartPrices(
  ticker: string
): Promise<{ ytd: number; mtd: number }> {
  // 한국 종목은 .KS(코스피) → .KQ(코스닥) 순으로 시도 (코스닥 종목 YTD '-' 표시 문제)
  if (/\.KS$/.test(ticker)) {
    const ks = await fetchPeriodStartPricesOnce(ticker);
    if (ks.ytd || ks.mtd) return ks;
    return fetchPeriodStartPricesOnce(ticker.replace(/\.KS$/, '.KQ'));
  }
  return fetchPeriodStartPricesOnce(ticker);
}

async function fetchPeriodStartPricesOnce(
  ticker: string
): Promise<{ ytd: number; mtd: number }> {
  const now  = new Date();
  const ytdStartTs = new Date(now.getFullYear(), 0, 1).getTime() / 1000;
  const mtdStartTs = new Date(now.getFullYear(), now.getMonth(), 1).getTime() / 1000;
  const fetchStart = Math.floor(ytdStartTs) - 5 * 86400; // 5일 여유
  const fetchEnd   = Math.floor(Date.now() / 1000) + 86400;
  const encoded    = encodeURIComponent(ticker);

  for (const host of ['query2', 'query1']) {
    try {
      const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encoded}?interval=1d&period1=${fetchStart}&period2=${fetchEnd}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Referer': 'https://finance.yahoo.com' },
      });
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) continue;
      const timestamps: number[]       = result.timestamp || [];
      const rawCl: (number|null)[]     = result.indicators?.quote?.[0]?.close || [];
      const adjCl: (number|null)[]     = result.indicators?.adjclose?.[0]?.adjclose || [];
      const closes: (number|null)[]    = rawCl.map((v: number|null, i: number) => v ?? adjCl[i] ?? null);

      let ytd = 0, mtd = 0;
      for (let i = 0; i < timestamps.length; i++) {
        const c = Number(closes[i]);
        if (!c) continue;
        if (!ytd && timestamps[i] >= ytdStartTs) ytd = c;
        if (!mtd && timestamps[i] >= mtdStartTs) mtd = c;
      }
      return { ytd, mtd };
    } catch (_e) { /* try next host */ }
  }
  return { ytd: 0, mtd: 0 };
}

function monthEndDate(yyyymm: string): Date {
  const [y, m] = yyyymm.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0, 23, 59, 59)); // last day of month
}

// ── 월별 종가 조회 (Yahoo Finance 1mo interval) ──────────────────────────
async function fetchMonthlyCloses(
  ticker: string, months = 15, targetEndMonth?: string
): Promise<{ month: string; close: number; adjClose: number }[]> {
  const end = targetEndMonth
    ? Math.floor(monthEndDate(targetEndMonth).getTime() / 1000) + 86400
    : Math.floor(Date.now() / 1000) + 86400;
  const start = end - (months + 2) * 31 * 86400;
  const encoded = encodeURIComponent(ticker);

  for (const host of ['query2', 'query1']) {
    try {
      const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encoded}?interval=1mo&period1=${start}&period2=${end}&events=split`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Referer': 'https://finance.yahoo.com' },
      });
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) continue;

      const timestamps: number[] = result.timestamp || [];
      const closes: number[] =
        result.indicators?.quote?.[0]?.close ||
        result.indicators?.adjclose?.[0]?.adjclose || [];
      const gmtoffset = Number(result.meta?.gmtoffset) || 0;
      // 야후 종가는 분할(주식배당 포함)을 과거로 소급 조정함 → 원장 수량(분할 시점에 늘어남)과
      // 맞추려면 분할이 일어난 달보다 앞선 달의 종가를 분할 비율만큼 되돌린다
      const splits = Object.values(result.events?.splits || {})
        .map((sp: any) => ({ month: yahooBarMonth(Number(sp.date), gmtoffset), ratio: (Number(sp.numerator) || 1) / (Number(sp.denominator) || 1) }))
        .filter(sp => sp.ratio > 0 && sp.ratio !== 1);

      const data = timestamps
        .map((ts, i) => {
          // 월봉 시각은 거래소 현지 1일 자정 → UTC로 읽으면 한국 종목이 한 달 앞당겨짐
          const month = yahooBarMonth(ts, gmtoffset);
          const adjClose = Number(closes[i]) || 0;   // 야후 그대로(분할 소급 조정) — 주당 수익률용
          return {
            month,
            close: splits.reduce((c, sp) => (month < sp.month ? c * sp.ratio : c), adjClose), // 실제 거래 가격 — 평가액용
            adjClose,
          };
        })
        .filter(x => x.close > 0);

      return data.slice(-months);
    } catch (_e) { /* try next host */ }
  }
  return [];
}

// ── 날짜 파싱 ──────────────────────────────────────────────────────────
function parseDate(raw: any): Date | null {
  if (!raw) return null;
  if (typeof raw === 'number') return new Date((raw - 25569) * 86400 * 1000);
  const d = new Date(String(raw));
  return isNaN(d.getTime()) ? null : d;
}

function toYYYYMM(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// ── 메인 라우트 ───────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  const filters = await req.json().catch(() => ({}));

  try {
    const spreadsheetId = getOwnerSheetId(filters.owner);

    // 시트 읽기
    const [ledgerData, masterData] = await Promise.all([
      getSheetValues(spreadsheetId, LEDGER_SHEET_NAME),
      getSheetValues(spreadsheetId, MASTER_SHEET_NAME).catch(() => [] as any[][]),
    ]);

    if (ledgerData.length < 2) {
      return NextResponse.json({ success: true, summary: null, monthly: [], indices: {}, stocks: [] });
    }

    const headers = ledgerData[0].map((h: any) => String(h ?? '').trim().toLowerCase());
    const col = (n: string) => headers.indexOf(n.toLowerCase());

    const dateIdx   = col('date'),          aoIdx    = col('account owner');
    const acctIdx   = col('account'),        regionIdx = col('region');
    const assetIdx  = col('asset type'),     tickerIdx = col('ticker');
    const nameIdx   = col('name'),           tradeIdx  = col('trade');
    const priceIdx  = col('price'),          currIdx   = col('currency');
    const qtyIdx    = col('quantity'),       divIdx    = col('dividend');
    const taxIdx    = col('tax'),            chgIdx    = col('charge');

    // currencyMap
    const currencyMap: Record<string, string> = {};
    if (masterData.length > 1) {
      const mh = masterData[0].map((h: any) => String(h ?? '').trim().toLowerCase());
      const mr = mh.indexOf('region'), mc = mh.indexOf('currency');
      masterData.slice(1).forEach((r: any[]) => {
        const reg = String(r[mr] ?? '').trim();
        const cur = String(r[mc] ?? '').trim();
        if (reg && cur) currencyMap[reg] = cur;
      });
    }

    // 행 필터
    const rows = ledgerData.slice(1).filter((row: any[]) => {
      if (filters.accountOwner && aoIdx >= 0) {
        const rowAO = String(row[aoIdx] ?? '').trim();
        if (rowAO && rowAO !== filters.accountOwner) return false;  // 빈 값은 구 데이터 호환
      }
      if (filters.account     && acctIdx >= 0 && String(row[acctIdx] ?? '').trim() !== filters.account)     return false;
      return true;
    });

    // 날짜순 정렬 — 날짜 없는 행은 epoch(0)으로 처리해 맨 앞에 놓음
    // (현황 탭과 동일하게 날짜 없는 입금도 순투자액에 포함)
    const EPOCH = new Date(0);
    const sorted = rows
      .map((row: any[]) => ({ row, date: parseDate(row[dateIdx]) ?? EPOCH }))
      .sort((a, b) => a.date.getTime() - b.date.getTime());

    // 분석 시작월은 epoch를 제외한 첫 실제 날짜 기준
    const firstActual = sorted.find(({ date }) => date.getTime() > 0)?.date;

    if (!firstActual) {
      return NextResponse.json({ success: true, summary: null, monthly: [], indices: {}, stocks: [] });
    }

    // 사용자 지정 월 범위
    const startMonth = filters.startMonth ? String(filters.startMonth) : '';
    const endMonth   = filters.endMonth
      ? String(filters.endMonth)
      : (filters.endDate ? String(filters.endDate).slice(0, 7) : '');

    const now       = new Date();
    const nowMM     = toYYYYMM(now);
    const targetMM  = endMonth || nowMM;
    const isHistorical = !!(endMonth && endMonth < nowMM);
    const targetEndDate = endMonth ? monthEndDate(endMonth) : null;

    // ── 월별 배당 집계 (기준일 이전까지) ────────────────────────────
    const divByYearMonth: Record<string, Record<string, number>> = {};
    const divRateCache: Record<string, number> = {};
    // 종목별 월배당 상세 (예상 계산용): [year][mo][ticker] = { divKRW, divFX, qty }
    const divDetailMap: Record<string, Record<string, Record<string, { divKRW: number; divFX: number; qty: number }>>> = {};
    const runQtyMap: Record<string, number> = {};  // 배당 시점 수량 추적

    // ── 해외주식 배당소득세 집계 (연도×종목) ──────────────────────────
    // [year][ticker] = { name, taxFX, taxKRW, currency, divFX, divKRW }
    type TaxEntry = { name: string; taxFX: number; taxKRW: number; currency: string; divFX: number; divKRW: number };
    const foreignTaxMap: Record<string, Record<string, TaxEntry>> = {};

    sorted.forEach(({ row, date }) => {
      if (date.getTime() === 0) return;
      if (targetEndDate && date > targetEndDate) return;
      const t2      = String(row[tradeIdx]  ?? '').trim().toLowerCase().replace(/[-\s]/g, '');
      const ticker2 = String(row[tickerIdx] ?? '').trim().toUpperCase();
      const qty2    = Number(row[qtyIdx])   || 0;
      const asset2  = String(row[assetIdx]  ?? '').trim().toLowerCase();

      // 수량 추적 (배당 시점 보유량 계산용)
      if (ticker2 && asset2 !== 'cash') {
        if (!runQtyMap[ticker2]) runQtyMap[ticker2] = 0;
        if (t2 === 'buy') runQtyMap[ticker2] += qty2;
        else if (t2 === 'sell') runQtyMap[ticker2] -= qty2;
        else if (t2 === 'split') runQtyMap[ticker2] += qty2;
        else if (t2 === 'merge' || t2 === 'reversesplit') runQtyMap[ticker2] -= qty2;
        else if (t2.startsWith('div') && t2.includes('stock')) runQtyMap[ticker2] += qty2;
      }

      if (!t2.startsWith('div') && !t2.includes('stock')) return;
      const region2 = String(row[regionIdx] ?? '').trim();
      const price2  = Number(row[priceIdx]) || 0;
      const rate2   = Number(row[currIdx])  || 0;
      const div2    = Number(row[divIdx])   || 0;
      const tax2    = taxIdx >= 0 ? (Number(row[taxIdx]) || 0) : 0;
      const chg2    = chgIdx >= 0 ? (Number(row[chgIdx]) || 0) : 0;
      if (rate2 > 0) divRateCache[region2] = rate2;
      const eff2    = rate2 > 0 ? rate2 : (divRateCache[region2] || 1);
      let divKRW = 0;
      let divFX  = 0;
      if (t2.startsWith('div') && !t2.includes('stock')) {
        divFX  = (div2 || price2);
        divKRW = Math.floor(divFX * eff2);  // 거래일별 환산 후 소수점 버림
      } else if (t2.includes('stock') && div2 > 0) {
        divFX  = div2;
        divKRW = Math.floor(div2 * eff2);  // 거래일별 환산 후 소수점 버림
      }
      // ── 해외주식 배당소득세 집계 (divKRW 여부와 무관하게 항상 처리) ────
      // ※ divKRW <= 0 early return 전에 실행해야 함
      //   (배당금은 0이어도 세금이 있는 거래, 또는 환율 누락으로 divKRW=0인 거래 포함)
      const yr = String(date.getUTCFullYear());
      const mo = String(date.getUTCMonth() + 1).padStart(2, '0');
      if ((tax2 > 0 || divFX > 0) && ticker2) {
        const taxCurrency = currencyMap[region2] || 'KRW';
        if (taxCurrency !== 'KRW') {
          // 배당 발생 당시 기록된 환율(rate2) 우선, 없으면 최근 캐시 사용
          const taxRate = rate2 > 0 ? rate2 : (divRateCache[region2] || 1);
          // 배당 발생 당시 환율로 KRW 환산, 소수점 이하 버림 (다른 KRW 환산과 동일 방식)
          const taxKRW = tax2 > 0 ? Math.floor(tax2 * taxRate) : 0;
          const name2  = nameIdx >= 0 ? String(row[nameIdx] ?? '').trim() : '';
          if (!foreignTaxMap[yr]) foreignTaxMap[yr] = {};
          if (!foreignTaxMap[yr][ticker2]) {
            foreignTaxMap[yr][ticker2] = { name: name2, taxFX: 0, taxKRW: 0, currency: taxCurrency, divFX: 0, divKRW: 0 };
          }
          foreignTaxMap[yr][ticker2].taxFX  += tax2;
          foreignTaxMap[yr][ticker2].taxKRW += taxKRW;
          foreignTaxMap[yr][ticker2].divFX  += divFX;
          foreignTaxMap[yr][ticker2].divKRW += divKRW;
          if (!foreignTaxMap[yr][ticker2].name && name2) {
            foreignTaxMap[yr][ticker2].name = name2;
          }
        }
      }

      if (divKRW <= 0) return;
      if (!divByYearMonth[yr]) divByYearMonth[yr] = {};
      divByYearMonth[yr][mo] = (divByYearMonth[yr][mo] || 0) + divKRW;

      // 현금배당 & Dividend-Stock & ticker 있는 경우: 종목별 상세 기록
      if (ticker2 && t2.startsWith('div')) {
        const qtyAtDiv = runQtyMap[ticker2] || 0;
        if (qtyAtDiv > 0) {
          if (!divDetailMap[yr]) divDetailMap[yr] = {};
          if (!divDetailMap[yr][mo]) divDetailMap[yr][mo] = {};
          if (!divDetailMap[yr][mo][ticker2]) divDetailMap[yr][mo][ticker2] = { divKRW: 0, divFX: 0, qty: qtyAtDiv };
          divDetailMap[yr][mo][ticker2].divKRW += divKRW;
          divDetailMap[yr][mo][ticker2].divFX  += divFX;
          divDetailMap[yr][mo][ticker2].qty = qtyAtDiv;
        }
      }
    });


    // ── 종목별 누적 배당금 합계 (전체 기간) ──────────────────────
    const cumDivByTicker:   Record<string, number> = {};
    const cumDivFXByTicker: Record<string, number> = {};
    Object.values(divDetailMap).forEach(months => {
      Object.values(months).forEach(tickers => {
        Object.entries(tickers).forEach(([tk, { divKRW, divFX }]) => {
          cumDivByTicker[tk]   = (cumDivByTicker[tk]   || 0) + divKRW;
          cumDivFXByTicker[tk] = (cumDivFXByTicker[tk] || 0) + divFX;
        });
      });
    });

    const dividends = Object.entries(divByYearMonth)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([year, months]) => ({
        year,
        months: Object.fromEntries(
          Object.entries(months).map(([k, v]) => [k, Math.round(v)])
        ),
        total: Math.round(Object.values(months).reduce((s, v) => s + v, 0)),
      }));

    // ── foreignTaxByYear 직렬화 ──────────────────────────────────────
    // { [year]: { total: KRW합계, byTicker: [ { ticker, name, taxFX, taxKRW, currency } ] } }
    const foreignTaxByYear = Object.fromEntries(
      Object.entries(foreignTaxMap)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([yr, tickers]) => {
          const byTicker = Object.entries(tickers)
            .map(([ticker, v]) => ({ ticker, ...v }))
            .filter(v => v.taxKRW > 0 || v.divKRW > 0)
            .sort((a, b) => b.taxKRW !== a.taxKRW ? b.taxKRW - a.taxKRW : b.divKRW - a.divKRW);
          const total = byTicker.reduce((s, v) => s + v.taxKRW, 0);
          return [yr, { total, byTicker }];
        })
    );

    // ── 분석 대상 월 목록 (최근 13개월) ─────────────────────────────
    const firstDate = firstActual;

    const allMonths: string[] = [];
    let cur = new Date(Date.UTC(firstDate.getUTCFullYear(), firstDate.getUTCMonth(), 1));
    while (toYYYYMM(cur) <= nowMM) {
      allMonths.push(toYYYYMM(cur));
      cur = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 1));
    }

    let analyzeMonths: string[];
    if (startMonth) {
      // 시작월이 지정된 경우: 시작월부터 (종료월 있으면 종료월까지, 없으면 끝까지)
      analyzeMonths = allMonths.filter(mm =>
        mm >= startMonth && (!endMonth || mm <= endMonth)
      );
      if (analyzeMonths.length === 0) {
        analyzeMonths = (endMonth ? allMonths.filter(mm => mm <= endMonth) : allMonths).slice(-1); // 최소 1개
      }
    } else if (endMonth) {
      // 시작월 없이 종료월만 지정된 경우: 종료월 기준 이전 12개월(기준월 포함 총 13개월)
      const filtered = allMonths.filter(mm => mm <= endMonth);
      analyzeMonths = filtered.slice(-13);
      if (analyzeMonths.length === 0) analyzeMonths = allMonths.slice(-1);
    } else {
      // 기간 미지정 기본값: 최근 13개월 (기준월 포함 총 13개월, 이전 12개월치)
      analyzeMonths = allMonths.slice(-13);
    }

    // 월 초(1~5일)이고 사용자 지정 endMonth 없으면 당월 제외
    // (당월은 Yahoo 월별 종가 미확정 → 평가액 왜곡 방지)
    const todayDay = now.getUTCDate();
    if (!endMonth && todayDay <= 5 && analyzeMonths[analyzeMonths.length - 1] === nowMM) {
      analyzeMonths = analyzeMonths.slice(0, -1);
    }

    // ── 월별 수익금액 차트 기준월 (analyzeMonths[0]의 직전 월) ────────
    const firstMM = analyzeMonths[0];
    const [bfy, bfm] = firstMM.split('-').map(Number);
    const baseMM = bfm === 1
      ? `${bfy - 1}-12`
      : `${bfy}-${String(bfm - 1).padStart(2, '0')}`;
    // 직전 월이 allMonths 범위 안이면 상태 계산을 위해 포함
    const baseComputeMonths = allMonths.includes(baseMM) ? [baseMM, ...analyzeMonths] : analyzeMonths;
    const computeMonths = (!endMonth && !baseComputeMonths.includes(nowMM)) ? [...baseComputeMonths, nowMM] : baseComputeMonths;

    // ── 월별 누적 상태 계산 (단일 패스) ──────────────────────────────
    type Pos = { qty: number; buyQty: number; splitAdj: number; sellQty: number; buyCostFX: number; buyCostKRW: number; region: string; assetType: string; name: string; lastRate: number };

    interface State {
      cashFX: Record<string, number>;
      netDepositKRW: number;
      positions: Record<string, Pos>;
      latestRate: Record<string, number>;
    }

    const cloneState = (s: State): State => ({
      cashFX: { ...s.cashFX },
      netDepositKRW: s.netDepositKRW,
      positions: Object.fromEntries(Object.entries(s.positions).map(([k, v]) => [k, { ...v }])),
      latestRate: { ...s.latestRate },
    });

    const runningState: State = { cashFX: {}, netDepositKRW: 0, positions: {}, latestRate: {} };
    const accountStates: Record<string, State> = {};
    const monthlyStates: Record<string, State> = {};

    let txIdx = 0;
    for (const mm of computeMonths) {
      const endDt = monthEndDate(mm);
      // 이 월말까지의 모든 거래 처리
      while (txIdx < sorted.length && sorted[txIdx].date! <= endDt) {
        const { row } = sorted[txIdx++];

        const t       = String(row[tradeIdx]  ?? '').trim().toLowerCase().replace(/[-\s]/g, '');
        const region  = String(row[regionIdx] ?? '').trim();
        const asset   = String(row[assetIdx]  ?? '').trim();
        const ticker  = String(row[tickerIdx] ?? '').trim().toUpperCase();
        const name    = nameIdx >= 0 ? String(row[nameIdx] ?? '').trim() : '';
        const price   = Number(row[priceIdx]) || 0;
        const rate    = Number(row[currIdx])  || 0;
        const qty     = Number(row[qtyIdx])   || 0;
        const divAmt  = Number(row[divIdx])   || 0;
        const tax     = taxIdx >= 0 ? (Number(row[taxIdx]) || 0) : 0;
        const charge  = chgIdx >= 0 ? (Number(row[chgIdx]) || 0) : 0;

        const acctName = acctIdx >= 0 ? String(row[acctIdx] ?? '').trim() : '일반';
        const acct = acctName || '일반';
        if (!accountStates[acct]) {
          accountStates[acct] = { cashFX: {}, netDepositKRW: 0, positions: {}, latestRate: {} };
        }
        const aState = accountStates[acct];

        // 순투자액 반영 여부: NAME이 "투자금"인 경우만 (이자소득·자동환전·잔액보정 등 제외)
        const isRealInvestment = name === '투자금';

        const applyToState = (st: State) => {
          if (!st.cashFX[region]) st.cashFX[region] = 0;
          const effRate = rate > 0 ? rate : (st.latestRate[region] || 1);
          if (rate > 0) st.latestRate[region] = rate;

          if (t.startsWith('dep')) {
            st.cashFX[region]    += price - tax - charge;
            if (isRealInvestment) st.netDepositKRW += Math.floor((price - tax - charge) * effRate);
          } else if (t.startsWith('with')) {
            st.cashFX[region]    -= price + tax + charge;
            if (isRealInvestment) st.netDepositKRW -= Math.floor((price + tax + charge) * effRate);
          } else if (t === 'buy') {
            if (asset.toLowerCase() === 'cash') {
              st.cashFX[region] += price * (qty || 1);
            } else {
              st.cashFX[region] -= price * qty + charge;
            }
          } else if (t === 'sell') {
            st.cashFX[region] += price * qty - tax - charge;
          } else if (t.startsWith('div') && !t.includes('stock')) {
            st.cashFX[region] += (divAmt || price) - tax - charge;
          } else if (t.includes('stock')) {
            st.cashFX[region] += (divAmt || 0) - price * qty - charge - tax;
          }

          if (!ticker || asset.toLowerCase() === 'cash') return;
          const isDiv = t.startsWith('div');
          const validT = ['buy', 'sell', 'split', 'merge', 'reversesplit'];
          if (!validT.includes(t) && !isDiv) return;

          if (!st.positions[ticker]) {
            st.positions[ticker] = {
              qty: 0, buyQty: 0, splitAdj: 0, sellQty: 0, buyCostFX: 0, buyCostKRW: 0,
              region, assetType: asset,
              name: String(row[nameIdx] ?? '').trim(),
              lastRate: 0,
            };
          }
          const p = st.positions[ticker];
          if (rate > 0) p.lastRate = rate;

          if (t === 'buy' || (isDiv && t.includes('stock'))) {
            p.qty += qty; p.buyQty += qty; p.buyCostFX += price * qty;
            p.buyCostKRW += Math.floor(price * qty * effRate);  // 거래일별 환산 후 소수점 버림
          } else if (t === 'sell') {
            p.qty -= qty; p.sellQty += qty;
          } else if (t === 'split') {
            p.qty += qty; p.splitAdj += qty;
          } else if (t === 'merge' || t === 'reversesplit') {
            p.qty -= qty; p.splitAdj -= qty;
          }
        };

        applyToState(runningState);
        applyToState(aState);
      }
      monthlyStates[mm] = cloneState(runningState);
    }

    // ── 현재 보유 종목 목록 ────────────────────────────────────────
    const currentState = isHistorical
      ? (monthlyStates[analyzeMonths[analyzeMonths.length - 1]] || runningState)
      : (monthlyStates[nowMM] || runningState);
    const heldTickers  = Object.entries(currentState.positions)
      .filter(([_, p]) => p.qty > 0.0001)
      .map(([t]) => t);

    // ── 역사적 종가 조회 대상 확장 (YTD/MTD 기준선 정확도 개선) ──────
    // YTD 기준(전년 12월) 등 과거 월 state에 보유했다가 현재는 매도된 종목도
    // 역사적 종가가 필요. heldTickers에서 누락되면 해당 월 평가액이 0으로
    // 처리되어 기준선이 낮아지고 YTD가 과대 계산됨.
    const allStateTickers = new Set<string>(heldTickers);
    Object.values(monthlyStates).forEach(st => {
      Object.entries(st.positions).forEach(([t, p]) => {
        if (p.qty > 0.0001) allStateTickers.add(t);
      });
    });
    const allHistoryTickers = Array.from(allStateTickers);

    // ── 현재 보유 종목 월별 주당배당 조회 시작 (병렬 실행, resolveRate 정의 후 await) ─
    const monthlyDivPromise = Promise.allSettled(
      heldTickers.map(tk => getMonthlyDivPerShare(tk).catch(() => ({} as Record<string, number>)))
    );

    // ── YTD/MTD 기준가 조회 시작 (병렬 실행) — stock-info 팝업과 동일 기준 ──
    const periodStartPromise = Promise.allSettled(
      heldTickers.map(tk => {
        if (isKoreanBondISIN(tk)) return Promise.resolve({ ytd: 0, mtd: 0 });
        const region   = currentState.positions[tk]?.region || '';
        const currency = currencyMap[region] || 'KRW';
        return fetchPeriodStartPrices(toYahooTicker(tk, currency)).catch(() => ({ ytd: 0, mtd: 0 }));
      })
    );

    // ── 병렬 데이터 조회 ─────────────────────────────────────────
    const [tickerHistory, currentPriceList, yesterdayPriceList, indexHistory, exchangeRates, monthlyExchangeRates] = await Promise.all([
      // 종목 월별 역사적 종가: allHistoryTickers (현재 보유 + 과거 보유 매도 종목 포함)
      Promise.all(allHistoryTickers.map(async t => {
        if (isKoreanBondISIN(t)) {
          // 채권은 Yahoo 역사적 종가 미지원 → 빈 배열
          return { ticker: t, data: [] as { month: string; close: number; adjClose: number }[] };
        }
        // 매도된 종목도 positions에 남아 있으므로 region 조회 가능
        const region   = currentState.positions[t]?.region || '';
        const currency = currencyMap[region] || 'KRW';
        const yahooTk  = toYahooTicker(t, currency);
        const fetchMonths = Math.max(15, analyzeMonths.length + 2);
        return {
          ticker: t,
          data: await (async () => {
            const d = await fetchMonthlyCloses(yahooTk, fetchMonths, endMonth || undefined).catch(() => [] as { month: string; close: number; adjClose: number }[]);
            // 한국 종목이 코스피(.KS)에 없으면 코스닥(.KQ)으로 재시도 (코스닥 종목 월말 평가 누락 방지)
            if (d.length === 0 && yahooTk.endsWith('.KS')) {
              return fetchMonthlyCloses(yahooTk.replace(/\.KS$/, '.KQ'), fetchMonths, endMonth || undefined).catch(() => [] as { month: string; close: number; adjClose: number }[]);
            }
            return d;
          })(),
        };
      })),
      // 종목 현재가 (getStockPrice — portfolio 탭과 동일 방식)
      Promise.allSettled(heldTickers.map(t => getStockPrice(t))),
      // 종목 전일 종가 (Daily PnL용) — 오늘 거래일 여부 판별을 위해 'all' 조회
      Promise.allSettled(heldTickers.map(t => getStockInfo(t, 'all'))),
      // 지수 월별 종가
      (() => {
        const fetchMonths = Math.max(15, analyzeMonths.length + 2);
        const targetEnd = endMonth || undefined;
        return Promise.all([
          fetchMonthlyCloses('^KS11', fetchMonths, targetEnd).then(d => ({ name: 'KOSPI',  data: d })).catch(() => ({ name: 'KOSPI',  data: [] })),
          fetchMonthlyCloses('^GSPC', fetchMonths, targetEnd).then(d => ({ name: 'SP500',  data: d })).catch(() => ({ name: 'SP500',  data: [] })),
          fetchMonthlyCloses('^IXIC', fetchMonths, targetEnd).then(d => ({ name: 'NASDAQ', data: d })).catch(() => ({ name: 'NASDAQ', data: [] })),
        ]);
      })(),
      // 환율 (과거 종료월인 경우 해당 월말 환율 우선 조회)
      (async () => {
        const regions = Array.from(new Set(heldTickers.map(t => currentState.positions[t].region)));
        const rates: Record<string, number> = { KRW: 1 };
        const dateParam = isHistorical && targetEndDate
          ? `${targetEndDate.getUTCFullYear()}-${String(targetEndDate.getUTCMonth() + 1).padStart(2, '0')}-${String(targetEndDate.getUTCDate()).padStart(2, '0')}`
          : undefined;
        await Promise.allSettled(regions.map(async region => {
          const currency = currencyMap[region] || 'KRW';
          if (currency === 'KRW') { rates[region] = 1; return; }
          const r = await getExchangeRate(currency, dateParam).catch(() => 0);
          rates[region] = r > 0 ? r : (currentState.latestRate[region] || 1);
        }));
        return rates;
      })(),
      // 통화별 월별 역사적 환율 (Yahoo Finance 일봉에서 각 월말 종가 추출)
      (async () => {
        const allRegions = new Set<string>();
        Object.keys(currencyMap).forEach(r => allRegions.add(r));
        Object.values(monthlyStates).forEach(st => {
          Object.keys(st.cashFX).forEach(r => allRegions.add(r));
          Object.values(st.positions).forEach(p => { if (p.region) allRegions.add(p.region); });
        });
        const foreignCurrencies = Array.from(new Set(
          Array.from(allRegions)
            .map(r => currencyMap[r] || (r === 'USA' ? 'USD' : r === 'JPN' ? 'JPY' : ''))
            .filter(c => c && c !== 'KRW')
        ));
        if (foreignCurrencies.length === 0) return {} as Record<string, Record<string, number>>;

        const tickerMap: Record<string, string> = {
          USD: 'KRW=X', JPY: 'JPYKRW=X', EUR: 'EURKRW=X',
          GBP: 'GBPKRW=X', HKD: 'HKDKRW=X', CNY: 'CNYKRW=X',
          AUD: 'AUDKRW=X', CAD: 'CADKRW=X', CHF: 'CHFKRW=X',
          SGD: 'SGDKRW=X', MXN: 'MXNKRW=X', TWD: 'TWDKRW=X',
        };

        const sortedMonths = [...computeMonths].sort();
        const firstMonth = sortedMonths[0];
        const lastMonth = sortedMonths[sortedMonths.length - 1];
        const [fy, fm] = firstMonth.split('-').map(Number);
        const startTs = Math.floor(new Date(Date.UTC(fy, fm - 1, 1)).getTime() / 1000) - 7 * 86400;
        const endTs = Math.floor(monthEndDate(lastMonth).getTime() / 1000) + 86400;

        const result: Record<string, Record<string, number>> = {};

        await Promise.allSettled(foreignCurrencies.map(async curr => {
          const yTicker = tickerMap[curr.toUpperCase()] || `${curr}KRW=X`;
          result[curr] = {};

          for (const host of ['query2', 'query1']) {
            try {
              const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yTicker)}?interval=1d&period1=${startTs}&period2=${endTs}`;
              const res = await fetch(url, {
                headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Referer': 'https://finance.yahoo.com' },
              });
              const json = await res.json();
              const chartRes = json?.chart?.result?.[0];
              if (!chartRes) continue;

              const timestamps: number[] = chartRes.timestamp || [];
              const rawCloses: (number | null)[] =
                chartRes.indicators?.quote?.[0]?.close ||
                chartRes.indicators?.adjclose?.[0]?.adjclose || [];

              const dailyMap: Record<string, number> = {};
              timestamps.forEach((ts, idx) => {
                const c = Number(rawCloses[idx]);
                if (c > 0) {
                  dailyMap[yahooBarDate(ts, Number(chartRes.meta?.gmtoffset) || 0)] = c;
                }
              });

              computeMonths.forEach(mm => {
                const endDate = monthEndDate(mm);
                for (let i = 0; i < 10; i++) {
                  const checkDt = new Date(endDate.getTime() - i * 86400 * 1000);
                  const dtStr = `${checkDt.getUTCFullYear()}-${String(checkDt.getUTCMonth() + 1).padStart(2, '0')}-${String(checkDt.getUTCDate()).padStart(2, '0')}`;
                  if (dailyMap[dtStr]) {
                    result[curr][mm] = dailyMap[dtStr];
                    break;
                  }
                }
              });
              break;
            } catch (_e) {}
          }
        }));

        return result;
      })(),
    ]);

    // ticker → month → price 맵 (역사적 종가)
    // priceMap: 실제 거래 가격(원장 수량과 곱해 평가액 계산), priceMapAdj: 분할 소급 조정 가격(주당 수익률 계산)
    const priceMap: Record<string, Record<string, number>> = {};
    const priceMapAdj: Record<string, Record<string, number>> = {};
    tickerHistory.forEach(({ ticker, data }) => {
      priceMap[ticker]    = Object.fromEntries(data.map(d => [d.month, d.close]));
      priceMapAdj[ticker] = Object.fromEntries(data.map(d => [d.month, d.adjClose]));
    });

    // 현재가: getStockPrice 우선, 없으면 Yahoo 마지막 월 종가로 폴백
    const currentPrice: Record<string, number> = {};
    heldTickers.forEach((t, i) => {
      const r = currentPriceList[i];
      const fromApi = r.status === 'fulfilled' ? (Number(r.value) || 0) : 0;
      const fromHistory = (() => {
        const d = tickerHistory.find(h => h.ticker === t)?.data || [];
        return d.length > 0 ? d[d.length - 1].close : 0;
      })();
      const raw = fromApi > 0 ? fromApi : fromHistory;
      // 가격 조회 불가(0)인 경우: Bond ISIN이면 매입 평균단가로 대체
      if (raw > 0) {
        currentPrice[t] = raw;
      } else if (isKoreanBondISIN(t)) {
        const p = currentState.positions[t];
        currentPrice[t] = (p.buyQty + p.splitAdj) > 0 ? p.buyCostFX / (p.buyQty + p.splitAdj) : 0;
      } else {
        currentPrice[t] = 0;
      }
    });

    // 기준 시점(targetMM) 평가가:
    // 과거 종료월(isHistorical)인 경우 해당 월말 역사적 종가(priceMap[t][targetMM]) 우선 적용
    const evalPrice: Record<string, number> = {};
    heldTickers.forEach(t => {
      const p = currentState.positions[t];
      if (isHistorical) {
        let hp = priceMap[t]?.[targetMM] || 0;
        if (hp === 0 && isKoreanBondISIN(t)) {
          hp = (p.buyQty + p.splitAdj) > 0 ? p.buyCostFX / (p.buyQty + p.splitAdj) : 0;
        }
        evalPrice[t] = hp > 0 ? hp : (currentPrice[t] || 0);
      } else {
        evalPrice[t] = currentPrice[t] || 0;
      }
    });

    // 전일 종가 맵 (Daily PnL 계산용)
    // 오늘 날짜 KST 기준 (UTC+9)
    const todayKST = (() => {
      const d = new Date(Date.now() + 9 * 3600 * 1000);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    })();

    const yesterdayPrice: Record<string, number> = {};
    heldTickers.forEach((t, i) => {
      const r = yesterdayPriceList[i];
      if (r.status !== 'fulfilled' || !r.value) {
        yesterdayPrice[t] = currentPrice[t] || 0;
        return;
      }
      const data = r.value as Record<string, any>;
      const lastTradeDate = String(data.baseDate || '').slice(0, 10);
      const isTicker = t.split('.')[0];

      // 한국 주식(채권 제외): 오늘 KST에 거래가 없으면 Daily = 0 (휴장/주말)
      if (!isKoreanBondISIN(isTicker) && isKoreanCode(isTicker)) {
        if (lastTradeDate !== todayKST) {
          yesterdayPrice[t] = currentPrice[t] || 0;
          return;
        }
      }

      // 한국 주식(오늘 거래) 및 해외 주식:
      //   Naver → data.yesterday(전일종가), Yahoo → data.yesterday(chartPreviousClose)
      //   조회 실패 시 currentPrice 폴백 (Daily = 0)
      const prevClose = Number(data.yesterday) || 0;
      yesterdayPrice[t] = prevClose > 0 ? prevClose : (currentPrice[t] || 0);
    });

    // ── 요약 ──────────────────────────────────────────────────────
    const resolveRate = (region: string) => {
      const cur = currencyMap[region] || 'KRW';
      return cur === 'KRW' ? 1 : (exchangeRates[region] || currentState.latestRate[region] || 1);
    };

    const resolveMonthlyRate = (region: string, month: string) => {
      const cur = currencyMap[region] || (region === 'USA' ? 'USD' : region === 'JPN' ? 'JPY' : 'KRW');
      if (cur === 'KRW') return 1;
      // 기준 종료월(targetMM)이면 exchangeRates(지정 종료일 환율) 우선 적용하여 summary 카드와 100% 일치
      if (month === targetMM && exchangeRates[region]) return exchangeRates[region];
      const mRate = monthlyExchangeRates?.[cur]?.[month];
      if (mRate && mRate > 0) return mRate;
      return resolveRate(region);
    };

    // ── 월별 주당배당 KRW 환산 (resolveRate 확보 후 처리) ────────────
    const monthlyDivResults = await monthlyDivPromise;
    const tickerMonthlyDivKRW: Record<string, Record<string, number>> = {};
    heldTickers.forEach((tk, i) => {
      const r = monthlyDivResults[i];
      if (r.status !== 'fulfilled') return;
      const monthly = r.value;
      if (!monthly || Object.keys(monthly).length === 0) return;
      const p = currentState.positions[tk];
      if (!p) return;
      const rate = resolveRate(p.region);
      tickerMonthlyDivKRW[tk] = {};
      Object.entries(monthly).forEach(([mo, amt]) => {
        tickerMonthlyDivKRW[tk][mo] = (amt as number) * rate;
      });
    });

    let marketValueKRW = 0;
    Object.entries(currentState.cashFX).forEach(([region, amt]) => {
      marketValueKRW += amt * resolveRate(region);
    });
    heldTickers.forEach(t => {
      const p = currentState.positions[t];
      if (p.qty < 0.0001) return;
      marketValueKRW += (evalPrice[t] || 0) * p.qty * resolveRate(p.region);
    });

    const netInvKRW = currentState.netDepositKRW;

    // ── 어제 환율 조회 (Daily FX 변동분 계산용) ────────────────────
    // 해외 주식 및 외화 예수금: 주가 변동은 0으로 처리하고 환율 변동만 Daily에 반영
    const yesterdayDateUTC = (() => {
      const d = new Date(Date.now() - 86400 * 1000);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    })();

    const allFXRegions = Array.from(new Set([
      ...Object.keys(currentState.cashFX),
      ...heldTickers.map(t => currentState.positions[t].region),
    ]));

    const yesterdayFXRates: Record<string, number> = { KRW: 1 };
    await Promise.allSettled(allFXRegions.map(async region => {
      const currency = currencyMap[region] || 'KRW';
      if (currency === 'KRW') { yesterdayFXRates[region] = 1; return; }
      const r = await getExchangeRate(currency, yesterdayDateUTC).catch(() => 0);
      yesterdayFXRates[region] = r > 0 ? r : resolveRate(region); // 조회 실패 시 현재 환율로 폴백 (FX Daily = 0)
    }));

    const resolveYesterdayRate = (region: string) =>
      yesterdayFXRates[region] ?? resolveRate(region);

    // 전일 평가액 계산:
    // - 외화 예수금: 어제 환율 적용 (FX 변동 반영)
    // - 한국 주식: 전일가 × 현재 환율 (오늘 미거래 시 yesterdayPrice = currentPrice → Daily = 0)
    // - 해외 주식/채권: 현재가 × 어제 환율 (주가 변동 없음, FX 변동만 반영)
    let yesterdayValueKRW = 0;
    Object.entries(currentState.cashFX).forEach(([region, amt]) => {
      yesterdayValueKRW += amt * resolveYesterdayRate(region);
    });
    heldTickers.forEach(t => {
      const p = currentState.positions[t];
      if (p.qty < 0.0001) return;
      const isTk = t.split('.')[0];
      const isKRStock = !isKoreanBondISIN(isTk) && isKoreanCode(isTk);
      const cp = currentPrice[t] || 0;
      if (isKRStock) {
        // 한국 주식: 전일가 × 현재 환율 (= ×1)
        yesterdayValueKRW += (yesterdayPrice[t] || cp) * p.qty * resolveRate(p.region);
      } else {
        // 해외 주식/채권: 전일가 × 어제 환율 → 주가 변동 + FX 변동 모두 반영
        yesterdayValueKRW += (yesterdayPrice[t] || cp) * p.qty * resolveYesterdayRate(p.region);
      }
    });

    const summary = {
      netInvestmentKRW: Math.round(netInvKRW),
      marketValueKRW:   Math.round(marketValueKRW),
      pnlKRW:           Math.round(marketValueKRW - netInvKRW),
      pnlPct:           netInvKRW > 0 ? (marketValueKRW - netInvKRW) / netInvKRW * 100 : 0,
    };

    // ── 종목별 연간/월간 수익률 ──────────────────────────────────
    // YTD/MTD 기준가: 일봉 기준 (stock-info 팝업과 동일), 실패 시 월봉 폴백
    const periodStartResults = await periodStartPromise;
    const targetDate  = endMonth ? monthEndDate(endMonth) : now;
    const targetYear  = targetDate.getUTCFullYear();
    const targetMonth = targetDate.getUTCMonth(); // 0-based
    const prevYearDec = `${targetYear - 1}-12`;
    const prevMonth   = targetMonth === 0
      ? `${targetYear - 1}-12`
      : `${targetYear}-${String(targetMonth).padStart(2, '0')}`;

    const stocks = heldTickers.map((t, idx) => {
      const p = currentState.positions[t];
      if (p.qty < 0.0001) return null;
      const pm = priceMapAdj[t] || {};
      const ep = evalPrice[t] || 0;
      const rate = resolveRate(p.region);
      const mktVal = ep * p.qty * rate;
      // 일봉 기준가 우선, 없으면 월봉 폴백
      const ps = periodStartResults[idx]?.status === 'fulfilled' ? periodStartResults[idx].value : { ytd: 0, mtd: 0 };
      const ysp  = isHistorical
        ? (pm[prevYearDec] || pm[`${targetYear}-01`] || 0)
        : (ps.ytd || pm[prevYearDec] || pm[`${targetYear}-01`] || 0);
      const mpsp = isHistorical
        ? (pm[prevMonth] || 0)
        : (ps.mtd || pm[prevMonth] || 0);

      // 현지 통화 기준 값
      // 현지 통화 기준 값 (매도분이 있는 경우 평균 매입단가 × 현재 보유수량 — 현황 탭과 동일)
      const currency      = currencyMap[p.region] || 'KRW';
      const isKRW         = currency === 'KRW';
      const effectiveQty  = p.buyQty + p.splitAdj;
      const avgPriceFX    = effectiveQty > 0 ? p.buyCostFX / effectiveQty : 0;
      const buyCostKRW    = isKRW
        ? Math.floor(avgPriceFX * p.qty)
        : (effectiveQty > 0 ? Math.floor(p.buyCostKRW * p.qty / effectiveQty) : 0);
      const marketValueFX = isKRW ? Math.floor(ep * p.qty) : ep * p.qty;   // 평가금액 (현지통화)
      const buyCostFX     = isKRW ? buyCostKRW : avgPriceFX * p.qty;       // 매입금액 (현지통화)

      // 현지통화 기준 수익률 (가격 변동만 반영, 환율 효과 제외)
      // avgPriceFX = 매입평균단가(현지통화), ep = 기준평가가(현지통화)
      const pnlFX  = marketValueFX - buyCostFX;
      const pnlKRW = Math.floor(mktVal) - buyCostKRW;
      const pnlPct = ep > 0
        ? (isKRW
            ? (buyCostKRW > 0 ? pnlKRW / buyCostKRW * 100 : null)
            : (buyCostFX  > 0 ? pnlFX  / buyCostFX  * 100 : null))
        : null;
      // 매입단가(avgPriceFX) 대비 기준평가가(ep) 수익률 계산 완료

      // 기간 시작 시점에 보유하지 않았던 종목(연중·월중 신규 매수)은 매입단가 기준으로 계산
      const heldAt = (mm: string) => {
        const st = monthlyStates[mm];
        if (!st) return null; // 분석 범위 밖 → 판단 불가
        return (st.positions[t]?.qty || 0) > 0.0001;
      };
      const ytdFromBuy = heldAt(prevYearDec) === false && avgPriceFX > 0;
      const mtdFromBuy = heldAt(prevMonth)   === false && avgPriceFX > 0;
      const ytdBase    = ytdFromBuy ? avgPriceFX : ysp;
      const mtdBase    = mtdFromBuy ? avgPriceFX : mpsp;

      return {
        ticker: t, name: p.name,
        currency: currencyMap[p.region] || 'KRW',
        region: p.region,
        qty: p.qty,
        marketValueKRW: Math.floor(mktVal),
        marketValueFX:  marketValueFX,
        currentPrice:   ep,
        buyCostFX:      buyCostFX,
        buyCostKRW:     buyCostKRW,
        pnlFX:          pnlFX,
        pnlKRW:         pnlKRW,
        pnlPct:         pnlPct,
        cumDividendKRW: cumDivByTicker[t] || 0,  // 이미 거래일별 floor 누적된 정수
        cumDividendFX:  cumDivFXByTicker[t] || 0,
        // 연중(월중) 처음 매수한 종목은 기초가 대신 평균 매입단가 기준
        annualReturnPct:  ytdBase > 0 && ep > 0 ? (ep - ytdBase) / ytdBase * 100 : null,
        monthlyReturnPct: mtdBase > 0 && ep > 0 ? (ep - mtdBase) / mtdBase * 100 : null,
        ytdBasis:         ytdFromBuy ? 'buy' : 'yearStart',
        mtdBasis:         mtdFromBuy ? 'buy' : 'monthStart',
        yearStartPrice:   ytdBase > 0 ? ytdBase : null,
        monthStartPrice:  mtdBase > 0 ? mtdBase : null,
      };
    }).filter(Boolean).sort((a, b) => ((b?.marketValueKRW || 0) - (a?.marketValueKRW || 0)) || String(a?.ticker || '').localeCompare(String(b?.ticker || '')));

    // ── 월별 포트폴리오 가치 계산 ────────────────────────────────
    // 각 월말 state × 해당 월 역사적 가격 및 해당 월 역사적 환율
    // ?debug=1 숫자 대조용: 지정 월의 월말 평가 내역(현금·종목별 수량·가격·환율)
    const debugMonth = filters.debugMonth ? String(filters.debugMonth) : '';
    let debugBreakdown: any = null;

    const monthly = analyzeMonths.map(mm => {
      const state = monthlyStates[mm];
      if (!state) return { month: mm, marketValueKRW: 0, netInvestmentKRW: 0, returnPct: 0 };
      const bd: any[] | null = mm === debugMonth ? [] : null;

      let val = 0;
      Object.entries(state.cashFX).forEach(([region, amt]) => {
        const r = resolveMonthlyRate(region, mm);
        val += amt * r;
        if (bd && Math.abs(amt) > 0.001) bd.push({ key: 'CASH:' + region, kind: 'cash', name: region + ' 현금', qty: amt, price: 1, rate: r, valueKRW: amt * r, source: '' });
      });
      Object.entries(state.positions).forEach(([t, p]) => {
        if (p.qty < 0.0001) return;
        let price = priceMap[t]?.[mm] || 0;
        // 채권 ISIN: 역사적 가격 미지원 → 매입 평균단가로 대체 (평가손익 0% 표시)
        if (price === 0 && isKoreanBondISIN(t)) {
          price = (p.buyQty + p.splitAdj) > 0 ? p.buyCostFX / (p.buyQty + p.splitAdj) : 0;
        }
        // 당월(mm===nowMM) 또는 월 초(1~5일)에 직전월 Yahoo 미확정 → currentPrice 폴백
        const isLastMonth = mm === analyzeMonths[analyzeMonths.length - 1];
        if (price === 0 && (mm === nowMM || (todayDay <= 5 && isLastMonth))) {
          price = currentPrice[t] || 0;
        }
        if (price > 0) val += price * p.qty * resolveMonthlyRate(p.region, mm);
        if (bd) {
          const src = priceMap[t]?.[mm] ? '월봉' : price > 0 ? (isKoreanBondISIN(t) ? '매입단가' : '현재가') : '가격 없음(제외)';
          bd.push({ key: t, kind: 'stock', name: p.name || t, qty: p.qty, price, rate: resolveMonthlyRate(p.region, mm), valueKRW: price > 0 ? price * p.qty * resolveMonthlyRate(p.region, mm) : 0, source: src });
        }
      });
      if (bd) debugBreakdown = { month: mm, items: bd, totalKRW: val };

      const netInv = state.netDepositKRW;
      return {
        month: mm,
        marketValueKRW:   Math.round(val),
        netInvestmentKRW: Math.round(netInv),
        returnPct: netInv > 0 ? (val - netInv) / netInv * 100 : 0,
      };
    });

    // ── 지수 수익률 (첫 월 기준 누적 %) ────────────────────────
    const indices: Record<string, { month: string; returnPct: number }[]> = {};
    indexHistory.forEach(({ name, data }) => {
      const filtered = data.filter(d => analyzeMonths.includes(d.month));
      if (filtered.length === 0) { indices[name] = []; return; }
      const base = filtered[0].close;
      indices[name] = filtered.map(d => ({
        month:     d.month,
        returnPct: base > 0 ? (d.close - base) / base * 100 : 0,
      }));
    });

    // ── YTD / MTD 포트폴리오 손익 ──────────────────────────────────────
    // YTD = 현재 평가손익 - 기준월 평가손익
    //     = (현재 평가액 - 현재 순투자액) - (기준월 평가액 - 기준월 순투자액)
    // → 기간 중 입출금이 있어도 순수 운용 성과만 측정
    const prevYearDecEntry = monthly.find(m => m.month === prevYearDec);
    const prevMonthEntry   = monthly.find(m => m.month === prevMonth);
    const curVal    = summary.marketValueKRW;
    const curPnlKRW = curVal - netInvKRW; // 현재 평가손익

    const ytd = prevYearDecEntry && prevYearDecEntry.marketValueKRW > 0 ? (() => {
      const startPnlKRW = prevYearDecEntry.marketValueKRW - prevYearDecEntry.netInvestmentKRW;
      const pnlKRW      = curPnlKRW - startPnlKRW;
      return {
        startValueKRW : prevYearDecEntry.marketValueKRW,
        startNetInvKRW: prevYearDecEntry.netInvestmentKRW,
        startPnlKRW   : Math.round(startPnlKRW),
        pnlKRW        : Math.round(pnlKRW),
        pnlPct        : prevYearDecEntry.marketValueKRW > 0
                          ? pnlKRW / prevYearDecEntry.marketValueKRW * 100 : 0,
      };
    })() : null;

    const mtd = prevMonthEntry && prevMonthEntry.marketValueKRW > 0 ? (() => {
      const startPnlKRW = prevMonthEntry.marketValueKRW - prevMonthEntry.netInvestmentKRW;
      const pnlKRW      = curPnlKRW - startPnlKRW;
      return {
        startValueKRW : prevMonthEntry.marketValueKRW,
        startNetInvKRW: prevMonthEntry.netInvestmentKRW,
        startPnlKRW   : Math.round(startPnlKRW),
        pnlKRW        : Math.round(pnlKRW),
        pnlPct        : prevMonthEntry.marketValueKRW > 0
                          ? pnlKRW / prevMonthEntry.marketValueKRW * 100 : 0,
      };
    })() : null;

    // Daily 손익: 과거 월 조회 시에는 전일 시세가 오늘 기준이므로 N/A 처리 (현재 월 조회 시에만 유효)
    const daily = !isHistorical && yesterdayValueKRW > 0 ? {
      startValueKRW: Math.round(yesterdayValueKRW),
      pnlKRW       : Math.round(curVal - yesterdayValueKRW),
      pnlPct       : (curVal - yesterdayValueKRW) / yesterdayValueKRW * 100,
    } : null;

    // ── 월별 수익금액 차트용 기준월 누적손익 ─────────────────────────
    let basePnl = 0;
    const baseState = monthlyStates[baseMM];
    if (baseState && allMonths.includes(baseMM)) {
      let baseVal = 0;
      Object.entries(baseState.cashFX).forEach(([region, amt]) => {
        baseVal += amt * resolveMonthlyRate(region, baseMM);
      });
      Object.entries(baseState.positions).forEach(([t, p]) => {
        if (p.qty < 0.0001) return;
        const price = (priceMap[t]?.[baseMM]) || evalPrice[t] || 0;
        if (price > 0) baseVal += price * p.qty * resolveMonthlyRate(p.region, baseMM);
      });
      basePnl = Math.round(baseVal - baseState.netDepositKRW);
    }

    const divDetail = Object.fromEntries(
      Object.entries(divDetailMap).map(([yr, months]) => [
        yr,
        Object.fromEntries(
          Object.entries(months).map(([mo, tickers]) => [
            mo,
            Object.fromEntries(
              Object.entries(tickers).map(([tk, v]) => [
                tk,
                { divKRW: Math.round(v.divKRW), qty: v.qty },
              ])
            ),
          ])
        ),
      ])
    );

    const resultsByAccount = Object.entries(accountStates).map(([accName, aState]) => {
      let mkt = 0;
      Object.entries(aState.cashFX).forEach(([region, amt]) => {
        mkt += amt * resolveRate(region);
      });
      Object.entries(aState.positions).forEach(([t, p]) => {
        if (p.qty < 0.0001) return;
        mkt += (evalPrice[t] || 0) * p.qty * resolveRate(p.region);
      });
      return {
        accountName: accName,
        summary: {
          netInvestmentKRW: Math.round(aState.netDepositKRW),
          marketValueKRW: Math.round(mkt),
        }
      };
    });

    return NextResponse.json({ success: true, debugBreakdown, summary: { ...summary, ytd, mtd, daily }, monthly, indices, stocks, dividends, divDetail, tickerMonthlyDivKRW, basePnl, foreignTaxByYear, resultsByAccount });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 500 });
  }
}
