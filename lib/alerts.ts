/**
 * ============================================================
 * alerts.ts — '점검 필요' 알림 규칙 엔진
 * ============================================================
 *
 * evaluateAlerts()는 순수 함수다(시트·네트워크 없음). 홈 화면과 텔레그램이 같은 결과를 쓴다.
 *
 * 규칙(기본값은 Master 시트 기준값, alertSettings.ts):
 *   red    단일 종목 집중     한 종목이 금융자산의 20% 이상
 *   red    손절가 도달        현재가 ≤ Holdings.StopPrice
 *   yellow 현금 과다·부족     현금 비중이 목표 ±10%p 밖(목표 없으면 25% 초과)
 *   yellow 목표비중 이탈      Rebalancing 시트 지역별 목표 대비 ±5%p 밖(지역당 1건)
 *                             현재비중 = 지역 보유 평가액 + 지역 통화 현금 기준(리밸런싱 ② 표와 같음), CASH 행도 판단
 *   yellow 배당보다 큰 하락   가격손실 > 누적배당, 그리고 총수익률 −10% 이하
 *   green  목표가 도달        현재가 ≥ Holdings.TargetPrice
 *   green  매수 희망가 도달   관심종목 현재가 ≤ Favorate.BuyPrice
 *   gray   배당락 임박        보유 종목 다음 배당락(예상)이 3영업일 이내
 *   gray   비정상 배당률      예상 연배당 / 평가액 > 50%
 *   gray   52주 저점 근접     52주 범위 하위 10% 이내
 * ============================================================
 */
import type { AlertSettings } from '@/lib/alertSettings';

export type Severity = 'red' | 'yellow' | 'green' | 'gray';
export const SEVERITY_ORDER: Record<Severity, number> = { red: 0, yellow: 1, green: 2, gray: 3 };

export type AlertItem = {
  id: string;            // 규칙+대상으로 만든 고정 키(숨김·중복 발송 방지에 사용)
  rule: string;          // concentration | stop | cash | drift | lossOverDiv | targetPrice | yield | low52
  label: string;         // 분류 태그(화면 표시)
  severity: Severity;
  title: string;         // 한 줄 설명
  detail?: string;
  ticker?: string;
  region?: string;
  tickers?: string[];    // 목표비중 이탈 종목(포트폴리오 '목표비중 이탈' 필터용)
  target: 'overview' | 'rebalance' | 'watchlist' | 'dividend';
  score: number;         // 같은 심각도 안에서 정렬(클수록 위)
};

export type PfItem = {
  ticker: string; name: string; region: string; currency: string;
  marketValue: number; pnl: number; divKRW: number; totalReturnPct: number;
  currentPrice: number; annualDivKRW?: number;
  targetPrice?: number | null; stopPrice?: number | null;
};
export type Quote = { price: number; prev: number; high52: number; low52: number; name?: string };
export type RebalTarget = { region: string; ticker: string; name: string; targetPct: number };
export type FavQuote = { ticker: string; name: string; region: string; price: number; buyPrice: number };
export type ExDivInfo = { date: string; businessDays: number; intervalDays: number };

const normT = (t: string) => String(t || '').trim().toUpperCase().replace(/\.(KS|KQ)$/, '');
/** 이탈 항목 개수 표시: "2종목", "2종목·현금", "현금" */
function offLabel(tickers: string[]): string {
  const hasCash = tickers.some(t => normT(t) === 'CASH'), n = tickers.length - (hasCash ? 1 : 0);
  return (n ? n + '종목' : '') + (hasCash ? (n ? '·' : '') + '현금' : '');
}
/** 지역의 기준 통화: 그 지역 보유 종목의 통화(가장 많은 것), 없으면 KOREA→KRW, 그 외→USD */
function regionCurrency(region: string, inRegion: { currency: string }[]): string {
  const cnt: Record<string, number> = {};
  inRegion.forEach(i => { const c = i.currency || 'KRW'; cnt[c] = (cnt[c] || 0) + 1; });
  const best = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
  return best || (String(region).toUpperCase() === 'KOREA' ? 'KRW' : 'USD');
}
const pct1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

export function evaluateAlerts(input: {
  totalKRW: number; totalCashKRW: number;
  items: PfItem[];
  settings: AlertSettings;
  rebalTargets?: RebalTarget[];
  cash?: { currency: string; amountKRW: number }[];   // 통화별 현금(목표비중 이탈 분모·CASH 행)
  quotes?: Record<string, Quote>;
  favorites?: FavQuote[];
  exDivs?: Record<string, ExDivInfo>;
}): AlertItem[] {
  const { totalKRW, totalCashKRW, items, settings } = input;
  const out: AlertItem[] = [];
  // 8) 매수 희망가 도달(관심종목) — 보유 여부와 무관
  (input.favorites || []).forEach(f => {
    if (f.price > 0 && f.buyPrice > 0 && f.price <= f.buyPrice) {
      const t = normT(f.ticker);
      out.push({ id: `buy:${t}`, rule: 'buyPrice', label: '매수가', severity: 'green', ticker: t, target: 'watchlist', score: (f.buyPrice - f.price) / f.buyPrice * 100,
        title: `${f.name || t} 매수 희망가 도달`, detail: `현재가 ${f.price.toLocaleString('ko-KR')} ≤ 희망가 ${f.buyPrice.toLocaleString('ko-KR')}` });
    }
  });
  if (!(totalKRW > 0)) return out.sort((a, b) => (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]) || (b.score - a.score));

  // 같은 티커가 여러 지역·계좌에 있으면 합쳐서 본다
  const byTicker = new Map<string, { name: string; mv: number; items: PfItem[] }>();
  for (const it of items) {
    const k = normT(it.ticker);
    const g = byTicker.get(k) || { name: it.name, mv: 0, items: [] };
    g.mv += it.marketValue || 0; g.items.push(it);
    byTicker.set(k, g);
  }

  // 1) 단일 종목 집중
  byTicker.forEach((g, t) => {
    const p = g.mv / totalKRW * 100;
    if (p >= settings.concentrationPct) {
      out.push({ id: `concentration:${t}`, rule: 'concentration', label: '집중', severity: 'red', ticker: t, target: 'overview', score: p,
        title: `${g.name} 비중 ${pct1(p)}%`, detail: `기준 ${settings.concentrationPct}% 이상 — 한 종목에 금융자산이 몰려 있습니다.` });
    }
  });

  // 2) 현금 과다·부족
  const cashPct = totalCashKRW / totalKRW * 100;
  if (settings.targetCashPct !== null) {
    const diff = cashPct - settings.targetCashPct;
    if (Math.abs(diff) > settings.cashBandPct) {
      out.push({ id: `cash:${diff > 0 ? 'over' : 'under'}`, rule: 'cash', label: '현금', severity: 'yellow', target: 'rebalance', score: Math.abs(diff),
        title: `현금 ${diff > 0 ? '과다' : '부족'} ${pct1(cashPct)}%`, detail: `목표 ${settings.targetCashPct}% ±${settings.cashBandPct}%p 밖 (${diff > 0 ? '+' : ''}${pct1(diff)}%p)` });
    }
  } else if (cashPct > settings.cashMaxPct) {
    out.push({ id: 'cash:over', rule: 'cash', label: '현금', severity: 'yellow', target: 'rebalance', score: cashPct - settings.cashMaxPct,
      title: `현금 과다 ${pct1(cashPct)}%`, detail: `현금 목표가 없어 ${settings.cashMaxPct}% 초과로 판단 — 정보변경에서 목표를 정할 수 있습니다.` });
  }

  // 3) 목표비중 이탈 — 리밸런싱 ② 표와 같은 기준: 분모 = 지역 보유 평가액 전체 + 지역 통화 현금
  if (input.rebalTargets && input.rebalTargets.length) {
    const regions = Array.from(new Set(input.rebalTargets.map(r => r.region)));
    for (const region of regions) {
      const tg = input.rebalTargets.filter(r => r.region === region);
      const inRegion = items.filter(i => i.region === region);
      const cur = regionCurrency(region, inRegion);
      const cashKRW = (input.cash || []).filter(c => (c.currency || 'KRW') === cur).reduce((s, c) => s + (c.amountKRW || 0), 0);
      const mvOf = (t: string) => normT(t) === 'CASH' ? cashKRW
        : inRegion.filter(i => normT(i.ticker) === normT(t)).reduce((s, i) => s + (i.marketValue || 0), 0);
      const total = inRegion.reduce((s, i) => s + (i.marketValue || 0), 0) + cashKRW;
      if (!(total > 0)) continue;
      const off = tg.map(r => ({ r, cur: mvOf(r.ticker) / total * 100 }))
        .map(x => ({ ...x, diff: x.cur - x.r.targetPct }))
        .filter(x => Math.abs(x.diff) > settings.driftBandPct)
        .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
      if (!off.length) continue;
      const nm = (r: RebalTarget) => normT(r.ticker) === 'CASH' ? '현금' : (r.name || r.ticker);
      const top = off.slice(0, 3).map(x => `${nm(x.r)} ${x.diff > 0 ? '+' : ''}${pct1(x.diff)}%p`).join(', ');
      out.push({ id: `drift:${region}`, rule: 'drift', label: '이탈', severity: 'yellow', region, target: 'rebalance', score: Math.abs(off[0].diff),
        tickers: off.map(x => normT(x.r.ticker)).filter(t => t !== 'CASH'),
        title: `${region} 목표비중 이탈 ${offLabel(off.map(x => x.r.ticker))}`, detail: `${top}${off.length > 3 ? ' 외' : ''} (허용 ±${settings.driftBandPct}%p)` });
    }
  }

  byTicker.forEach((g, t) => {
    const it = g.items[0];
    const pnl = g.items.reduce((s, i) => s + (i.pnl || 0), 0);
    const div = g.items.reduce((s, i) => s + (i.divKRW || 0), 0);
    const annDiv = g.items.reduce((s, i) => s + (i.annualDivKRW || 0), 0);
    const trPct = g.items.length === 1 ? it.totalReturnPct
      : (() => { const cost = g.items.reduce((s, i) => s + (i.marketValue - i.pnl), 0); return cost > 0 ? (pnl + div) / cost * 100 : 0; })();
    const price = it.currentPrice || 0;

    // 4) 손절가·목표가
    if (it.stopPrice && price > 0 && price <= it.stopPrice) {
      out.push({ id: `stop:${t}`, rule: 'stop', label: '손절가', severity: 'red', ticker: t, target: 'overview', score: (it.stopPrice - price) / it.stopPrice * 100,
        title: `${g.name} 손절가 도달`, detail: `현재가 ${price.toLocaleString('ko-KR')} ≤ 손절가 ${it.stopPrice.toLocaleString('ko-KR')}` });
    }
    if (it.targetPrice && price > 0 && price >= it.targetPrice) {
      out.push({ id: `targetPrice:${t}`, rule: 'targetPrice', label: '목표가', severity: 'green', ticker: t, target: 'overview', score: (price - it.targetPrice) / it.targetPrice * 100,
        title: `${g.name} 목표가 도달`, detail: `현재가 ${price.toLocaleString('ko-KR')} ≥ 목표가 ${it.targetPrice.toLocaleString('ko-KR')}` });
    }

    // 5) 배당보다 큰 가격 하락
    if (pnl < 0 && div < Math.abs(pnl) && trPct <= -10) {
      out.push({ id: `lossOverDiv:${t}`, rule: 'lossOverDiv', label: '손실', severity: 'yellow', ticker: t, target: 'overview', score: -trPct,
        title: `${g.name} 총수익 ${pct1(trPct)}%`, detail: `가격손실 ${Math.round(Math.abs(pnl)).toLocaleString('ko-KR')}원이 누적배당 ${Math.round(div).toLocaleString('ko-KR')}원보다 큽니다.` });
    }

    // 6) 비정상 배당률
    if (g.mv > 0 && annDiv / g.mv * 100 > 50) {
      const y = annDiv / g.mv * 100;
      out.push({ id: `yield:${t}`, rule: 'yield', label: '배당률', severity: 'gray', ticker: t, target: 'overview', score: y,
        title: `${g.name} 배당률 ${pct1(y)}%`, detail: '50% 초과 — 원금이 배당으로 돌아오는 구조일 수 있습니다.' });
    }

    // 9) 배당락 임박(예상)
    const ex = input.exDivs?.[t];
    if (ex && ex.businessDays >= 1 && ex.businessDays <= 3) {
      out.push({ id: `exdiv:${t}:${ex.date}`, rule: 'exDiv', label: '배당락', severity: 'gray', ticker: t, target: 'overview', score: 4 - ex.businessDays,
        title: `${g.name} 배당락 예상 ${ex.date.slice(5).replace('-', '/')}`, detail: `${ex.businessDays}영업일 뒤 · 최근 배당 간격 ${ex.intervalDays}일로 추정` });
    }

    // 7) 52주 저점 근접
    const q = input.quotes?.[t];
    if (q && q.high52 > q.low52 && q.price > 0) {
      const pos = (q.price - q.low52) / (q.high52 - q.low52) * 100;
      if (pos <= 10) {
        out.push({ id: `low52:${t}`, rule: 'low52', label: '52주 저점', severity: 'gray', ticker: t, target: 'overview', score: 10 - pos,
          title: `${g.name} 52주 저점 근처`, detail: `52주 범위 하위 ${pct1(Math.max(0, pos))}% (저점 ${q.low52.toLocaleString('ko-KR')})` });
      }
    }
  });

  return out.sort((a, b) => (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]) || (b.score - a.score));
}

/**
 * 오늘 변동액: 종목별 (가격 변화 × 환율 변화) 비율을 현재 평가액에 적용해 전일 평가액을 거꾸로 구한다.
 * 외화 현금은 환율 변화만 반영한다. 시세를 못 구한 종목은 0으로 본다.
 */
export function dayChange(input: {
  items: PfItem[]; cash: { currency: string; amountKRW: number }[];
  quotes: Record<string, Quote>; fx: Record<string, Quote>;
}): { changeKRW: number; prevKRW: number; covered: number } {
  let change = 0, prev = 0, covered = 0;
  const fxRatio = (cur: string) => {
    if (cur === 'KRW') return 1;
    const f = input.fx[cur];
    return f && f.prev > 0 && f.price > 0 ? f.price / f.prev : 1;
  };
  for (const it of input.items) {
    const q = input.quotes[normT(it.ticker)];
    const mv = it.marketValue || 0;
    let ratio = fxRatio(it.currency);
    if (q && q.prev > 0 && q.price > 0) { ratio *= q.price / q.prev; covered += mv; }
    const before = ratio > 0 ? mv / ratio : mv;
    change += mv - before; prev += before;
  }
  for (const c of input.cash) {
    const r = fxRatio(c.currency);
    const before = c.amountKRW / r;
    change += c.amountKRW - before; prev += before;
  }
  return { changeKRW: change, prevKRW: prev, covered };
}
