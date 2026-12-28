/**
 * ============================================================
 * alerts.ts — '점검 필요' 알림 규칙 엔진
 * ============================================================
 *
 * evaluateAlerts()는 순수 함수다(시트·네트워크 없음). 홈 화면과 텔레그램이 같은 결과를 쓴다.
 *
 * 규칙(기본값은 Master 시트 기준값, alertSettings.ts):
 *   ── 비중 알림은 계좌별(계좌마다 운영 목표가 다름) ──
 *   red    단일 종목 집중     한 종목이 그 계좌 자산의 20% 이상
 *   yellow 현금 과다·부족     계좌·지역 현금 비중이 목표 ±10%p 밖
 *                             목표 = ② Rebalancing CASH 행 → ① Targets 현금 → Master TargetCashPct → 없으면 25% 초과
 *   yellow 목표비중 이탈      보유 종목이 계좌·지역 종목 목표(Rebalancing, 계좌 행 없으면 공통 행) 대비 ±5%p 밖(계좌·지역당 1건, 미보유 종목 제외)
 *                             현재비중 = 계좌·지역 보유 평가액 + 그 지역 현금 기준(리밸런싱 ② 표와 같음)
 *   ── 종목 알림 ──
 *   red    손절가 도달        현재가 ≤ Holdings.StopPrice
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
  account?: string;      // 계좌별 비중 알림의 계좌명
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
export type RebalTarget = { region: string; ticker: string; name: string; targetPct: number; account?: string };   // account 빈칸 = 공통 목표
/** 계좌별 보유·현금(비중 알림용). cash.region은 Ledger 지역(KOREA/USA …) */
export type AcctData = { account: string; totalKRW: number; items: PfItem[]; cash: { region: string; currency: string; amountKRW: number }[] };
/** ① 자산군 목표 중 현금(계좌·지역별) */
export type ClassCashTarget = { account: string; region: string; targetPct: number };
export type FavQuote = { ticker: string; name: string; region: string; price: number; buyPrice: number };
export type ExDivInfo = { date: string; businessDays: number; intervalDays: number };

const normT = (t: string) => String(t || '').trim().toUpperCase().replace(/\.(KS|KQ)$/, '');
const pct1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

export function evaluateAlerts(input: {
  totalKRW: number; totalCashKRW: number;
  items: PfItem[];
  settings: AlertSettings;
  rebalTargets?: RebalTarget[];
  accounts?: AcctData[];            // 계좌별 데이터. 없으면 전체를 한 계좌로 본다
  cash?: AcctData['cash'];          // accounts가 없을 때 전체 현금(지역별)
  classCashTargets?: ClassCashTarget[];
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

  // 1)~3) 비중 알림 — 계좌별
  const accts: AcctData[] = input.accounts && input.accounts.length ? input.accounts
    : [{ account: '', totalKRW, items, cash: input.cash || [{ region: '', currency: 'KRW', amountKRW: totalCashKRW }] }];
  const U = (v: string) => String(v || '').trim().toUpperCase();
  const tgAll = input.rebalTargets || [];
  for (const A of accts) {
    if (!(A.totalKRW > 0)) continue;
    const ak = A.account;                          // id·표시용 계좌명('' = 전체)
    const pre = ak ? `${ak} · ` : '';
    const idp = ak ? `${ak}:` : '';

    // 1) 단일 종목 집중 — 그 계좌 자산 대비
    const mvBy = new Map<string, { name: string; mv: number }>();
    A.items.forEach(i => { const k = normT(i.ticker); const g = mvBy.get(k) || { name: i.name, mv: 0 }; g.mv += i.marketValue || 0; mvBy.set(k, g); });
    mvBy.forEach((g, t) => {
      const p = g.mv / A.totalKRW * 100;
      if (p >= settings.concentrationPct) {
        out.push({ id: `concentration:${idp}${t}`, rule: 'concentration', label: '집중', severity: 'red', ticker: t, account: ak || undefined, target: 'overview', score: p,
          title: `${pre}${g.name} 비중 ${pct1(p)}%`, detail: `기준 ${settings.concentrationPct}% 이상 — ${ak ? '이 계좌 자산' : '금융자산'}이 한 종목에 몰려 있습니다.` });
      }
    });

    // 계좌의 지역 목록(보유 종목·현금 지역)
    const regions = Array.from(new Set([...A.items.map(i => U(i.region)), ...A.cash.map(c => U(c.region))].filter(Boolean)));
    if (!regions.length) regions.push('');
    for (const region of regions) {
      const inRegion = A.items.filter(i => !region || U(i.region) === region);
      const cashKRW = A.cash.filter(c => !region || U(c.region) === region).reduce((s, c) => s + (c.amountKRW || 0), 0);
      const total = inRegion.reduce((s, i) => s + (i.marketValue || 0), 0) + cashKRW;
      if (!(total > 0)) continue;
      const rgp = region ? `${region} ` : '';

      // 이 계좌·지역 목표: 계좌 행 → 없으면 공통 행(계좌가 목표 종목을 하나라도 가질 때만)
      const own = tgAll.filter(r => U(r.region) === region && (r.account || '') === ak && ak !== '');
      let tg = own;
      if (!tg.length) {
        const shared = tgAll.filter(r => U(r.region) === region && !(r.account || ''));
        // 목표 0%인 행만 겹치는 것은 '공통 목표를 따르는 계좌'로 보지 않는다
        const holdsAny = shared.some(r => normT(r.ticker) !== 'CASH' && (r.targetPct || 0) > 0 && inRegion.some(i => normT(i.ticker) === normT(r.ticker)));
        tg = holdsAny || !ak ? shared : [];
      }
      if (tg.reduce((s, r) => s + (r.targetPct || 0), 0) <= 0) tg = [];

      // 2) 현금 과다·부족 — 목표: ② CASH 행 → ① 현금 자산군 → Master
      const cashPct = cashKRW / total * 100;
      const cashRow = tg.filter(r => normT(r.ticker) === 'CASH')[0];
      const classCash = (input.classCashTargets || []).filter(c => c.account === ak && U(c.region) === region)[0];
      const tgtCash = cashRow ? cashRow.targetPct : classCash ? classCash.targetPct : settings.targetCashPct;
      const tgtSrc = cashRow ? '종목 목표 현금 행' : classCash ? '자산군 현금 목표' : '정보변경 현금 목표';
      // 그 지역에 보유 종목도, 지역 현금 목표도 없으면(환전 대기 등 남은 현금) 현금 알림을 내지 않는다
      if (!inRegion.length && !cashRow && !classCash) { /* skip */ }
      else if (tgtCash !== null && tgtCash !== undefined) {
        const diff = cashPct - tgtCash;
        if (Math.abs(diff) > settings.cashBandPct) {
          out.push({ id: `cash:${idp}${region ? region + ':' : ''}${diff > 0 ? 'over' : 'under'}`, rule: 'cash', label: '현금', severity: 'yellow', target: 'rebalance',
            account: ak || undefined, region: region || undefined, score: Math.abs(diff),
            title: `${pre}${rgp}현금 ${diff > 0 ? '과다' : '부족'} ${pct1(cashPct)}%`, detail: `${tgtSrc} ${pct1(tgtCash)}% ±${settings.cashBandPct}%p 밖 (${diff > 0 ? '+' : ''}${pct1(diff)}%p)` });
        }
      } else if (cashPct > settings.cashMaxPct) {
        out.push({ id: `cash:${idp}${region ? region + ':' : ''}over`, rule: 'cash', label: '현금', severity: 'yellow', target: 'rebalance',
          account: ak || undefined, region: region || undefined, score: cashPct - settings.cashMaxPct,
          title: `${pre}${rgp}현금 과다 ${pct1(cashPct)}%`, detail: `현금 목표가 없어 ${settings.cashMaxPct}% 초과로 판단 — 리밸런싱 ② 현금 행이나 정보변경에서 목표를 정할 수 있습니다.` });
      }

      // 3) 목표비중 이탈 — 종목만(현금은 2번에서)
      const mvOf = (t: string) => inRegion.filter(i => normT(i.ticker) === normT(t)).reduce((s, i) => s + (i.marketValue || 0), 0);
      // 이 계좌·지역에 보유한 종목만 본다. 목표에만 있고 보유하지 않은 종목은 '이탈'이 아니라
      // 앞으로 살 종목이므로 리밸런싱 화면(주문 목록)에서 다룬다 — 계좌 목표든 공통 목표든 같다.
      const borrowed = !own.length && !!ak;
      const stockTg = tg.filter(r => normT(r.ticker) !== 'CASH' && mvOf(r.ticker) > 0);
      if (!stockTg.length) continue;
      const off = stockTg.map(r => ({ r, cur: mvOf(r.ticker) / total * 100 }))
        .map(x => ({ ...x, diff: x.cur - x.r.targetPct }))
        .filter(x => Math.abs(x.diff) > settings.driftBandPct)
        .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
      if (!off.length) continue;
      const top = off.slice(0, 3).map(x => `${x.r.name || x.r.ticker} ${x.diff > 0 ? '+' : ''}${pct1(x.diff)}%p`).join(', ');
      const shared = borrowed;
      out.push({ id: `drift:${idp}${region}`, rule: 'drift', label: '이탈', severity: 'yellow', account: ak || undefined, region, target: 'rebalance', score: Math.abs(off[0].diff),
        tickers: off.map(x => normT(x.r.ticker)),
        title: `${pre}${region} 목표비중 이탈 ${off.length}종목`,
        detail: `${top}${off.length > 3 ? ' 외' : ''} (허용 ±${settings.driftBandPct}%p${shared ? ', 공통 목표 기준' : ''})` });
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
