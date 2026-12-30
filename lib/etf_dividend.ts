import { canCollectTaxBase, cleanTaxBaseTicker, type TaxBaseEntry } from '@/lib/taxBaseCollect';
import { readTaxBaseStore } from '@/lib/taxBaseStore';

/**
 * 배당락일이 속한 달의 과세표준액. 수집된 값이 없으면 null(0원과 구분).
 * 매일 수집하는 tax_base.json → 팝업에서 재수집해 시트에 저장한 값 순으로 찾는다.
 */
export async function getTaxBaseInfo(ticker: string, exDate: string): Promise<TaxBaseEntry | null> {
  const cleanTicker = cleanTaxBaseTicker(ticker);
  const targetMonth = exDate.substring(0, 7).replace('-', '');

  try {
    let taxBaseData: any = {};
    const res = await fetch('https://fima.lim.kr/data/tax_base.json?v=2', { next: { revalidate: 3600 } } as any);
    if (res.ok) {
      taxBaseData = await res.json();
    } else {
      const fallback = await fetch('https://raw.githubusercontent.com/LzLLC2022/fima/main/public/data/tax_base.json?v=2');
      if (fallback.ok) taxBaseData = await fallback.json();
    }
    const found = taxBaseData[cleanTicker]?.data?.[targetMonth];
    if (found !== undefined) return found; // { dividend, taxBase }
  } catch (e) {
    console.error('Failed to load tax_base.json:', e);
  }

  if (!canCollectTaxBase(cleanTicker)) return null;
  return (await readTaxBaseStore())[cleanTicker]?.[targetMonth] ?? null;
}
