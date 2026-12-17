/**
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 * 파일: app/api/dividends/route.ts
 * 역할: 배당·연금 탭 자료 (POST /api/dividends)
 *
 * ▶ 요청: { owner, accountOwner?, account? }
 * ▶ 응답
 *   received : { thisYearGross, last12Gross, last12Net, last12Tax, monthly[{ month, gross, tax, net }] }
 *              — Ledger의 현금 배당 기록. gross = 세전(Dividend, 없으면 Price), tax = Tax+Charge, KRW 환산(거래일 환율)
 *   expectedAnnualKRW : 보유 종목 예상 연배당 합(세전, 최근 12개월 주당 배당 × 수량)
 *   calendar[] : 이번 달 ~ 3개월 뒤 달 말일까지 지급 예정 배당(+ 배당락이 지나 지급을 기다리는 것), payUntil
 *                { ticker, name, exDate, payDate, perShare, currency, qty, amountKRW, intervalDays, past }
 *   quality[]  : 보유 종목별 { ticker, name, divKRW(받은 배당), pnl(가격 손익), totalReturnKRW, lossOverDiv }
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 */
import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSheetId } from '@/lib/config';
import { getSheetValues, LEDGER_SHEET_NAME } from '@/lib/sheets';
import { filterLedgerRows, ledgerColumns, mapLimit } from '@/lib/performance';
import { fetchDivEvents, isKoreanCode, kstToday } from '@/lib/quotes';
import { projectDividends } from '@/lib/dividendCalendar';
import { POST as portfolioPOST } from '@/app/api/portfolio/route';

const KR_ETF_NAME = /KODEX|TIGER|ACE|SOL|RISE|KBSTAR|HANARO|PLUS|ARIRANG|KOSEF|TIMEFOLIO|1Q|WON|BNK|에셋플러스|마이티|파워|히어로즈|ETF/i;

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

function dateKeyOf(raw: any): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const d = typeof raw === 'number' ? new Date((raw - 25569) * 86400 * 1000) : new Date(String(raw));
  if (isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({} as any));
  try {
    const spreadsheetId = getOwnerSheetId(body.owner);
    const scope = { accountOwner: body.accountOwner || undefined, account: body.account || undefined };
    const pfReq = new NextRequest(new URL('/api/portfolio', req.nextUrl.origin), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner: body.owner, ...scope }),
    });
    const [ledger, pf] = await Promise.all([
      getSheetValues(spreadsheetId, LEDGER_SHEET_NAME),
      portfolioPOST(pfReq).then(r => r.json()),
    ]);
    if (!pf?.success) return NextResponse.json({ success: false, error: pf?.error || '현황 조회 실패' }, { status: 500 });

    // ── 받은 배당(Ledger) ──
    const today = kstToday();
    const monthly: Record<string, { gross: number; tax: number; net: number }> = {};
    if (ledger && ledger.length > 1) {
      const k = ledgerColumns(ledger[0]);
      const rows = filterLedgerRows(ledger.slice(1), k, scope)
        .map(r => ({ r, d: dateKeyOf(k.date >= 0 ? r[k.date] : null) }))
        .filter(x => x.d)
        .sort((a, b) => (a.d! < b.d! ? -1 : 1));
      const latestRate: Record<string, number> = {};
      const num = (r: any[], i: number) => (i >= 0 ? Number(r[i]) || 0 : 0);
      for (const { r, d } of rows) {
        const region = k.region >= 0 ? String(r[k.region] ?? '').trim() : '';
        const rate = num(r, k.rate);
        if (rate > 0 && region) latestRate[region] = rate;
        const t = String(r[k.trade] ?? '').trim().toLowerCase().replace(/[-\s]/g, '');
        if (!t.startsWith('div') || t.includes('stock')) continue;
        const eff = rate > 0 ? rate : (latestRate[region] || 1);
        const gross = (num(r, k.div) || num(r, k.price)) * eff;
        const tax = (num(r, k.tax) + num(r, k.charge)) * eff;
        const m = d!.slice(0, 7);
        if (!monthly[m]) monthly[m] = { gross: 0, tax: 0, net: 0 };
        monthly[m].gross += gross; monthly[m].tax += tax; monthly[m].net += gross - tax;
      }
    }
    const months = Object.keys(monthly).sort();
    const ym = today.slice(0, 7);
    const y0 = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 13, 1)).toISOString().slice(0, 7);   // 13개월 전 달(제외) → 최근 12개월 = 이번 달 포함
    const sumIf = (f: (m: string) => boolean, key: 'gross' | 'tax' | 'net') => Math.round(months.filter(f).reduce((s, m) => s + monthly[m][key], 0));
    const received = {
      thisYearGross: sumIf(m => m.startsWith(today.slice(0, 4)) && m <= ym, 'gross'),
      last12Gross: sumIf(m => m > y0 && m <= ym, 'gross'),
      last12Tax: sumIf(m => m > y0 && m <= ym, 'tax'),
      last12Net: sumIf(m => m > y0 && m <= ym, 'net'),
      monthly: months.map(m => ({ month: m, gross: Math.round(monthly[m].gross), tax: Math.round(monthly[m].tax), net: Math.round(monthly[m].net) })),
    };

    // ── 보유 종목: 예상 연배당·배당의 질·캘린더 ──
    const items: any[] = [...(pf.stocks || []), ...(pf.funds || [])].filter(i => (i.quantity || 0) > 0);
    const expectedAnnualKRW = Math.round(items.reduce((s, i) => s + (Number(i.annualDivKRW) || 0), 0));
    const quality = items
      .filter(i => (i.divKRW || 0) > 0 || (i.annualDivKRW || 0) > 0)
      .map(i => ({ ticker: i.ticker, name: i.name, divKRW: Math.round(i.divKRW || 0), pnl: Math.round(i.pnl || 0),
        totalReturnKRW: Math.round(i.totalReturnKRW || 0), lossOverDiv: (i.pnl || 0) < 0 && -(i.pnl || 0) > (i.divKRW || 0) }))
      .sort((a, b) => b.divKRW - a.divKRW);

    // 캘린더 기간: 이번 달 ~ 3개월 뒤 달의 말일까지 지급되는 배당(12월이면 3월 말까지)
    const payUntil = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) + 3, 0)).toISOString().slice(0, 10);
    const calendar: any[] = [];
    await mapLimit(items, 8, async it => {
      const t = String(it.ticker).toUpperCase().replace(/\.(KS|KQ)$/, '');
      const ev = await fetchDivEvents(t);
      if (!ev || !ev.events.length) return;
      const fx = it.marketValueFX > 0 ? it.marketValue / it.marketValueFX : 1;   // 현지통화 → KRW
      projectDividends(ev.events, today, { korean: isKoreanCode(t), etf: /etf|fund/i.test(String(it.assetType || '')) || KR_ETF_NAME.test(String(it.name || '')), payUntil }).forEach(p => {
        calendar.push({ ticker: t, name: it.name, currency: it.currency || 'KRW', qty: it.quantity, ...p,
          amountKRW: Math.round(p.perShare * it.quantity * fx) });
      });
    });
    calendar.sort((a, b) => (a.payDate < b.payDate ? -1 : a.payDate > b.payDate ? 1 : a.ticker < b.ticker ? -1 : 1));

    return NextResponse.json({ success: true, today, payUntil, received, expectedAnnualKRW, calendar, quality });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e.message }, { status: 500 });
  }
}
