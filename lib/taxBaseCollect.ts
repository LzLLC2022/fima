/**
 * ============================================================
 * taxBaseCollect.ts — ETF 과세표준액을 운용사 사이트에서 바로 수집
 * ============================================================
 *
 * 매일 도는 scripts/scrape_tax_base.js 가 놓친 달을 종목 상세 팝업에서 다시 수집할 때 쓴다.
 * 종목별 운용사·상품 ID는 tax_base_sources.json 을 스크립트와 함께 쓴다.
 * 최근 약 20회분(1년 TTM 계산에 충분)만 가져온다.
 * ============================================================
 */
import sources from '@/lib/tax_base_sources.json';

export type TaxBaseEntry = { dividend: number; taxBase: number };
/** 키는 지급 기준월 YYYYMM */
export type TaxBaseMonths = Record<string, TaxBaseEntry>;

type Source = { provider: string; id?: string; isin?: string; name: string };

const TIMEOUT_MS = 10000;

export function cleanTaxBaseTicker(ticker: string): string {
  return String(ticker ?? '').trim().toUpperCase().split('.')[0];
}

function getSource(ticker: string): Source | null {
  const key = cleanTaxBaseTicker(ticker);
  if (!Object.prototype.hasOwnProperty.call(sources, key)) return null;
  const s = (sources as Record<string, Source>)[key];
  return s.id === 'TODO' ? null : s;
}

/** 재수집할 수 있는 종목인지(운용사 상품 ID가 등록돼 있는지) */
export function canCollectTaxBase(ticker: string): boolean {
  return getSource(ticker) !== null;
}

/** 빈 값을 0으로 읽지 않도록 숫자가 아니면 null */
function toNum(v: unknown): number | null {
  const s = String(v ?? '').replace(/,/g, '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function add(out: TaxBaseMonths, date: unknown, dividend: unknown, taxBase: unknown) {
  const month = String(date ?? '').replace(/\D/g, '').slice(0, 6);
  const d = toNum(dividend), t = toNum(taxBase);
  if (/^20\d{2}(0[1-9]|1[0-2])$/.test(month) && d !== null && t !== null) out[month] = { dividend: d, taxBase: t };
}

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}
const getJson = async (url: string) => (await request(url)).json();

/** 운용사에서 월별 과세표준액을 가져온다. 접속 실패는 예외, 자료가 없으면 빈 객체 */
export async function collectTaxBase(ticker: string): Promise<TaxBaseMonths> {
  const src = getSource(ticker);
  if (!src) throw new Error('재수집을 지원하지 않는 종목입니다.');
  const out: TaxBaseMonths = {};

  if (src.provider === 'TIGER') {
    const pages = await Promise.all([1, 2].map(async p => (await request(
      'https://investments.miraeasset.com/tigeretf/ko/product/search/detail/refDivAjax.ajax',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `ksdFund=${src.isin}&pageIndex=${p}`,
      },
    )).text()));
    for (const tr of pages.join('').split(/<\/tr>/i)) {
      const td = (tr.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || []).map(x => x.replace(/<[^>]+>/g, ''));
      if (td.length >= 4) add(out, td[0], td[2], td[3]);
    }
  } else if (src.provider === 'KODEX') {
    const j = await getJson(`https://m.samsungfund.com/api/v1/kodex/divid-info.do?id=${src.id}`);
    for (const i of j?.dividList || []) add(out, i.basicD, i.dividA, i.taxDividA);
  } else if (src.provider === 'PLUS') {
    const pages = await Promise.all([0, 1].map(p =>
      getJson(`https://www.plusetf.co.kr/api/v1/product/dividend/list?n=${src.id}&page=${p}`)));
    for (const i of pages.flatMap(j => j?.content || [])) add(out, i.wkdate, i.dividend, i.taxBase);
  } else if (src.provider === 'SOL') {
    const j = await getJson(`https://www.soletf.com/api/etf/pds/dividend/${src.id}`);
    for (const i of j?.items || []) add(out, i.WORK_DT, i.DIVIDEND_PRI, i.WEEK_PRI);
  } else if (src.provider === 'ACE') {
    const j = await getJson(`https://papi.aceetf.co.kr/api/funds/${src.id}/dividend?page=1`);
    for (const i of j?.dividendList || []) add(out, i.std_DT, i.dividend_PRI, i.tax_PRI);
  }
  return out;
}
