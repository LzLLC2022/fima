/**
 * ============================================================
 * performance.ts — 일별 평가액 기반 기간 수익률(TWR·XIRR·MDD) 계산
 * ============================================================
 *
 * ▶ 왜 필요한가
 *   리포트의 YTD 수익률은 "연초 평가액 대비 평가손익 변화"라서, 연중에 큰 금액을
 *   입금하면 비율이 왜곡된다. 입출금 영향을 뺀 운용 성과는 TWR(시간가중수익률)로,
 *   "내 돈이 연 몇 %로 불어났나"는 XIRR(연환산 내부수익률)로 본다.
 *
 * ▶ 계산 흐름
 *   1. Ledger를 날짜순으로 재생해 매일의 현금(지역별)과 종목 수량을 만든다.
 *   2. 종목별 일별 종가(한국: 네이버 siseJson, 그 외: 야후)와 일별 환율(야후)을 곱해
 *      하루 평가액(KRW, 현금 포함)을 구한다.
 *   3. 외부 입출금(Name='투자금'인 Deposit/Withdraw — 리포트 순투자액과 같은 기준)을
 *      그날의 현금흐름(flow)으로 기록한다. 배당·이자·자동환전은 외부 흐름이 아니다.
 *   4. TWR: 하루 수익률 r_d = V_d / (V_{d-1} + F_d) − 1 (입출금은 그날 시작 시점에
 *      발생한 것으로 본다)을 곱해 이어 붙인다.
 *   5. XIRR: 기간 시작 평가액을 투자(−), 기간 중 입금(−)/출금(+), 기간 끝 평가액(+)으로
 *      놓고 연환산 내부수익률을 구한다.
 *
 * ▶ 가격 처리 규칙
 *   - 해당 날짜 이전 가장 최근 종가를 쓴다(주말·휴일은 직전 거래일).
 *   - 시세가 없는 구간(상장 전 데이터 없음, 채권 ISIN 등)은 그 종목의 직전 거래 단가를 쓴다.
 *   - 야후 종가는 액면분할이 소급 반영되어 있으므로, Ledger의 Split 기록과 맞도록
 *     분할일 이전 가격을 분할 비율만큼 되돌린다(un-adjust).
 * ============================================================
 */

import { yahooBarDate } from '@/lib/yahooDate';

/** value: 그날 평가액(KRW, 현금 포함) · flow: 외부 입출금(입금 +) · div: 그날 받은 현금 배당(세금·수수료 뺀 KRW) */
export type DailyPoint = { date: string; value: number; flow: number; div?: number };

/** 종목별 누적 기여(KRW): 그날 평가액 + 지금까지 그 종목에서 나간·들어온 현금(매도·배당 +, 매수 −). 두 날짜의 차이가 그 기간의 기여 */
export type ContribSnapshot = Record<string, { name: string; c: number }>;

export interface LedgerCols {
  date: number; ao: number; acct: number; region: number; asset: number; ticker: number;
  name: number; trade: number; price: number; rate: number; qty: number; div: number;
  tax: number; charge: number;
}

export type PriceSeries = Map<string, number>; // 'YYYY-MM-DD' → 종가

export type BreakdownItem = {
  key: string; kind: 'cash' | 'stock'; name: string; qty: number; price: number; rate: number;
  valueKRW: number; source: string;
};

// ── 날짜 유틸 ───────────────────────────────────────────────────────
export function dateKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
export function kstToday(): string {
  return dateKey(new Date(Date.now() + 9 * 3600 * 1000));
}
export function addDays(key: string, n: number): string {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return dateKey(d);
}
function daysBetween(a: string, b: string): number {
  return (new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / 86400000;
}
function parseLedgerDate(raw: any): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const d = typeof raw === 'number' ? new Date((raw - 25569) * 86400 * 1000) : new Date(String(raw));
  return isNaN(d.getTime()) ? null : dateKey(d);
}

export function isKoreanBondISIN(t: string): boolean {
  return /^KR[A-Z0-9]{10}$/i.test(t.trim());
}
export function isKoreanStockCode(t: string): boolean {
  const c = t.trim().toUpperCase().split('.')[0];
  if (c.length === 12 && c.startsWith('KR')) return false;
  return /^[0-9A-Z]{6}$/.test(c) && /\d/.test(c);
}

// ── Ledger 파싱 ─────────────────────────────────────────────────────
export function ledgerColumns(headerRow: any[]): LedgerCols {
  const h = headerRow.map((x: any) => String(x ?? '').trim().toLowerCase());
  const c = (n: string) => h.indexOf(n);
  return {
    date: c('date'), ao: c('account owner'), acct: c('account'), region: c('region'),
    asset: c('asset type'), ticker: c('ticker'), name: c('name'), trade: c('trade'),
    price: c('price'), rate: c('currency'), qty: c('quantity'), div: c('dividend'),
    tax: c('tax'), charge: c('charge'),
  };
}

type Tx = {
  date: string | null; region: string; asset: string; ticker: string; name: string;
  t: string; price: number; rate: number; qty: number; div: number; tax: number; charge: number;
};

function toTx(row: any[], k: LedgerCols): Tx {
  const n = (i: number) => (i >= 0 ? Number(row[i]) || 0 : 0);
  const s = (i: number) => (i >= 0 ? String(row[i] ?? '').trim() : '');
  return {
    date: parseLedgerDate(k.date >= 0 ? row[k.date] : null),
    region: s(k.region), asset: s(k.asset), ticker: s(k.ticker).toUpperCase(), name: s(k.name),
    t: s(k.trade).toLowerCase().replace(/[-\s]/g, ''),
    price: n(k.price), rate: n(k.rate), qty: n(k.qty), div: n(k.div), tax: n(k.tax), charge: n(k.charge),
  };
}

/** 리포트(portfolio-analysis)와 같은 행 필터: 빈 Account Owner는 구 데이터 호환으로 포함 */
export function filterLedgerRows(rows: any[][], k: LedgerCols, f: { accountOwner?: string; account?: string }): any[][] {
  return rows.filter(row => {
    if (f.accountOwner && k.ao >= 0) {
      const ao = String(row[k.ao] ?? '').trim();
      if (ao && ao !== f.accountOwner) return false;
    }
    if (f.account && k.acct >= 0 && String(row[k.acct] ?? '').trim() !== f.account) return false;
    return true;
  });
}

/** 평가에 필요한 종목 목록(지역 포함)과 첫 거래일 */
export function scanLedger(rows: any[][], k: LedgerCols) {
  const tickers: Record<string, string> = {}; // ticker → region
  const regions = new Set<string>();
  let first: string | null = null;
  for (const row of rows) {
    const tx = toTx(row, k);
    if (tx.region) regions.add(tx.region);
    if (tx.date && (!first || tx.date < first)) first = tx.date;
    if (tx.ticker && tx.asset.toLowerCase() !== 'cash') tickers[tx.ticker] = tx.region;
  }
  return { tickers, regions: Array.from(regions), firstDate: first };
}

// ── 일별 평가액 계산 (순수 함수) ─────────────────────────────────────
export function buildDailySeries(opts: {
  rows: any[][];
  cols: LedgerCols;
  currencyMap: Record<string, string>;       // region → currency
  prices: Record<string, PriceSeries>;       // ticker → 일별 종가 (현지통화)
  fx: Record<string, PriceSeries>;           // currency → 일별 환율 (KRW)
  endDate?: string;                          // 기본: KST 오늘
  todayPrices?: Record<string, number>;      // 마지막 날 현재가 덮어쓰기(선택)
  breakdownDate?: string;                    // 이 날짜의 평가 내역을 breakdownOut에 담음(숫자 대조용)
  breakdownOut?: BreakdownItem[];
  contribDates?: string[];                   // 이 날짜들의 종목별 누적 기여를 contribOut에 담음
  contribOut?: Record<string, ContribSnapshot>;
}): DailyPoint[] {
  const { cols, currencyMap, prices, fx } = opts;
  const txs = opts.rows.map(r => toTx(r, cols));
  // 날짜 없는 행은 맨 앞(시작 전)에 적용 — 리포트와 동일
  const undated = txs.filter(t => !t.date);
  const dated = txs.filter(t => t.date).sort((a, b) => (a.date! < b.date! ? -1 : a.date! > b.date! ? 1 : 0));
  if (dated.length === 0) return [];

  const start = dated[0].date!;
  const end = opts.endDate || kstToday();

  const cash: Record<string, number> = {};
  const qty: Record<string, number> = {};
  const lastTradePx: Record<string, number> = {};
  const tkRegion: Record<string, string> = {};
  const tkName: Record<string, string> = {};
  const latestRate: Record<string, number> = {};
  const cum: Record<string, number> = {};     // 종목별 누적 현금 출입(KRW)
  let dayDiv = 0;                             // 그날 받은 현금 배당(KRW)

  const apply = (tx: Tx): number => {
    // 반환값: 외부 현금흐름(KRW, 입금 +, 출금 −)
    const { region, t, price, rate, div, tax, charge } = tx;
    const q = tx.qty;
    if (!(region in cash)) cash[region] = 0;
    const effRate = rate > 0 ? rate : (latestRate[region] || 1);
    if (rate > 0) latestRate[region] = rate;
    const isExternal = tx.name === '투자금';
    let flow = 0;

    if (t.startsWith('dep')) {
      cash[region] += price - tax - charge;
      if (isExternal) flow += Math.floor((price - tax - charge) * effRate);
    } else if (t.startsWith('with')) {
      cash[region] -= price + tax + charge;
      if (isExternal) flow -= Math.floor((price + tax + charge) * effRate);
    } else if (t === 'buy') {
      if (tx.asset.toLowerCase() === 'cash') cash[region] += price * (q || 1);
      else cash[region] -= price * q + charge;
    } else if (t === 'sell') {
      cash[region] += price * q - tax - charge;
    } else if (t.startsWith('div') && !t.includes('stock')) {
      cash[region] += (div || price) - tax - charge;
      if (tx.date) dayDiv += ((div || price) - tax - charge) * effRate;
    } else if (t.includes('stock')) {
      cash[region] += (div || 0) - price * q - charge - tax;
    }

    const tk = tx.ticker;
    if (!tk || tx.asset.toLowerCase() === 'cash') return flow;
    tkRegion[tk] = region;
    if (tx.name && !tkName[tk]) tkName[tk] = tx.name;
    if (!(tk in qty)) qty[tk] = 0;
    if (!(tk in cum)) cum[tk] = 0;
    if (t === 'buy') cum[tk] -= (price * q + charge) * effRate;
    else if (t === 'sell') cum[tk] += (price * q - tax - charge) * effRate;
    else if (t.startsWith('div') && !t.includes('stock')) cum[tk] += ((div || price) - tax - charge) * effRate;
    else if (t.startsWith('div') && t.includes('stock')) cum[tk] += ((div || 0) - price * q - charge - tax) * effRate;
    if (t === 'buy' || (t.startsWith('div') && t.includes('stock'))) {
      qty[tk] += q;
      if (price > 0) lastTradePx[tk] = price;
    } else if (t === 'sell') {
      qty[tk] -= q;
      if (price > 0) lastTradePx[tk] = price;
    } else if (t === 'split') {
      // 분할: 수량 증가 → 직전 거래 단가도 비례 조정
      const before = qty[tk];
      qty[tk] += q;
      if (before > 0 && lastTradePx[tk]) lastTradePx[tk] = lastTradePx[tk] * before / qty[tk];
    } else if (t === 'merge' || t === 'reversesplit') {
      const before = qty[tk];
      qty[tk] -= q;
      if (qty[tk] > 0 && lastTradePx[tk]) lastTradePx[tk] = lastTradePx[tk] * before / qty[tk];
    }
    return flow;
  };

  // 정렬된 가격 시리즈에서 "날짜 이하 가장 최근 값"을 빠르게 찾기 위한 커서
  const makeCursor = (series: PriceSeries | undefined) => {
    const keys = series ? Array.from(series.keys()).sort() : [];
    let i = -1;
    return (day: string): number => {
      while (i + 1 < keys.length && keys[i + 1] <= day) i++;
      return i >= 0 ? series!.get(keys[i])! : 0;
    };
  };
  const priceCursor: Record<string, (d: string) => number> = {};
  const fxCursor: Record<string, (d: string) => number> = {};
  const px = (tk: string, day: string) => {
    if (!priceCursor[tk]) priceCursor[tk] = makeCursor(prices[tk]);
    return priceCursor[tk](day);
  };
  const rateOf = (region: string, day: string) => {
    const cur = currencyMap[region] || 'KRW';
    if (cur === 'KRW') return 1;
    if (!fxCursor[cur]) fxCursor[cur] = makeCursor(fx[cur]);
    return fxCursor[cur](day) || latestRate[region] || 1;
  };

  // 날짜 없는 입출금도 리포트 순투자액에 들어가므로, 첫날의 외부 흐름으로 잡는다
  let undatedFlow = 0;
  undated.forEach(tx => { undatedFlow += apply(tx); });

  const out: DailyPoint[] = [];
  let ti = 0;
  const snapDays = new Set(opts.contribDates || []);
  for (let day = start; day <= end; day = addDays(day, 1)) {
    let flow = day === start ? undatedFlow : 0;
    dayDiv = 0;
    while (ti < dated.length && dated[ti].date! <= day) flow += apply(dated[ti++]);
    const snap: ContribSnapshot | null = opts.contribOut && snapDays.has(day) ? {} : null;

    // 시세 커서는 매일 전진시켜야 하므로 보유 여부와 무관하게 호출
    let value = 0;
    const bd = opts.breakdownOut && day === opts.breakdownDate ? opts.breakdownOut : null;
    for (const region of Object.keys(cash)) {
      const r = rateOf(region, day);
      value += cash[region] * r;
      if (bd && Math.abs(cash[region]) > 0.001) bd.push({ key: 'CASH:' + region, kind: 'cash', name: region + ' 현금', qty: cash[region], price: 1, rate: r, valueKRW: cash[region] * r, source: '' });
    }
    for (const tk of Object.keys(qty)) {
      const p = px(tk, day);
      if (qty[tk] <= 0.0000001) continue;
      let price = p > 0 ? p : (lastTradePx[tk] || 0);
      if (day === end && opts.todayPrices && opts.todayPrices[tk] > 0) price = opts.todayPrices[tk];
      const r = rateOf(tkRegion[tk] || '', day);
      value += qty[tk] * price * r;
      if (snap) snap[tk] = { name: tkName[tk] || tk, c: (cum[tk] || 0) + qty[tk] * price * r };
      if (bd) bd.push({ key: tk, kind: 'stock', name: tkName[tk] || tk, qty: qty[tk], price, rate: r, valueKRW: qty[tk] * price * r, source: p > 0 ? '일봉' : '직전 거래 단가' });
    }
    if (snap) {
      // 다 판 종목도 누적 현금 출입은 남는다
      Object.keys(cum).forEach(tk => { if (!snap[tk]) snap[tk] = { name: tkName[tk] || tk, c: cum[tk] }; });
      opts.contribOut![day] = snap;
    }
    out.push({ date: day, value: Math.round(value), flow, div: Math.round(dayDiv) });
  }
  return out;
}

// ── 지표 계산 ───────────────────────────────────────────────────────
/** 기간 시작 직전 평가액(시작일 전날 종가 기준). 시작일이 첫 날 이전이면 0 */
function valueBefore(points: DailyPoint[], start: string): number {
  let v = 0;
  for (const p of points) {
    if (p.date >= start) break;
    v = p.value;
  }
  return v;
}

/** 누적 TWR 지수(첫 유효일 1.0) */
export function twrIndex(points: DailyPoint[]): { date: string; index: number }[] {
  const out: { date: string; index: number }[] = [];
  let idx = 1, prev = 0;
  for (const p of points) {
    const base = prev + p.flow;
    if (base > 0 && prev + p.flow !== 0) idx *= p.value / base;
    out.push({ date: p.date, index: idx });
    prev = p.value;
  }
  return out;
}

export function periodTWR(points: DailyPoint[], start: string, end: string): number | null {
  let idx = 1, prev = valueBefore(points, start), n = 0;
  for (const p of points) {
    if (p.date < start) continue;
    if (p.date > end) break;
    const base = prev + p.flow;
    if (base > 0) { idx *= p.value / base; n++; }
    prev = p.value;
  }
  return n > 0 ? idx - 1 : null;
}

/** 최대낙폭(MDD): TWR 지수의 고점 대비 최대 하락률(음수) */
export function periodMDD(points: DailyPoint[], start: string, end: string): number | null {
  let idx = 1, prev = valueBefore(points, start), peak = 1, mdd = 0, n = 0;
  for (const p of points) {
    if (p.date < start) continue;
    if (p.date > end) break;
    const base = prev + p.flow;
    if (base > 0) { idx *= p.value / base; n++; }
    prev = p.value;
    if (idx > peak) peak = idx;
    const dd = idx / peak - 1;
    if (dd < mdd) mdd = dd;
  }
  return n > 0 ? mdd : null;
}

/** 연환산 XIRR. 기간이 짧아(30일 미만) 연환산이 과장되면 null */
export function periodXIRR(points: DailyPoint[], start: string, end: string): number | null {
  const flows: { t: number; amt: number }[] = [];
  const v0 = valueBefore(points, start);
  let first: string | null = null, last: DailyPoint | null = null;
  for (const p of points) {
    if (p.date < start) continue;
    if (p.date > end) break;
    if (!first) first = p.date;
    last = p;
  }
  if (!first || !last) return null;
  const t0 = first;
  if (v0 > 0) flows.push({ t: 0, amt: -v0 });
  for (const p of points) {
    if (p.date < start || p.date > end || !p.flow) continue;
    flows.push({ t: daysBetween(t0, p.date) / 365, amt: -p.flow });
  }
  flows.push({ t: daysBetween(t0, last.date) / 365, amt: last.value });
  if (daysBetween(t0, last.date) < 30) return null;
  if (!flows.some(f => f.amt < 0) || !flows.some(f => f.amt > 0)) return null;

  const npv = (r: number) => flows.reduce((s, f) => s + f.amt / Math.pow(1 + r, f.t), 0);
  // 이분법(−99% ~ +1000%)
  let lo = -0.99, hi = 10, flo = npv(lo), fhi = npv(hi);
  if (flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2, fm = npv(mid);
    if (Math.abs(fm) < 1e-6 || hi - lo < 1e-10) return mid;
    if (flo * fm < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

/** 지수(벤치마크) 기간 수익률: 시작일 직전 종가 → 종료일 이전 마지막 종가 */
export function seriesReturn(series: PriceSeries | undefined, start: string, end: string): number | null {
  if (!series || series.size === 0) return null;
  const keys = Array.from(series.keys()).sort();
  let s: number | null = null, e: number | null = null;
  for (const k of keys) {
    if (k < start) s = series.get(k)!;
    if (k <= end) e = series.get(k)!;
  }
  if (s === null) { // 시작일 이전 데이터가 없으면 기간 내 첫 종가
    const k = keys.find(x => x >= start && x <= end);
    s = k ? series.get(k)! : null;
  }
  return s && e ? e / s - 1 : null;
}

/** 표준 기간(1M·3M·YTD·1Y·3Y·전체)의 시작일 */
export function standardPeriods(firstDate: string, end: string): { key: string; label: string; start: string }[] {
  const e = new Date(end + 'T00:00:00Z');
  const back = (months: number) => {
    const d = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() - months, e.getUTCDate()));
    return addDays(dateKey(d), 1);
  };
  const list = [
    { key: '1M', label: '1개월', start: back(1) },
    { key: '3M', label: '3개월', start: back(3) },
    { key: 'YTD', label: '올해(YTD)', start: `${e.getUTCFullYear()}-01-01` },
    { key: '1Y', label: '1년', start: back(12) },
    { key: '3Y', label: '3년', start: back(36) },
    { key: 'ALL', label: '전체', start: firstDate },
  ];
  // 첫 거래일보다 앞선 기간은 의미 없음(전체와 같아짐) → 제외. 단 YTD·전체는 유지
  return list.filter(p => p.key === 'ALL' || p.key === 'YTD' || p.start >= firstDate);
}

// ── 시세 조회 ───────────────────────────────────────────────────────
const YAHOO_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Referer': 'https://finance.yahoo.com/',
};

/** 야후 일별 종가(분할 소급 조정을 되돌린 실제 거래 가격) */
export async function fetchYahooDaily(symbol: string, from: string): Promise<PriceSeries | null> {
  const p1 = Math.floor(new Date(from + 'T00:00:00Z').getTime() / 1000) - 10 * 86400;
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  for (const host of ['query2', 'query1']) {
    try {
      const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`
        + `?interval=1d&period1=${p1}&period2=${p2}&events=split`;
      const res = await fetch(url, { headers: YAHOO_HEADERS });
      if (!res.ok) continue;
      const json = await res.json();
      const r = json?.chart?.result?.[0];
      if (!r) continue;
      const ts: number[] = r.timestamp || [];
      const cl: (number | null)[] = r.indicators?.quote?.[0]?.close || [];
      const off = Number(r.meta?.gmtoffset) || 0;
      const splits: { ts: number; ratio: number }[] = Object.values(r.events?.splits || {})
        .map((s: any) => ({ ts: Number(s.date), ratio: (Number(s.numerator) || 1) / (Number(s.denominator) || 1) }))
        .filter(s => s.ratio > 0 && s.ratio !== 1);
      const out: PriceSeries = new Map();
      ts.forEach((t, i) => {
        let c = Number(cl[i]);
        if (!c || !isFinite(c)) return;
        for (const s of splits) if (t < s.ts) c *= s.ratio;
        out.set(yahooBarDate(t, off), c);
      });
      return out.size ? out : null;
    } catch { /* 다음 호스트 */ }
  }
  return null;
}

/** 네이버 일별 종가(한국 6자리 코드) */
export async function fetchNaverDaily(code: string, from: string): Promise<PriceSeries | null> {
  const ymd = (k: string) => k.replace(/-/g, '');
  const url = `https://api.finance.naver.com/siseJson.naver?symbol=${code}&requestType=1`
    + `&startTime=${ymd(addDays(from, -10))}&endTime=${ymd(addDays(kstToday(), 1))}&timeframe=day`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Referer': 'https://finance.naver.com' } });
    if (!res.ok) return null;
    const text = (await res.text()).trim().replace(/^﻿/, '');
    let rows: any[][];
    try { rows = JSON.parse(text); } catch { rows = JSON.parse(text.replace(/'/g, '"')); }
    const out: PriceSeries = new Map();
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 5) continue;
      const d = String(r[0]).replace(/\D/g, '');
      const c = Number(r[4]);
      if (d.length === 8 && c > 0) out.set(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, c);
    }
    return out.size ? out : null;
  } catch {
    return null;
  }
}

export const FX_TICKERS: Record<string, string> = {
  USD: 'KRW=X', EUR: 'EURKRW=X', JPY: 'JPYKRW=X', GBP: 'GBPKRW=X', HKD: 'HKDKRW=X',
  CNY: 'CNYKRW=X', AUD: 'AUDKRW=X', CAD: 'CADKRW=X', CHF: 'CHFKRW=X', SGD: 'SGDKRW=X',
};

export const BENCHMARKS: { key: string; label: string; symbol: string }[] = [
  { key: 'KOSPI', label: 'KOSPI', symbol: '^KS11' },
  { key: 'SP500', label: 'S&P500', symbol: '^GSPC' },
  { key: 'NASDAQ', label: 'NASDAQ', symbol: '^IXIC' },
];

/** 동시 요청 수를 제한해 순서대로 실행 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 종목 일별 시세. 채권 ISIN은 null(거래 단가 사용).
 * 한국 코드는 야후 .KS → .KQ 우선. 네이버 siseJson은 수정주가(분배금·주식배당을 과거로 소급 반영)라
 * 원장 수량과 곱하면 과거 평가액이 낮아지므로, 야후에 없는 종목에만 쓴다.
 */
export async function fetchTickerDaily(ticker: string, from: string): Promise<PriceSeries | null> {
  if (isKoreanBondISIN(ticker)) return null;
  if (isKoreanStockCode(ticker)) {
    const code = ticker.split('.')[0];
    return (await fetchYahooDaily(`${code}.KS`, from))
      || (await fetchYahooDaily(`${code}.KQ`, from))
      || (await fetchNaverDaily(code, from));
  }
  return fetchYahooDaily(ticker, from);
}
