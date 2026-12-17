/**
 * ============================================================
 * assetClass.ts — 자산군 분류(현금·성장주·지수·인컴/커버드콜·채권)
 * ============================================================
 *
 * 종목의 자산군은 사용자가 Holdings 시트에서 정한다. 시트에 값이 없으면
 * 아래 규칙으로 기본값을 추정한다(이름·티커 기준). 규칙 순서가 중요하다:
 *   1) 현금  2) 인컴·커버드콜(이름에 '국채'가 있어도 커버드콜이면 인컴)
 *   3) 채권  4) 지수  5) 나머지는 성장주
 * ============================================================
 */

export const ASSET_CLASSES = ['현금', '성장주', '지수', '인컴·커버드콜', '채권'] as const;
export type AssetClass = typeof ASSET_CLASSES[number];

const INCOME_TICKERS = new Set([
  // YieldMax·커버드콜·인컴 ETF
  'TLTW', 'CONY', 'MSTY', 'NVDY', 'TSLY', 'APLY', 'AMZY', 'GOOY', 'OARK', 'ULTY', 'YMAX', 'YMAG',
  'JEPI', 'JEPQ', 'QYLD', 'XYLD', 'RYLD', 'DIVO', 'SVOL', 'SPYI', 'QQQI',
  // 배당·리츠·인프라
  'SCHD', 'VYM', 'DGRO', 'O', 'VNQ', 'PFF',
]);
const BOND_TICKERS = new Set(['TLT', 'IEF', 'SHY', 'BND', 'AGG', 'TMF', 'EDV', 'GOVT', 'VGLT', 'SGOV', 'BIL', 'LQD', 'HYG']);
const INDEX_TICKERS = new Set(['SPY', 'VOO', 'IVV', 'SPLG', 'QQQ', 'QQQM', 'VTI', 'DIA', 'IWM', 'VT', 'VEA', 'VWO', 'EFA', 'TQQQ', 'UPRO', 'SOXX', 'SMH']);

const INCOME_NAME = /커버드콜|covered|인컴|income|배당|프리미엄|타겟위클리|인프라|리츠|reit|yieldmax/i;
const BOND_NAME = /국채|채권|국고|회사채|treasury|bond/i;
const INDEX_NAME = /s&p|나스닥|nasdaq|코스피|kospi|코스닥|kosdaq|\b200\b|다우|dow|msci|top\s?10|토탈|total market|선진국|신흥국|반도체/i;

export function isAssetClass(v: string): v is AssetClass {
  return (ASSET_CLASSES as readonly string[]).includes(v);
}

/** 이름·티커로 추정한 기본 자산군 */
export function defaultAssetClass(o: { ticker?: string; name?: string; assetType?: string }): AssetClass {
  const ticker = String(o.ticker || '').trim().toUpperCase().replace(/\.(KS|KQ)$/, '');
  const name = String(o.name || '').trim();
  const type = String(o.assetType || '').trim().toLowerCase();

  if (type === 'cash' || !ticker) return '현금';
  if (INCOME_TICKERS.has(ticker) || INCOME_NAME.test(name)) return '인컴·커버드콜';
  if (/^KR[A-Z0-9]{10}$/.test(ticker) || BOND_TICKERS.has(ticker) || BOND_NAME.test(name)) return '채권';
  if (INDEX_TICKERS.has(ticker) || (INDEX_NAME.test(name) && (type === 'etf' || /KODEX|TIGER|ACE|SOL|RISE|KBSTAR|HANARO|PLUS|ARIRANG|KOSEF/i.test(name)))) return '지수';
  return '성장주';
}
