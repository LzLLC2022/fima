/**
 * 야후 차트 API 봉(bar)의 날짜를 거래소 현지 날짜로 바꾼다.
 *
 * 야후는 일봉·월봉의 시작 시각을 "거래소 현지 자정"으로 준다. 그래서 UTC로 읽으면
 *   - 한국(UTC+9): 10월 봉이 2026-09-30T15:00Z → 9월로 잘못 읽힘
 *   - 환율(KRW=X, 런던): 서머타임 기간에는 23:00Z → 전날로 잘못 읽힘
 *     (meta.gmtoffset은 "지금"의 오프셋이라 과거 서머타임 1시간이 반영되지 않음)
 * 현지 시각 = ts + gmtoffset 으로 바꾸고, 20시 이후면 다음날 자정의 봉으로 본다
 * (서머타임 1시간 오차 보정. 장중 실시간 봉은 20시 전이라 영향 없음).
 */
export function yahooBarDate(ts: number, gmtoffset: number): string {
  const d = new Date((ts + (Number(gmtoffset) || 0)) * 1000);
  if (d.getUTCHours() >= 20) d.setUTCDate(d.getUTCDate() + 1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function yahooBarMonth(ts: number, gmtoffset: number): string {
  return yahooBarDate(ts, gmtoffset).slice(0, 7);
}
