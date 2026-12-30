# CodeGuide - fima (FiMa-Inv 투자 관리)

> **최종 갱신: 2026-12-28** — 목표비중 이탈 알림에서 미보유 종목 제외, 종목 상세 팝업(RSI·여러 화면에서 열기), 통합 보유표 현지 통화 금액, 리밸런싱 추가 종목 시세 반영.
> 개편 계획은 [docs/fima_메뉴개편_상세기획서.md](docs/fima_메뉴개편_상세기획서.md), 날짜별 작업 기록은 [docs/work-history/](docs/work-history/)에 있습니다.

> 2026-05-26 변경: bookkeeping 백엔드가 [bookkeeping 저장소](https://github.com/LzLLC2022/bookkeeping)로 분리되었습니다.
> fima의 `app/api/bookkeeping/route.ts`와 `lib/bookkeeping.ts`는 더 이상 운영에 쓰이지 않으며, 안정화 후 삭제 예정입니다.

> 초급 개발자(담당자) 기준 코드 리딩 & 수정 가이드.
> `lib/`·`app/api/` 코드는 `파일명:라인` 또는 함수 이름으로, `public/fima.html`(약 1만 5천 줄)은 줄 번호가 자주 바뀌므로 **함수 이름**으로 안내합니다.
> 설치·운영 설정은 [README.md](README.md)를 함께 참고하세요.

---

## 1. 프로젝트 개요

**FiMa-Inv (`fima.lim.kr`)** — 개인 투자 포트폴리오 관리 웹앱.

- 프론트엔드는 **`public/fima.html`** 단일 페이지(SPA, 약 810KB / 1만 5천 줄). 빌드 없이 정적 서빙.
- 백엔드는 **Next.js App Router의 API 라우트 43개** — Google Sheets를 DB처럼 사용.
- 가족/팀 등 **여러 사용자가 각자 Spreadsheet**를 가지고 하나의 앱을 공유 (`OWNER_CONFIG`).
- 정기 작업은 **GitHub Actions cron**: 이메일 일일 리포트, 텔레그램 변동 알림·보유 현황, 일별 평가액 미리 계산 등.

### 8개 탭 (새 화면, 기본값)

| 탭 | 답하는 질문 | 주요 API |
|---|---|---|
| 홈 | 지금 자산은 얼마이고, 점검할 일이 있나 | `/api/alerts`, `/api/lab-assets`, `/api/market-indices` |
| 포트폴리오 | 무엇을 얼마나 갖고 있고, 각각 얼마를 벌었나 | `/api/portfolio`, `/api/holdings-extras`, `/api/holdings` |
| 성과 | 기간별 수익률과 무엇이 수익을 만들었나 | `/api/performance` |
| 배당·연금 | 배당을 얼마나 받았고 받을 것인가, 연금은 충분한가 | `/api/dividends`, `/api/pension-settings`, `/api/portfolio-analysis` |
| 리밸런싱 | 목표 비중에 맞추려면 무엇을 몇 주 사고팔아야 하나 | `/api/rebalancing`, `/api/rebalancing/targets`, `/api/rebalancing/save` |
| 관심종목 | 관심 종목이 살 만한 가격에 왔나 | `/api/watchlist`, `/api/watchlist/save` |
| 시장 | 지수·환율·공포탐욕·13F | `/api/market-indices`, `/api/market-index`, `/api/fear-and-greed`, `/api/gurus` |
| 거래 | 거래 조회와 입력 | `/api/query`, `/api/transactions`, `/api/update-transaction`, `/api/delete-transaction`, `/api/foreign-buy` |

### 새 화면(v2)과 기존 화면

- 기본은 새 화면(`body.fima-v2`). 주소에 `?v2=0`을 붙이면 기존 화면(조회/입력관리 2단 메뉴, 현황·리포트 탭)으로, `?v2=1`이면 새 화면으로 돌아감(`localStorage.fimaV2`).
- 새 화면은 **기존 블록을 시작할 때 DOM에서 옮겨 붙이는 방식**(`applyV2Layout()`)이라 기존 화면 코드가 그대로 남아 있습니다. 새 화면 전용 요소는 `.v2-only` 클래스(기존 화면에서 숨김).
- 기존 화면 코드는 새 화면을 한동안 쓴 뒤 정리 예정(정리 시 예전 탭 이름 링크를 새 탭으로 연결).

---

## 2. 기술 스택

| 항목 | 버전 / 사용 |
|---|---|
| Next.js | **14.2.3** (App Router) — [package.json](package.json) |
| React | **18.x** (UI는 거의 쓰지 않음 — 모든 화면은 정적 HTML) |
| TypeScript | **5.x**, `strict: true` — [tsconfig.json](tsconfig.json) |
| Google Sheets API | `googleapis` |
| 외부 시세 | Yahoo Finance(차트 API) + Naver 금융(한국 채권·일부 시세), 키 불필요 |
| 기타 외부 | CNN 공포·탐욕 지수, 13f.info(대가의 포트폴리오) |
| 이메일 / 메신저 | Resend API / Telegram Bot API |
| 스케줄링 | GitHub Actions (cron) |
| 상태 관리 | 브라우저 sessionStorage(로그인), localStorage(화면 선택값). **사용자 설정은 Master 시트** |
| 모듈 alias | `@/*` → 프로젝트 루트 |
| 빌드 / 배포 | `next build` / Vercel(main 브랜치 push 시 자동) |

---

## 3. 아키텍처 한눈에 보기

```
[브라우저] public/fima.html (SPA, 8개 탭)
      │  fetch('/api/...')
      ▼
[Next.js Server (Vercel)] app/api/*/route.ts (43개)
      ├── lib/config.ts           OWNER_CONFIG: 이름 → Spreadsheet ID
      ├── lib/sheets.ts           Sheets API CRUD 헬퍼
      ├── lib/stock.ts            시세·환율·배당(Yahoo/Naver) — 오래된 공용 함수
      ├── lib/quotes.ts           가벼운 Yahoo 시세·배당 이력(알림·보유표·캘린더 공용)
      ├── lib/performance*.ts     일별 평가액·TWR·XIRR·MDD, _PerfDaily 저장
      ├── lib/alerts.ts           '점검 필요' 규칙 엔진(순수 함수)
      ├── lib/dividendCalendar.ts 배당 일정 추정(순수 함수)
      └── lib/{holdings,targets,watchlist,alertSettings,pensionSettings}.ts  시트별 읽기·쓰기
      ▼
[Google Sheets] (오너별 개별 스프레드시트 — 6-1 표 참고)

[GitHub Actions cron] → Bearer REPORT_SECRET으로 /api/report/email, /api/watchlist/alert,
                        /api/holdings-report, /api/performance/precompute 호출
```

데이터 흐름의 특징:
- **모든 라우트는 stateless** — 프론트가 owner명을 매 요청마다 보내고, 서버는 `getOwnerSheetId(owner)`로 Sheet ID를 조회.
- 인증은 PIN 검증만. JWT/세션 쿠키 없음. cron용 라우트만 `Authorization: Bearer <REPORT_SECRET>`.
- 새 시트(Holdings, Targets, LabAssets, Favorate, _PerfDaily, _AlertState)는 **처음 저장할 때 자동 생성**, Master·Favorate의 새 열은 **헤더가 없으면 끝에 추가**합니다. 사용자가 시트를 미리 만들 필요 없음.

---

## 4. 폴더 구조와 역할

```
fima/
├── app/
│   ├── layout.tsx / page.tsx          "/" → "/fima.html" 리다이렉트
│   └── api/                           43개 라우트 (모두 route.ts)
│       ├── auth/route.ts                   ★ 로그인 (GET owner 목록 / POST PIN 검증)
│       ├── auth/change-pin|change-email|change-telegram/   PIN·이메일·텔레그램 설정
│       ├── account-owners/ master/ owner-sheet/            메타 조회
│       ├── alert-settings/            점검 알림 기준값 읽기·저장 (Master 끝 열)
│       ├── pension-settings/          연금 정보·로드맵 가정값·배당 목표 (Master 끝 열)
│       ├── holdings/                  Holdings 시트(자산군·전략 태그·목표가·손절가·메모)
│       ├── alerts/                    ★ 홈 '점검 필요'와 요약 숫자
│       ├── portfolio/                 ★ 보유 현황 계산 (평가금액·손익·총수익·기여도)
│       ├── holdings-extras/           보유표 보조 정보 (연초 기준가·52주·다음 배당락) — 시트 접근 없음
│       ├── portfolio-analysis/        ★★ 기존 리포트 계산 (월별·배당·해외 세금, 연금 카드에서도 사용)
│       ├── performance/               ★ 기간 수익률·지수 비교·월별 분해·종목별 기여
│       ├── performance/precompute/    일별 평가액 미리 계산 (cron, KST 06:30)
│       ├── dividends/                 ★ 배당 요약·예상 연배당·배당 캘린더·배당의 질
│       ├── rebalancing/               리밸런싱 자료 (종목 목표·보유·자산군)
│       ├── rebalancing/save/          종목 목표 저장 (Rebalancing 시트)
│       ├── rebalancing/targets/       자산군 목표·밴드 (Targets 시트)
│       ├── watchlist/                 관심종목 시세·52주·TTM 배당률
│       ├── watchlist/save/            관심종목 추가·삭제·매수 희망가·메모
│       ├── watchlist/alert/           ★ 변동·매수 희망가 알림 (텔레그램, 매시 cron)
│       ├── holdings-report/           보유 현황 텔레그램 (화–토 07:00 cron, 머리에 점검 필요 N건)
│       ├── report/email/              ★★ 일일 이메일 리포트
│       ├── telegram/webhook/          봇 /start·/myid → chat_id 안내
│       ├── query/ transactions/ update-transaction/ delete-transaction/
│       ├── foreign-buy/ purchase/     거래 조회·입력·수정·삭제, 해외 매수 환전, 매입원가
│       ├── stock-info/ bond-info/ ticker-data/ ticker-name/ ledger-tickers/   종목·시세
│       ├── market-indices/ market-index/ fear-and-greed/ gurus/               시장 탭
│       ├── lab-assets/                자산 현황(부동산·부채 등, LabAssets 시트)
│       ├── portfolio-chart/           (현재 화면에서 호출하지 않음)
│       ├── cash-debug/                현금 잔액 디버그
│       └── bookkeeping/               ⚠️ deprecated (bookkeeping 저장소로 이전)
├── lib/                               (5-1 표 참고)
├── public/
│   ├── fima.html                      ★★ 프론트엔드 SPA
│   ├── help.html                      화면구성안내 (8개 탭 기준)
│   └── data/                          ETF 과세표준 기준 데이터 (update-tax-base가 갱신)
├── docs/                              메뉴 개편 기획서, 작업 히스토리
├── scripts/                           scrape_tax_base.js 등 보조 스크립트
├── pension/                           IRP 리포트(Python) — irp-* 워크플로가 실행, pension/README.md 참고
├── .github/workflows/                 8개 (8장 표 참고)
└── .env.example                       환경변수 템플릿
```

---

## 5. 파일별 상세 가이드

### 5-1. `lib/` 한눈에

| 파일 | 줄 | 역할 / 주요 함수 |
|---|---|---|
| `config.ts` | 93 | ★ `OWNER_CONFIG`, `getOwnerSheetId(owner)`, 시트명 상수(`LEDGER_SHEET_NAME`, `MASTER_SHEET_NAME`, `LAB_ASSETS_SHEET_NAME`) |
| `sheets.ts` | 252 | `getSheets`, `getSheetValues`, `appendRow`, `updateRow`, `batchUpdateCells`, `deleteRow`, `bulkDeleteRows` — `sheetRowNumber`는 1-based(헤더 포함) |
| `stock.ts` | 1038 | `getStockPrice(ticker, date?)`, `getExchangeRate(currency, date?)`, `get52WeekHighLow`, `getTTMDividendWithTaxBase`, `getAnnualDividendPerShare`, `getMonthlyDivPerShare`, `getNaverBondInfo`, `BOND_META` |
| `quotes.ts` | 102 | 가벼운 Yahoo 호출: `fetchQuote`/`quoteForTicker`(현재가·52주), `fetchYtdQuote`(전년 마지막 종가), `fetchDivDates`, `fetchDivEvents`(2년 배당 이력), `isBondISIN`, `kstToday` |
| `yahooDate.ts` | 19 | 야후 봉 날짜를 거래소 현지 날짜로 변환(UTC로 읽으면 한 달·하루 밀림) |
| `positions.ts` | 82 | `getOwnedPositions(sheetId)` — Ledger 누적 보유 종목(알림용 경량 계산) |
| `assetClass.ts` | 45 | `ASSET_CLASSES`(현금·성장주·지수·인컴·커버드콜·채권), `defaultAssetClass(name, ticker, assetType)` 이름·티커 기반 기본 분류 |
| `holdings.ts` | 88 | Holdings 시트 `readHoldings`, `writeHoldings`, `resolveAssetClass`(시트 값 → 없으면 기본 분류) |
| `alertSettings.ts` | 105 | Master 끝 열 기준값 `readAlertSettings`/`writeAlertSettings`, `DEFAULT_ALERT_SETTINGS` |
| `alerts.ts` | 262 | ★ `evaluateAlerts(...)` 규칙 엔진(순수 함수), `dayChange`, `SEVERITY_ORDER` |
| `exDividend.ts` | 42 | `estimateNextExDiv` — 지난 배당락 간격 중앙값으로 다음 배당락 추정, `businessDaysBetween` |
| `alertState.ts` | 74 | `_AlertState` 탭 — 변동 알림 중복 억제, 매수 희망가 알림 1회(`BUY:티커`) |
| `telegram.ts` | 128 | `getOwnerTelegramSettings`, `sendTelegram` |
| `watchlist.ts` | 98 | Favorate 시트 `readFavorites`, `buyPriceByTicker`, `updateFavoriteAttrs`(BuyPrice·Memo) |
| `performance.ts` | 511 | ★ `buildDailySeries`(일별 평가액), `periodTWR`, `periodXIRR`, `periodMDD`, `standardPeriods`, `BENCHMARKS`, `fetchYahooDaily`/`fetchNaverDaily` |
| `performanceStore.ts` | 175 | `_PerfDaily` 탭 `readPerfStore`/`writePerfStore`, `isFresh`, `computeSeries`, `computeBreakdown` |
| `dividendCalendar.ts` | 72 | `projectDividends(events, today, opts)` — 다음 배당락·지급일·금액 추정(순수 함수) |
| `pensionSettings.ts` | 109 | Master 끝 열 연금·배당 목표 `readPensionSettings`/`writePensionSettings`(보낸 칸만 저장) |
| `targets.ts` | 108 | Targets 시트 `readTargets`, `parseTargetsInput`(목표 0–100, 밴드 0.5–50, 합계 ≤ 100), `writeTargets`, `DEFAULT_BAND_PCT = 5` |
| `etf_dividend.ts` | 29 | `getTaxBaseInfo(ticker, exDate)` — 월별 과세표준액. `tax_base.json` → `_TaxBase` 탭 순, 없으면 `null`(0원과 다름) |
| `tax_base_sources.json` | 19 | 과세표준액 수집 대상 종목과 운용사 상품 ID(`scrape_tax_base.js`와 공용) |
| `taxBaseCollect.ts` | 92 | `collectTaxBase(ticker)` 운용사 직접 수집, `canCollectTaxBase` |
| `taxBaseStore.ts` | 78 | 공용 시트 `_TaxBase` 탭 `readTaxBaseStore`(1분 캐시)/`saveTaxBase` |
| `bookkeeping.ts` | 1105 | ⚠️ deprecated — bookkeeping 저장소로 이전됨 |

> `stock.ts`와 `quotes.ts`가 겹쳐 보이지만, `stock.ts`는 기존 화면·리포트가 쓰는 무거운 함수(네이버·기준일 종가·환율 포함), `quotes.ts`는 2단계 이후 새 기능이 쓰는 가벼운 야후 호출입니다. 새 기능은 `quotes.ts`를 쓰세요.

### 5-2. API 라우트 — 2단계 이후 추가·변경된 것

| 라우트 | 요청 → 응답 요약 |
|---|---|
| `POST /api/alerts` | `{owner, accountOwner?, account?}` → `alerts[]`(심각도 순), 홈 요약(금융자산·오늘 변동·총수익·자산군 배분) |
| `GET/POST /api/alert-settings` | Master의 `TargetCashPct`·`CashBandPct`·`CashMaxPct`·`ConcentrationPct`·`DriftBandPct` |
| `GET/POST /api/holdings` | Holdings 시트 `Ticker·Name·AssetClass·StrategyTag·TargetPrice·StopPrice·Memo` |
| `POST /api/holdings-extras` | `{tickers[]}` → 종목별 `price, ytdBase, high52, low52, exDiv` (최대 200개) |
| `POST /api/portfolio` | 종목별 `assetClass`, 목표가·손절가·메모, `totalReturnKRW/Pct`, `contribution`, 첫 매수일 추가 |
| `POST /api/performance` | 기간별 TWR·XIRR·MDD·지수 대비, `monthly`(flow·div·change), `daily`·`benchDaily`, `contrib` 모드(종목별 기여) |
| `POST /api/performance/precompute` | cron 전용. 모든 Owner의 일별 평가액을 `_PerfDaily`에 저장 |
| `POST /api/dividends` | 받은 배당 요약(`thisYearGross`, `last12*`), `expectedAnnualKRW`, `calendar`, `quality`, `payUntil` |
| `GET/POST /api/pension-settings` | Master의 `NpsStartYear`·`NpsStartMonth`·`NpsMonthlyAmt`·`NpsInflationPct`·`PensionTargetMonthly`·`PensionDivGrowthPct`·`PensionAnnualContrib`·`PensionWithdrawYear`·`PensionInflationPct`·`DivTargetMonthly` |
| `POST /api/rebalancing` | 각 종목에 `assetClass` 추가 (CASH → 현금). `quoteTickers[]`(최대 30개)를 주면 Rebalancing 시트를 읽지 않고 그 티커들의 시세·배당·52주만 `source: 'quote'`로 반환 |
| `POST /api/stock-info` | 종목 상세 팝업·관심종목용. `rsi`(최신 RSI 14일, 데이터 부족이면 `null`), `rsi52`(최근 52주 일별 RSI 배열) 추가 |
| `POST /api/tax-base/recollect` | `{ticker}` → 운용사에서 과세표준액을 다시 수집해 `_TaxBase`에 저장하고 `months`, `saved` 반환. 종목 상세 팝업의 '다시 수집' 버튼이 호출 |
| `GET /api/tax-base/source` | `?ticker=` → 운용사 조회만(저장 없음). 해외 접속 차단 때문에 서울(`icn1`) **Edge 함수**로 실행하며 `recollect`가 내부 호출. 오류에 502·504를 쓰면 Cloudflare가 자체 페이지로 바꾸므로 424 사용 |
| `GET/POST /api/rebalancing/targets` | 자산군 목표·밴드, `action:'save'` |
| `POST /api/watchlist` | 각 종목에 `buyPrice`, `memo`, `ttmDiv`(최근 12개월 주당 배당), `divYield`(%) |
| `POST /api/watchlist/save` | `updateItems`로 매수 희망가·메모 저장 |

기존 라우트(인증·거래 CRUD·`portfolio-analysis`·`report/email` 등)의 역할은 4장 표와 같습니다.

### 5-3. `public/fima.html` 구조

순수 HTML + 내장 JS, 빌드 없이 정적 서빙. 함수는 대부분 최상위 선언이라 `window.X = function(){...}`로 감싸 기능을 덧붙이는 패턴을 씁니다.

| 영역 | 주요 함수 / 요소 |
|---|---|
| 새 화면 전환 | `?v2` 처리(`localStorage.fimaV2`), `applyV2Layout()` — 블록을 시장·배당·연금·거래 탭으로 옮김, `switchTab(tab)` 감싸기(맨 마지막 감싸기에서 탭별 로딩) |
| 홈 | `loadHome`, `renderHome`, `homeAlertGo`/`homeAlertHide`(7일 숨김), `loadHomeMarketLine`(KOSPI·S&P500·NASDAQ100·USD/KRW·공포탐욕 — 지수는 `list` 배열에 `[이름, 야후 티커]`로 추가) |
| 포트폴리오 | `#pfxCard`, `pfx*` 함수(통합 보유표·묶음·정렬·필터·행 펼침), `openHoldingsModal`(자산군 분류). 행 펼침 '최근 매매'는 `pfxLoadTrades(ticker, account)` — **Buy·Sell만** 최근 5건, 조회 조건의 계좌(계좌별 묶음이면 그 행의 `_account`)로 거름, 캐시 키 `티커|계좌`. 외화 금액은 `pfxFxSub(v, cur, signed)`가 원화 아래에 붙임(6-15) |
| 성과 | `pv2Load`, `pv2SetPeriod`, `pv2Render`, `pv2RenderChart`, `pv2RenderFlow`, `pv2LoadContrib` |
| 배당·연금 | `incLoad`, `incRender`, `incSetTarget`, `incToggleMonth`, `pensionSrvLoad`/`pensionSrvSave` |
| 리밸런싱 | ② 표 `renderRebalanceTable`/`recalcRebalance`/`saveRbTargets`(기존 코드, 현금 행은 `rbEnsureCashItem`·`rbCashActHtml`), `rbx*` — `rbxRegionData`(계좌·지역 보유·현금), `rbxLoadTargets`, `rbxRender`(①·③), `rbxRenderOrders`(④ 주문 목록) |
| 관심종목 | `loadWatchlistData`, `renderWatchlist`, `wlBuyCell`, `wlRsiCellHtml`, `openWlEdit`/`saveWlEdit` |
| 종목 상세 팝업 | `showStockDetail(ticker, event)`, `stkLink(ticker, innerHtml)`(누르면 팝업이 열리는 링크), `rsiInfo`(색·상태), `rsiLineChart`(52W RSI) — 6-15 참고 |
| 계좌 선택 | 홈 `#homeFilter`, 성과 `#perfFilter`, 배당 `#incFilter` — `v2SetPfAccount(v)`가 성과·배당 두 탭을 함께 바꿈 |

> 새 JS는 `// 최종 switchTab 감싸기(기존 감싸기들 다음)` 주석 앞에, 새 CSS는 `/* ── 3단계 묶음 J: 배당·연금 ── */` 앞에 넣어 왔습니다.
> 실험실(lab) 이름이 붙은 함수(`renderLabPfDivChart`, `renderLabForeignTaxTable`, `updateLabPension` 등)는 배당·연금 탭이 아직 쓰므로 지우지 마세요.
> 한 함수가 두 번 정의되면 뒤의 것이 이깁니다. 2026-12-17에 관심종목 함수 중복(297줄)을 지웠으니 같은 이름 함수를 새로 만들 때는 `grep -c "function 이름"`으로 확인하세요.

---

## 6. 데이터 모델

### 6-1. 오너 스프레드시트의 시트

| 시트 | 용도 | 생성 |
|---|---|---|
| `Ledger` | 거래 원장 | 사용자 |
| `Master` | 계좌·지역·통화·PIN·Email + **끝 열에 설정값**(텔레그램, 점검 기준값, 연금·배당 목표) | 사용자 (열은 앱이 추가) |
| `Favorate` | 관심종목 `Group·Region·Ticker·BuyPrice·Memo` | 앱(첫 추가 시), BuyPrice·Memo 열도 앱이 추가 |
| `Rebalancing` | 종목별 목표 비중 `Region·Ticker·Name·연배당주기·연배당횟수·구성비중(%)·Account`. **Account 빈칸 = 지역 공통 목표**, 계좌명 = 그 계좌 목표. 계좌·지역마다 `CASH` 행(현금 목표) 가능 | 사용자 (시트가 있어야 저장됨). Account 열과 계좌 행은 앱이 첫 저장 때 추가 |
| `Targets` | 자산군 목표 `Account·Region·AssetClass·TargetPct·BandPct` | 앱(첫 저장) |
| `Holdings` | 종목별 자산군·전략 태그·목표가·손절가·메모 | 앱(첫 저장) |
| `LabAssets` | 부동산·부채 등 자산 현황 | 앱(첫 저장) |
| `_PerfDaily` | 일별 평가액·순입금·배당(G열 Div) 캐시 | 앱(precompute) |
| `_AlertState` | 텔레그램 알림 중복 억제 | 앱 |
| `_TaxBase` | 재수집한 ETF 과세표준액 `Ticker·Month·Dividend·TaxBase·UpdatedAt`. **공용 시트(`GOOGLE_SHEET_ID`)에만** 둠 | 앱(첫 재수집) |

> 사용자 데이터 시트(Ledger 등)를 코드에서 직접 고칠 때는 반드시 사용자 확인 후. 설정 저장 API가 쓰는 것은 괜찮습니다.

### 6-2. Ledger 시트 (투자 거래 원장) — [config.ts](lib/config.ts) 주석
Date / Account Owner / Account / Region / Asset Type / Ticker / Name / Trade / Price / Currency / Quantity / Dividend / Tax / Charge / Purchase / Purchase Currency / Comment

**Trade 값**: `Buy` / `Sell` / `Deposit` / `Withdraw` / `Dividend` / `Dividend-Stock` / `Split` / `Merge` / `Reverse-Split`
**Asset Type**: `Stock` / `ETF` / `Fund` / `Bond` / `Cash`

> 화면에서는 'Account' 라벨을 '계좌'로 표시하지만 시트 열 이름은 `Account` 그대로입니다.

### 6-3. Master 시트
Account Owner / Account / Region / Currency / Asset Type / Trade / **Pin** / **Email** / EmailRecv + 끝 열:
- 텔레그램: `Telegram`, `TelegramRecv`, `TelegramUpPct`, `TelegramDownPct`
- 점검 기준값: `TargetCashPct`, `CashBandPct`, `CashMaxPct`, `ConcentrationPct`, `DriftBandPct` (비면 기본값: 단일 종목 20%, 현금 목표 ±10%p / 목표 없으면 25%, 이탈 ±5%p)
- 연금·배당: 5-2 표의 `/api/pension-settings` 열 10개

설정값은 **값이 2행**에 있습니다(헤더 1행). 헤더 매칭은 대소문자·언더스코어 무시.

### 6-4. KRW 환산 계산 규칙 — **거래일별 floor 누적**

해외 종목의 KRW 환산은 증권사 명세서 방식과 동일하게 **거래별 소수점 버림 후 정수 누적**합니다. float 누적 후 마지막 round 방식이 아닙니다.

```ts
// portfolio/route.ts, portfolio-analysis/route.ts
p.buyCostKRW += Math.floor(price * qty * effRate);
p.divKRW     += Math.floor(divAmt * effRate);
runningState.netDepositKRW += Math.floor((price - tax - charge) * effRate);
```

| 값 | 산식 |
|---|---|
| 매입금액 `buyCostKRW` | `Σ floor(price × qty × rate)` (Buy + Dividend-Stock) |
| 누적배당금 `cumDividendKRW` | `Σ floor(dividend × rate)` (현금배당 + 주식배당) |
| 순투자액 `netDepositKRW` | `Σ floor((price − tax − charge) × rate)` — Name이 "투자금" |
| 평가금액 `marketValueKRW` | `floor(현재가 × 보유수량 × 현재환율)` (단일 시점 환산) |
| 손익 `pnlKRW` | `marketValueKRW − buyCostKRW` (정수 차) |
| 총수익 `totalReturnKRW` | `pnlKRW + cumDividendKRW` (이미 판 종목의 실현손익은 넣지 않음) |

`effRate`는 행의 Currency 컬럼 값 → 비어 있으면 같은 region의 `latestRate` fallback → 그것도 없으면 1.

**현황·리포트·성과가 동일한 산식**을 쓰므로 KRW 값이 일치합니다(`?debug=1` 숫자 대조 카드로 확인 가능). 새 Trade 타입을 추가하거나 누적 계산을 만질 때 반드시 같은 패턴을 유지하세요.

### 6-4-1. 금액 기준 (2026-12 결정)
- 배당은 **세전** 기준으로 보여 줌(배당 요약에 세후·세금 함께 표시).
- 총수익 = 평가손익 + 받은 배당. 실현손익 제외.
- 리밸런싱 주문 목록에는 수수료·세금 예상 비용을 넣지 않음.

### 6-5. Account Owner 필수 검증 (2026-05-27)

거래 입력·수정·해외 Buy 세 API 라우트는 모두 `f.accountOwner` 공백을 거부합니다 — 검증 누락 시 시트에 빈 Account Owner 행이 생성되어 조회 필터에서 모든 사용자에게 노출되는 부작용이 있었음.

| 위치 | 처리 |
|---|---|
| 프론트 입력 폼 `handleSubmit` | `handleSubmit`이 `navOwnerSelect.value || currentAccountOwner` 공백이면 `showAlert` 후 return |
| 프론트 수정 모달 | 모달 열 때 원본 행의 Account Owner를 `editingAccountOwner` 전역 변수에 보관하고 저장 페이로드에 주입. 사용자 화면 필드는 없음 (Account Owner는 nav 드롭다운에서만 변경) |
| API `transactions` [app/api/transactions/route.ts](app/api/transactions/route.ts) | `String(f.accountOwner ?? '').trim()`이 빈 문자열이면 `{ success: false, error: 'Account Owner는 필수 항목입니다.' }` 400 |
| API `update-transaction` [app/api/update-transaction/route.ts](app/api/update-transaction/route.ts) | 동일 |
| API `foreign-buy` [app/api/foreign-buy/route.ts](app/api/foreign-buy/route.ts) | 동일 (이전엔 `f.accountOwner \|\| own` fallback이 있었으나 제거) |

> 조회(`/api/query`)는 빈 Account Owner를 **구 데이터 호환**으로 통과시킵니다 ([query/route.ts](app/api/query/route.ts)). 신규 입력만 차단되며, 과거에 입력된 빈 행은 별도 보정 필요.

### 6-6. 거래 수정 모달 — 입력 화면 UX 패리티 (2026-05-27)

수정 모달이 입력 화면과 동일한 3가지 UX를 갖춥니다. 관련 함수·상태:

| 항목 | 위치 |
|---|---|
| 콤마 포맷 (입력 즉시) | `fmtNum(el)` — 입력 화면과 공유. 모달 열 때 기존 값에도 적용 |
| KRW 환산 뱃지 (Price·Dividend·Tax·Charge 옆) | `updateEditKrwConversion()` — `updateKrwConversion()` 미러링 |
| 콤마 포함 숫자 파서 | `parseEditNum(id)` |
| 저장 전 확인 미리보기 | `submitEditForm`이 `previewModal`을 띄우고 `confirmSave` → `confirmEditSave()`에서 실제 PATCH |
| 분기 상태 | `pendingEditMode` / `pendingEditFields` / `editingAccountOwner` |

> 새 필드를 추가할 때는 입력 화면 + 수정 모달 + `HEADER_TO_FIELD` 매핑 세 곳을 모두 갱신해야 합니다.

### 6-7. 거래조회 — 거래입력 팝업 & 상세조회 모달 (2026-05-29)

거래조회 결과 화면에서 두 가지 모달을 추가로 호출할 수 있습니다.

**(A) 거래입력 팝업 (조회 결과에서 바로 신규 입력)**

| 항목 | 구현 |
|---|---|
| 트리거 버튼 | 거래조회 조건 영역 우측의 `#qAddTxBtn` — `runQuery()` 성공 시 노출 / `resetQuery()` 시 숨김 |
| 모달 컨테이너 | `#inputPopupModal` (`.input-popup-backdrop` / `.input-popup-box`) — 빈 슬롯 `#inputPopupSlot` 보유 |
| 핵심 트릭 | `openInputPopupFromQuery()`가 **`#tab-input` DOM 자체를 슬롯으로 `appendChild`** — 입력 폼의 모든 핸들러·상태가 그대로 재사용됨. `closeInputPopupFromQuery()`는 원래 부모/형제 위치로 복원 (`_inputOrigParent` / `_inputOrigNext`) |
| 가시성 | `.tab-content { display: none }` 기본값을 덮어쓰는 `.input-popup-slot > #tab-input { display: block !important; }` 규칙 |
| 저장 분기 | `confirmSave()`의 `onSaveSuccess`에서 `inputPopupMode`가 true이면 `closeInputPopupFromQuery() + runQuery()`로 종료하고 `queryAlertBox`에 임시 성공 알림 — 일반 입력 탭과는 `resetFormKeepBasic()` 호출이 갈림 |

**(B) 거래 상세조회 모달 (행 클릭)**

| 항목 | 구현 |
|---|---|
| 트리거 | `renderTable()`의 각 `<tr>`에 `class="query-row-clickable"` + `onclick="openDetailModal(rowIdx)"`. 수정/삭제 버튼은 `event.stopPropagation()`으로 분리 |
| 데이터 소스 | `lastQueryResult.sorted` — `renderTable()`에서 정렬된 `[{row, sheetRow}]` 배열을 저장해 두고 `rowIdx`로 접근 |
| 렌더링 | `openDetailModal()` — 헤더 기반 동적 렌더링으로 시트의 모든 컬럼을 5개 섹션(기본/종목/금액/매입/메모/기타)으로 그룹핑 |
| KRW 환산 | `Region`이 KRW가 아니면 Price · 합계(Price×Qty) · Dividend · Tax · Charge에 현지통화 + `≈ X KRW` 보조 라인을 같이 표시 (`amtCell()` 헬퍼) |
| 수정 연계 | `_detailCurrentSheetRow` / `_detailCurrentRowIdx`를 저장해 두고 푸터 ✏️ 수정 버튼 → `openEditFromDetail()`이 상세를 닫고 기존 `openEditModal(sheetRow, rowIdx)` 호출 |

> 표에 잘려 보이는 컬럼이나 외화 거래의 KRW 환산을 한 번에 확인하기 위한 화면. 표 자체에 열을 추가하지 않고 모달로 상세를 분리한 게 핵심.

### 6-8. 보유/관심종목 변동 알림 (텔레그램, 2026-05-29)

매시간 GitHub Actions cron이 `/api/watchlist/alert`를 호출해, 각 Owner의 **보유종목(Ledger 누적)** 과 **관심종목(Favorate)** 중 사용자별 임계값을 넘은 종목을 텔레그램으로 발송합니다. 사용자 설정 UI는 앱의 **⚙️ 정보 변경** 모달에 통합되어 있습니다.

#### 데이터 흐름

```
사용자 입력 (UI 모달)
   └─ submitTelegramChange() — public/fima.html
        └─ POST /api/auth/change-telegram   { owner, chatId, recv, upPct, downPct }
              └─ Master 시트 4개 컬럼 update (헤더 누락 시 자동 생성)
                   Telegram / TelegramRecv / TelegramUpPct / TelegramDownPct

cron 매시 정각
   └─ POST /api/watchlist/alert
        └─ getOwnerTelegramSettings(sheetId)  → { chatId, recv, upPct, downPct }
        ├─ getOwnedPositions(sheetId)         → Ledger 누적 보유 ticker
        ├─ Favorate 시트                       → 관심 ticker (보유 중복은 제외)
        ├─ 각 ticker 별 getStockInfo()          (병렬)
        ├─ pct >= upPct/100 || pct <= -downPct/100 인 종목만 추출 (triggered)
        ├─ readAlertState(sheetId)   → 직전 실행 변동률 맵 (_AlertState 탭)
        ├─ writeAlertState(sheetId)  → 이번 triggered 변동률 저장(덮어쓰기)
        └─ 직전과 변동률 동일한 종목 제외 후 남은 것만 빌드
              ├─ [보유종목 변동 알림 …] 섹션 빌드
              └─ [관심종목 변동 알림 …] 섹션 빌드
                 → sendTelegram(chatId, html, {parseMode:'HTML'})
```

#### 주요 구성

| 항목 | 위치 / 구현 |
|---|---|
| 알림 API | [app/api/watchlist/alert/route.ts](app/api/watchlist/alert/route.ts) — `OWNER_CONFIG` 순회. 보유종목(`getOwnedPositions`) + 관심종목(`Favorate` 시트) 두 그룹 처리. 같은 ticker 가 두 그룹에 있으면 **보유종목 섹션에만 표시**(중복 제거). `body.threshold` override 시 모든 Owner 동일 임계값, 없으면 시트값. `Sample` 제외. |
| 보유 종목 추출 | [lib/positions.ts](lib/positions.ts) — `getOwnedPositions(sheetId)` 가 Ledger 시트에서 ticker별 `buyQty + splitAdj - sellQty > 0` 계산. portfolio API 의 누적 로직 ([app/api/portfolio/route.ts](app/api/portfolio/route.ts#L260-L294)) 을 가볍게 재현. Cash 행은 제외. |
| 인증 | `Authorization: Bearer <REPORT_SECRET>` — 이메일 리포트와 동일 토큰 공유 |
| 사용자 설정 API | [app/api/auth/change-telegram/route.ts](app/api/auth/change-telegram/route.ts) — GET(현재값) / POST(저장). `planColumns()` 가 4개 컬럼 인덱스 탐색 후 누락된 헤더는 헤더 행 우측에 차례로 자동 생성. |
| 시트 컬럼 | Master 시트의 `Telegram` (chat_id, 숫자 문자열) / `TelegramRecv` (Y/N) / `TelegramUpPct` (숫자 %) / `TelegramDownPct` (숫자 %). 헤더 매칭은 소문자/언더스코어 무시. |
| 임계값 정책 | 사용자 시트에 값이 있으면 그 값, 없거나 0 이하면 fallback `DEFAULT_THRESHOLD = 0.05` (5%). |
| 동일 변동률 제외 | [lib/alertState.ts](lib/alertState.ts) — 직전 실행에서 임계값을 통과한 종목의 변동률을 각 Owner 스프레드시트의 `_AlertState` 탭(Ticker/Pct/UpdatedAt)에 저장. 다음 실행에서 `직전 변동률 == 현재 변동률(소수 2자리 % 반올림)`이면 메시지에서 제외. 직전에 대상이 아니었던(맵에 없던) 종목은 영향 없음. 상태는 **메시지 발송 여부와 무관하게 이번에 triggered된 종목 기준**으로 저장하므로, 동일 변동으로 제외돼도 다음 실행까지 억제가 유지됨. 임계값 밖으로 빠지면 맵에서 사라져 재진입 시 다시 알림. Vercel 서버리스라 메모리 대신 시트에 저장. |
| 발송 헬퍼 | [lib/telegram.ts](lib/telegram.ts) — `getOwnerTelegramSettings(sheetId)` 가 4개 값 일괄 반환. `TelegramRecv` 명시 N/0/false → `chatId: ''` 로 반환되어 자연스럽게 skip. `sendTelegram(chatId, text, {parseMode})` — 토큰/chatId 미설정 시 `skipped: true` fail-soft. |
| Cron | [.github/workflows/watchlist-alert.yml](.github/workflows/watchlist-alert.yml) — `cron: '0 * * * *'` (UTC). `workflow_dispatch` 입력으로 owner/threshold 수동 override 가능. |
| 메시지 포맷 | 보유/관심 그룹을 **각각 독립된 sendTelegram 호출**로 발송 (둘 다 변동이면 메시지 2건). 제목: `[보유종목 변동 알림 (<Owner>) — +X% 이상, -Y% 이하]` / `[관심종목 변동 알림 (...) — ...]`. 종목별 `🔴/🔵 티커 종목명` 헤더 + `<blockquote>` 박스 안에 `<b>±N% ±diff CUR</b>` / `어제 ⇒ 오늘 CUR`. parse_mode `HTML`. 변동률 큰 순 정렬. 변동 없는 그룹은 발송 생략. |
| UI | [public/fima.html](public/fima.html) — 정보 변경 모달 내 `📨 관심종목 알람(텔레그램)` 섹션. 모달 열 때 `GET /api/auth/change-telegram` 으로 현재값 로딩. `submitTelegramChange()` 가 POST. |

**텔레그램 표시 한계 (사용자 안내 시 주의)**:
- 봇 메시지 HTML 화이트리스트: `<b><i><u><s><code><pre><a><tg-spoiler><tg-emoji><blockquote>` 만 허용.
- **임의 색상/배경색/CSS 불가**. 상승/하락 색 분리는 박스로는 불가능하므로 종목 헤더의 🔴/🔵 이모지로 표현.
- `<blockquote>` 박스 색은 사용자 클라이언트의 액센트 컬러(Settings → Appearance → Color) 따라 단일 색.

**중복 정책**: 위 `_AlertState`로 같은 변동률은 다시 보내지 않습니다. 매수 희망가 도달은 `BUY:티커` 키로 한 번만 보내고, 가격이 희망가 위로 올라가면 키를 지워 다음 도달 때 다시 보냅니다.

**운영 설정**:
- Vercel 환경변수: `TELEGRAM_BOT_TOKEN` (전 Owner 공유) + `REPORT_SECRET` (이메일 리포트와 동일 값) + (선택) `TELEGRAM_WEBHOOK_SECRET`.
- 사용자별 chat_id / 수신여부 / 임계값은 **앱의 정보 변경 화면**에서 입력 → 자동으로 Master 시트에 저장됨. 사용자가 직접 시트 편집해도 동일하게 동작.
- 토큰 미설정 또는 사용자 chat_id 없는 Owner는 단순 skip — 시스템 자체는 정상 동작.

### 6-9. 보유종목 일일 현황 리포트 (텔레그램, 2026-05-29)

매주 화-토 07:00 KST에 보유종목 전체의 평가·손익·누적배당금을 텔레그램으로 발송합니다. 변동 알림과 별개의 정기 리포트.

| 항목 | 위치 / 구현 |
|---|---|
| 리포트 API | [app/api/holdings-report/route.ts](app/api/holdings-report/route.ts) — `OWNER_CONFIG` 순회. 각 Owner에 대해 `${REPORT_BASE_URL}/api/portfolio` 를 **self-fetch** 해 보유 종목 정보 재사용. `Sample` 제외. |
| 인증 | `Authorization: Bearer <REPORT_SECRET>` — 변동 알림 / 이메일 리포트와 동일 토큰 공유 |
| 베이스 URL | `process.env.REPORT_BASE_URL` (없으면 `https://fima.lim.kr`). Vercel 환경에서 self-fetch 시 사용. |
| Cron | [.github/workflows/holdings-report.yml](.github/workflows/holdings-report.yml) — `cron: '0 22 * * 1-5'` (UTC 월-금 22시 = **KST 화-토 07시**). `workflow_dispatch` 입력으로 특정 Owner override 가능. |
| 메시지 포맷 | 헤더 `[보유종목 현황 (Owner) — YYYY-MM-DD(요일)]\n📊 평가 X KRW · 손익 ±Y KRW (±Z%)` + 종목별 `<blockquote>` 박스. 박스 내부 3-4줄: ① `TICKER 종목명` ② `보유 N주 · 매입단가 P CUR · 매입금액 K KRW` ③ `손익 ±A KRW (±B%) · 평가 V KRW` ④ (배당 > 0 인 경우) `누적배당금 D KRW`. 손익률은 KRW 기준 통일(`pnl / purchaseAmt * 100`). |
| 메시지 분할 | 텔레그램 메시지 제한 4096자 초과 시 종목 청크 단위로 자동 분할 발송 (`MAX = 4000`, 청크 푸터에 `— N/M —` 표기). |
| 날짜 라벨 | `kstDateLabel()` 헬퍼가 UTC + 9시간으로 KST 변환 후 `YYYY-MM-DD(요일)` 반환. 요일은 한글(일/월/화/.../토). |

**보유종목 추출은 portfolio API에 위임** — 환율 환산, Split/Merge 누적, 보유 수량 계산 모두 그쪽에서 처리. 이 라우트는 단순히 결과를 텔레그램 메시지 형태로 포맷팅.

**수신 토글**: 변동 알림과 동일한 `TelegramRecv` 컬럼을 공유. `N` 으로 두면 변동 알림과 일일 리포트가 모두 중지됨 — 둘을 분리하려면 시트에 새 컬럼(`HoldingsReportRecv` 등) 추가 + 헬퍼 분기 필요.

#### 사용자 chat_id 확인 흐름 (webhook)

| 단계 | 상세 |
|---|---|
| 사용자 진입 | 텔레그램에서 봇 username 검색 → 1:1 대화에서 `/start` 또는 `/myid` 입력 |
| 텔레그램 → fima | `POST /api/telegram/webhook` 호출 ([app/api/telegram/webhook/route.ts](app/api/telegram/webhook/route.ts)) — message.chat.id 추출 |
| fima → 사용자 | `sendMessage` 로 chat_id 를 본인 채팅에 응답 (HTML, `<code>` 박스로 복사 편의) |
| 사용자 입력 | 정보 변경 모달의 `텔레그램 ID` 칸에 붙여넣기 → `텔레그램 설정 저장` |

**setWebhook 등록 (관리자 1회)**:
```bash
curl -X POST "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -d "url=https://fima.lim.kr/api/telegram/webhook" \
  -d "secret_token=<RANDOM>"
```
`secret_token` 사용 시 Vercel `TELEGRAM_WEBHOOK_SECRET` 환경변수에 동일 값 등록. 미사용 시 webhook URL 공개 노출에 따른 abuse 가능 (sendMessage 호출만 가능하지만 rate limit 없음).

`/start` 외 다른 메시지는 webhook 라우트에서 무시 — 봇은 chat_id 안내 외 다른 기능 없음.

---

### 6-10. 점검 알림 엔진 (2단계 묶음 D·E·F, 2026-12-17)

`/api/alerts`가 포트폴리오·Master 기준값·Rebalancing 목표·Favorate·야후 시세를 모아 [lib/alerts.ts](lib/alerts.ts)의 `evaluateAlerts()`(순수 함수)에 넘깁니다. 홈의 '점검 필요'와 텔레그램 보유 현황(화–토 07:00) 머리의 '점검 필요 N건'이 같은 결과를 씁니다.

| 규칙 | 기준 |
|---|---|
| 매수 희망가 도달 | 관심종목 현재가 ≤ `BuyPrice` (시간별 cron이 텔레그램으로도 1회 발송) |
| 단일 종목 집중 | **계좌별** — 한 종목이 그 계좌 자산의 `ConcentrationPct`(20%) 이상 |
| 현금 과다·부족 | **계좌·지역별** — 현금 ÷ (보유 평가액 + 현금). 목표 = ② Rebalancing CASH 행 → ① Targets 현금 → Master `TargetCashPct`, ± `CashBandPct`(10%p). 목표가 모두 없으면 `CashMaxPct`(25%) 초과 |
| 목표비중 이탈 | **계좌·지역별** — 그 계좌 종목 목표(없으면 공통 목표, 단 계좌가 목표 0% 초과인 공통 목표 종목을 하나라도 가질 때만)에서 ±`DriftBandPct`(5%p) 넘는 종목. **그 계좌·지역에 보유한 종목만** 비교 — 목표에만 있고 보유하지 않은 종목은 계좌 목표든 공통 목표든 알리지 않음(리밸런싱 주문 목록에서 다룸). 분모 = 계좌·지역 보유 평가액 + 그 지역 현금. 현금은 위 현금 규칙에서 판단 |
| 손절가·목표가 도달 | Holdings 시트 `StopPrice` / `TargetPrice` |
| 배당보다 큰 가격 손실 | 총수익이 마이너스 |
| 비정상 배당률 | 50% 초과 |
| 배당락 예상 | `estimateNextExDiv` — 3영업일 이내 |
| 52주 저점 근처 | 52주 범위 하위권 |

**목표비중 이탈에서 미보유 종목을 빼는 이유**(2026-12-28): 목표에만 있고 보유하지 않은 종목은 벗어난 것이 아니라 앞으로 살 종목이라, 홈이 아니라 리밸런싱 ④ 주문 목록에서 다룹니다. 알림 문구로 어떤 목표를 썼는지 구분할 수 있습니다.

| 알림 문구 | 사용한 목표 |
|---|---|
| `(허용 ±5%p, 공통 목표 기준)` | 계좌 목표가 없어 공통 행(Account 빈칸)을 빌려 씀 |
| `(허용 ±5%p)` | 그 계좌에 저장된 목표 |

비중 알림(집중·현금·이탈)은 계좌마다 운영 목표가 달라 **계좌별로** 계산합니다(2026-12-17). 홈에서 계좌를 고르면 그 계좌만, '전체'면 Master `Account` 열의 계좌마다 `/api/portfolio`를 부릅니다. 이때 바디에 `_memo`(점검 실행 id)를 넘겨 Ledger·Master·Holdings·시세·환율을 2분간 재사용합니다(일반 화면 요청은 메모 없음). 알림 id·제목에 계좌명이 들어가며(`drift:연금:KOREA`), 홈에서 누르면 리밸런싱의 그 계좌·지역이 선택됩니다.

- 홈 계좌 선택 시 `account`를 보내 그 계좌만 점검합니다(텔레그램 일일 리포트는 항상 전체).
- 사용자가 항목을 '확인'하면 7일 동안 숨김(브라우저 localStorage).

### 6-11. 성과 — 일별 평가액과 기간 수익률 (1단계 B, 3단계 I)

| 단계 | 구현 |
|---|---|
| 일별 평가액 | [lib/performance.ts](lib/performance.ts) `buildDailySeries` — Ledger를 날짜순으로 쌓고 종목별 일봉(야후, 한국 채권은 네이버)·환율로 매일 평가. 순입금(Flow)·현금 배당(Div) 함께 기록 |
| 저장 | [lib/performanceStore.ts](lib/performanceStore.ts) — `_PerfDaily` 탭에 범위(scope)별 저장. `isFresh`로 오늘 계산분이면 재사용. 옛 형식(Div 열 없음)은 자동 재계산 |
| 미리 계산 | `performance-precompute.yml` cron(KST 06:30)이 `/api/performance/precompute` 호출 |
| 수익률 | `periodTWR`(입출금 영향 제외), `periodXIRR`(30일 미만 기간은 표시 안 함), `periodMDD`, 지수(`BENCHMARKS`: KOSPI·S&P500·NASDAQ) 대비 %p |
| 금액 분해 | 기간 시작 평가액 + 순입금 + 가격·기타 + 배당 = 끝 평가액. 월별도 같은 분해 |
| 종목별 기여 | `contrib` 모드: 끝 평가액 − 시작 평가액 − 매수 + 매도 + 배당, 상위·하위 5개 |

> 야후 봉 날짜는 거래소 현지 자정 기준이라 UTC로 읽으면 한 달·하루 밀립니다. 반드시 [lib/yahooDate.ts](lib/yahooDate.ts)를 거치세요.

### 6-12. 배당·연금 (3단계 J)

[app/api/dividends/route.ts](app/api/dividends/route.ts):
- **받은 배당**: Ledger의 Dividend 행. 최근 12개월은 이번 달 포함 12개월(시작 계산에 `-13` 주의 — 한 달 짧던 버그를 고침). 올해는 이번 달까지만.
- **예상 연배당**: 보유 종목별 최근 12개월 주당 배당 × 지금 수량.
- **배당 캘린더**: `fetchDivEvents`(2년 월봉 배당 이력) → [lib/dividendCalendar.ts](lib/dividendCalendar.ts) `projectDividends`.
  - 간격 = 배당 간격 중앙값, 금액 = 최근 4번 주당 배당의 중앙값.
  - 지급일: 한국 ETF·월배당 배당락+3영업일 / 한국 주식 분기·반기 +50일(다음 평일) / 해외 +1영업일(간격 10일 이하) 또는 +5영업일.
  - 범위: 이번 달 ~ 3개월 뒤 달 말일(`payUntil = new Date(Date.UTC(y, m+3, 0))`). 배당락은 지났지만 지급 전이면 `past:true`.
  - 한국 ETF 판정: assetType etf/fund 또는 `KR_ETF_NAME` 정규식(KODEX·TIGER·SOL 등).
- **배당의 질**: 종목별 받은 배당 vs 가격 손익.

프론트 `incLoad`/`incRender`. 연금 로드맵은 `pensionProjection`(배당 성장률·추가 납입·인출 시작 연도·물가상승률). 설정은 `/api/pension-settings`로 Master에 저장(입력 후 0.9초 뒤 자동 저장). 예전에 브라우저(localStorage `fimaPensionConfig_*`, `fimaDivTarget_*`)에 있던 값은 서버에 값이 없을 때 한 번 옮기고 지웁니다.

### 6-13. 리밸런싱 — 자산군 목표와 주문 목록 (3단계 K)

계산 단위는 **계좌 × 지역(KOREA/USA)**. 계좌 '전체'는 계산하지 않음.

| 카드 | 내용 |
|---|---|
| ① 자산군 목표 | Targets 시트. 현재·목표·밴드·차이 막대, 종목 목표 합계와 비교, '종목 목표를 자산군 목표에 맞추기'(같은 비율로 조정) |
| ② 종목 목표 | Rebalancing 시트. **현재비중·목표비중·배분 금액 모두 리밸런싱 금액(종목 평가액 + 현금 + 추가 투자) 기준**. 맨 아래 💵 현금 행(`CASH`) — 주문 후 남길 현금 목표, '투입'(매수에 쓰일 현금)/'확보'(매도로 마련할 현금). 종목 목표 + 현금 목표 = 100% |
| ③ 투입 현금 | 보유 현금 + 추가 투자 금액(`#rbxExtra`) − 현금 목표 = 투입 가능 금액. **현금 목표는 ② 현금 행 값**(① 현금 자산군 목표와 다르면 표시). 리밸런싱 금액 = 지역 통화 보유 평가액 + 현금 + 추가 투자 |
| ④ 주문 목록 | 밴드를 벗어난 종목만(체크하면 전체), 매도 먼저. 매수 예산 = `cash + extra − 현금목표 + 매도대금`, 넘으면 매수 수량을 비율로 줄임. 정수 주, USA는 환전 필요액, 복사·엑셀 |

> 예상 비용(수수료·세금)은 사용자 요청으로 넣지 않습니다(2026-12-17).

**현금 행 저장 흐름**: 시트에 CASH 행이 없으면 `rbEnsureCashItem()`이 목표 0%의 가상 행(`_virtual: true`)을 `rbSheetItems`와 `rbAddedItems`에 넣습니다 → 💾 저장 때 `newItems`로 시트에 추가 → 저장 성공 시 `_virtual` 제거, 이후에는 `items`(수정)로 보냅니다. 다시 불러오면 이전 계좌·지역의 가상 행은 `rbAddedItems`에서 빠집니다.

**계좌별 종목 목표**: `/api/rebalancing`은 `{owner, region, account}`를 받아 그 계좌 행을 주고, 없으면 공통 행을 `source: 'shared'`로 줍니다. 화면은 공통 목표를 보여 줄 때 안내를 띄우고, 💾 저장하면 표 전체를 그 계좌 행으로 새로 추가합니다(공통 행은 그대로). `/api/rebalancing/save`의 수정·삭제는 요청의 `region`·`account`가 같은 행만 찾고, Account 열이 없으면 헤더 끝에 만듭니다.

> 홈 '목표비중 이탈'·'현금' 알림([lib/alerts.ts](lib/alerts.ts))도 같은 기준(계좌·지역 보유 평가액 + 그 지역 현금)이고, 계좌별로 계산합니다(6-10 참고). 단, 이탈 알림은 보유 종목만 보므로 ②·④에 보이는 미보유 종목이 홈에는 나오지 않습니다.

**방금 추가한 종목의 시세**: 종목을 추가한 직후에는 시트에 없어 현재가·52주·배당이 비므로, `rbFetchQuote(item)`가 `quoteTickers`로 바로 조회해 행에 채웁니다. 이미 현재가가 있는 보유 종목은 포트폴리오 현재가를 그대로 둡니다.

**예상 연배당 TTM/FWD**: 머리글을 누르면 `toggleRbDivMode()`가 `rbDivMode`를 바꿉니다(기본 TTM). 주당배당금은 표·재계산·합계·정렬·엑셀 모두 `rbDivPerShare()` 하나로 구합니다. FWD는 API의 `fwdDivPerShare`(최근 1회 배당 × Rebalancing 시트 연배당횟수)이며, 연배당횟수가 비어 있으면 '-'로 표시합니다.

### 6-14. 관심종목 열 (3단계 L)

`/api/watchlist`가 종목마다 `quoteForTicker`(현재가·52주) + `fetchDivEvents`(채권 ISIN 제외)를 병렬 호출합니다.
- 52주 위치 = `(price − low) / (high − low)`, 고점 대비 = `price / high − 1`.
- 배당률 = 최근 365일 배당 합계(`ttmDiv`) ÷ 현재가. 특별배당 포함. 50% 초과는 `divYieldWarn()`이 ⚠️ 표시.
- RSI 열은 `/api/stock-info` 응답의 `rsi`로 채웁니다(6-15).

### 6-15. 종목 상세 팝업·RSI·현지 통화 표시 (2026-12-21~23)

**팝업 열기**: 화면에서 종목명이나 티커를 `stkLink(ticker, innerHtml)`로 감싸면 누를 때 `showStockDetail`이 열립니다. 클릭이 행 펼침으로 번지지 않게 `stopPropagation`을 함께 합니다. 포트폴리오 통합 보유표, 성과의 종목별 기여, 배당 캘린더·배당의 질·월별 배당 표, 리밸런싱 ④ 주문 목록, 거래 조회에 붙어 있습니다. `innerHtml`은 그대로 출력되므로 종목명은 `pfxEsc()`로 이스케이프해서 넘기세요.

**RSI** ([app/api/stock-info/route.ts](app/api/stock-info/route.ts)):
- `calcRsi`(최신 값), `calcRsiSeries`(52주 시계열) — 일봉 종가, 14일, 와일더 방식. 시계열은 52주 이전 데이터부터 계산해 첫 값부터 안정적입니다.
- 70 이상 과매수, 30 이하 과매도. 기준과 색은 `rsiInfo()` 한 곳에서 정하지만, 팝업 게이지·차트의 30·70 선과 `?` 설명 문구는 따로 적혀 있으니 기준을 바꿀 때 함께 고치세요.

**통합 보유표의 현지 통화**: 평가금액·손익·배당·총수익의 원화 아래에 외화 금액을 표시합니다. 묶음·합계 줄은 안의 종목이 **모두 같은 외화일 때만** 표시하고, 통화가 섞이거나 원화면 표시하지 않습니다.

---

## 7. 환경 설정

### 7-1. `.env.local` 기본 변수 ([.env.example](.env.example))

| 변수 | 용도 |
|---|---|
| `GOOGLE_SHEET_ID` | Sample/게스트용 기본 시트 ID |
| `GOOGLE_CLIENT_EMAIL` | 서비스 계정 이메일 |
| `GOOGLE_PRIVATE_KEY` | 서비스 계정 비공개 키 (PEM, `\n` 포함 문자열) |
| `GOOGLE_SHEET_ID_LZ` / `_FOREST` / `_JENNY` / `_JACK` / `_ERIC` | 사용자별 스프레드시트 ID ([lib/config.ts](lib/config.ts)) |

### 7-2. 리포트·알림 변수

| 변수 | 용도 |
|---|---|
| `RESEND_API_KEY` | 이메일 발송 |
| `REPORT_SECRET` | cron 라우트 Bearer 토큰 (GitHub Secret과 같은 값) |
| `REPORT_BASE_URL` | `https://fima.lim.kr` (내부 self-fetch) |
| `TELEGRAM_BOT_TOKEN` | 텔레그램 봇 |
| `TELEGRAM_WEBHOOK_SECRET` | (선택) webhook 검증 |

### 7-3. `.env.local` vs `.env.production.local`
- **로컬 개발:** `.env.local` (.gitignore). 로컬에는 Google 인증 정보가 없을 수 있어 화면 확인은 가짜 응답(fetch 대체)으로 합니다.
- **운영:** Vercel 환경변수.

> **보안:** `.env.local`의 실제 값은 절대 커밋하지 말 것.

---

## 8. 실행 및 배포

### 로컬 개발
```bash
npm install
npm run dev            # http://localhost:3000/fima.html
npx tsc --noEmit -p .  # 타입 검사 (커밋 전 필수)
```

### 배포 절차 (모든 프로젝트 공통)
1. **`dev` 브랜치**에서 작업·커밋·푸시.
2. 개발서버(`fima-dev.lim.kr`, Ubuntu PM2)에서 확인. 개발서버가 내려가 있으면 로컬 확인 후 사용자에게 보고.
3. **사용자 승인 후** `main`에 fast-forward 병합 → push → Vercel 자동 배포 → `fima.lim.kr`.
4. `main` 직접 push 금지.

### GitHub Actions

| 워크플로 | cron (UTC) | KST | 하는 일 |
|---|---|---|---|
| `daily-report.yml` | `0 23 * * 1-5` | 화–토 08:00 | `/api/report/email` 이메일 리포트 |
| `holdings-report.yml` | `0 22 * * 1-5` | 화–토 07:00 | `/api/holdings-report` 텔레그램 보유 현황 |
| `watchlist-alert.yml` | `0 * * * *` | 매시 | `/api/watchlist/alert` 변동·매수 희망가 알림 |
| `performance-precompute.yml` | `30 21 * * *` | 매일 06:30 | `/api/performance/precompute` 일별 평가액 저장 |
| `update-tax-base.yml` | `0 21 * * *` | 매일 06:00 | `scripts/scrape_tax_base.js` → 운영의 `/api/tax-base/source`(서울)로 조회 → `public/data/tax_base.json` 커밋 |
| `irp-daily-report.yml` | `5 7 * * 1-5` | 평일 16:05 | `pension/` Python IRP 리포트 |
| `irp-weekly-report.yml` | `7 0 * * 6` | 토 09:07 | 〃 주간 |
| `irp-monthly-report.yml` | `17 0 1 * *` | 매월 1일 09:17 | 〃 월간 |

Repository Secret: `REPORT_SECRET` (IRP 워크플로의 비밀값은 [pension/README.md](pension/README.md) 참고).

---

## 9. 자주 하는 작업 가이드

### A. 새 Account Owner 추가
README의 'Account Owner 추가 방법' 참고. 요약: `OWNER_CONFIG`에 추가 → Vercel `GOOGLE_SHEET_ID_<NAME>` → 시트를 서비스 계정에 편집자로 공유 → Master에 Pin(선택) → 재배포.

### B. 새 API 라우트 추가
1. `app/api/새이름/route.ts` — `export async function POST(req)`.
2. `getOwnerSheetId(owner)`로 sheetId, `lib/sheets.ts` 헬퍼로 읽기·쓰기.
3. 순수 계산은 `lib/`에 따로 두고(예: `alerts.ts`, `dividendCalendar.ts`) 라우트는 자료 모으기만 — 테스트가 쉬워집니다.
4. 프론트에 `fetch('/api/새이름', {method:'POST', body: JSON.stringify({owner, ...})})`.

### C. 사용자 설정값 추가 (서버 저장)
`lib/alertSettings.ts`·`lib/pensionSettings.ts` 패턴을 따르세요: 필드 목록(`key`·`header`·범위) → Master 헤더를 찾아 없으면 끝에 열 추가 → 값은 2행. 부분 저장은 보낸 칸만 씁니다. 브라우저 localStorage에 설정을 두지 마세요(기기마다 달라짐).

### D. 새 시트 추가
`lib/holdings.ts`·`lib/targets.ts` 패턴: 읽을 때 시트가 없으면 빈 값, 첫 저장 때 `addSheet` 후 헤더 + 데이터 전체를 덮어쓰기.

### E. 새 탭·카드 추가 (fima.html)
- 새 화면 전용이면 `.v2-only` 클래스, 기존 화면과 제목이 달라야 하면 `rbx-title-old`/`rbx-title-new` 같은 쌍 클래스.
- 탭 진입 시 로딩은 맨 마지막 `switchTab` 감싸기에 추가.
- 기존 함수를 바꿀 때는 `window.X = function(){...}`로 감싸거나, 같은 이름 함수가 두 번 정의돼 있지 않은지 먼저 확인.
- 화면 확인: 로컬에서 `window.fetch`를 가짜 응답으로 바꿔 렌더링 확인 → `?v2=0` 기존 화면도 확인.

### F. 새 Trade 타입 추가
1. README의 Trade 표에 문서화.
2. `transactions` 입력 검증, `portfolio`, `portfolio-analysis`, **`lib/performance.ts`(`buildDailySeries`)**, `lib/positions.ts` 네 곳에 같은 분기 추가.
3. `fima.html` 거래 입력·수정 양식, `HEADER_TO_FIELD` 매핑.

> ⚠️ KRW 누적은 반드시 `Math.floor(price × qty × rate)` — [6-4](#6-4-krw-환산-계산-규칙--거래일별-floor-누적). 산식이 어긋나면 포트폴리오·성과 값이 불일치합니다(`?debug=1`로 대조).

### G. 이메일 리포트 디자인 변경
[app/api/report/email/route.ts](app/api/report/email/route.ts)의 HTML 템플릿(인라인 스타일 권장).

### H. 시세 로직 변경
새 기능은 [lib/quotes.ts](lib/quotes.ts), 기존 화면은 [lib/stock.ts](lib/stock.ts). 한국 종목은 `.KS` 실패 시 `.KQ` 재시도, 날짜는 `yahooDate.ts`. 회귀: 한국 주식·한국 ETF·미국 주식·채권 ISIN 각 1개.

### I. 복식장부 (분리됨)
[bookkeeping 저장소](https://github.com/LzLLC2022/bookkeeping)에서 작업. fima의 `bookkeeping` 파일들은 deprecated.

---

## 10. 흔한 버그와 해결 패턴

| 증상 | 원인 / 대처 |
|---|---|
| **API 401: 등록되지 않은 사용자** | `OWNER_CONFIG`에 추가 안 됐거나 환경변수 누락. Vercel 재배포 필요 |
| **`GOOGLE_PRIVATE_KEY` 형식 오류** | Vercel에 입력 시 `\n`이 실제 줄바꿈으로 들어가야 함. JSON 키 파일의 `private_key` 값 그대로 복사 |
| **시트 권한 오류 (403)** | 해당 스프레드시트를 서비스 계정 이메일에 **편집자**로 공유 안 함 |
| **시세/환율이 N/A** | Yahoo/Naver 일시 오류 → 잠시 후 재시도. 또는 [lib/stock.ts](lib/stock.ts)의 파싱 로직이 응답 형식 변경에 못 따라감 |
| **기준일 종가가 현재가로 표시** | 주말/공휴일 → 직전 거래일 자동 사용. 14일 초과 과거는 지원 안 됨 |
| **이메일이 안 옴** | 1) Master 시트에 Email 컬럼 없음 또는 비어 있음, 2) `RESEND_API_KEY` 미설정, 3) 도메인 인증 미완료, 4) Sample 사용자는 항상 skip |
| **GitHub Actions cron이 안 돔** | Vercel 환경변수 `REPORT_SECRET`과 GitHub Secret 값 일치 필수. 또한 GitHub은 cron 정시에 정확히 안 돌고 5~15분 지연 가능 |
| **`NEXT_PUBLIC_` 변수가 client에서 안 보임** | Next는 `NEXT_PUBLIC_` 접두사만 client 번들에 포함. 현재 코드는 `NEXT_PUBLIC_` 변수 없음 — 모두 서버 전용 |
| **TypeScript strict 빌드 에러** | `strict: true` ([tsconfig.json:6](tsconfig.json#L6)). `any` 사용 시 `: any` 명시 또는 union/제네릭 정확히. Sheets 응답은 모두 `any[][]`로 받는 패턴이 일반적 |
| **서버/클라이언트 컴포넌트 혼동** | 본 프로젝트는 사실상 server-only (page.tsx는 리다이렉트, 실제 UI는 정적 HTML). React 컴포넌트가 거의 없으므로 보통은 무관 |
| **CORS** | fima API 라우트는 모두 same-origin (fima.html이 같은 도메인에서 호출). cross-origin 허용 필요한 라우트 없음. (구 bookkeeping/route.ts의 CORS 화이트리스트는 분리 이후 무관) |
| **Vercel function timeout** | Vercel Hobby 플랜은 10초, Pro는 60초. `portfolio-analysis`나 `report/email`처럼 외부 fetch 많은 라우트는 timeout 위험 |
| **야후 월말·일별 값이 한 달(하루) 밀림** | 봉 시작 시각이 거래소 현지 자정 → UTC로 읽으면 전날·전월. `lib/yahooDate.ts`로 변환 |
| **한국 종목 시세·YTD 없음** | `.KS`로 못 찾는 코스닥 종목 → `.KQ` 재시도. 네이버 일봉은 수정주가라 과거 평가가 어긋날 수 있어 일별 계산은 야후 우선 |
| **같은 이름 함수·핸들러 충돌 (fima.html)** | 뒤에 정의된 것이 이김. 2026-12-17 실험실 세금 표가 `_pfTaxSelectYear`를 덮어써 보이는 표 대신 숨은 표가 바뀌던 사례 → `_labPfTaxSelectYear`로 분리 |
| **새 화면 카드가 기존 화면에 보임 / 반대** | `.v2-only` 누락, 또는 `applyV2Layout()`이 블록을 옮기기 전에 렌더링. `?v2=0`과 기본 화면 둘 다 확인 |
| **변경 후 즉시 반영 안 됨** | Vercel은 캐시 사용. 강제 새로고침(Ctrl+F5) 또는 fima.html 끝에 `?v=날짜` 쿼리 붙이는 패턴 권장 |
| **main에 올렸는데 운영이 그대로 (Vercel 'success')** | dev 푸시로 같은 커밋의 Preview 배포만 생기고 main 푸시의 Production 배포가 안 만들어지는 경우가 있음(2026-12-17, 5b37b9e). GitHub API `repos/<저장소>/deployments`에서 해당 커밋에 `Production`이 있는지 확인 → 없으면 빈 커밋(`git commit --allow-empty`)을 dev → main으로 올려 다시 배포. 배포 확인은 새 코드에만 있는 문자열을 `curl`로 찾기 |
| **배당·분할 행이 '0주 0'으로 보임** | Ledger의 Dividend 행은 금액이 Dividend 열에 있고 Quantity·Price가 빔. 거래 목록을 보여 줄 때 거래 유형별로 열을 고르거나, 매매만 보여 줄 곳은 Buy·Sell로 거르기 |
| **리밸런싱 현재비중이 화면마다 다름** | 분모가 '종목 평가액만'인지 '종목 + 현금'인지, 계좌를 나눴는지 확인. 리밸런싱 ②·③·④와 홈 비중 알림 모두 계좌·지역별, 현금 포함(2026-12-17 통일) |
| **보유하지 않은 종목이 목표비중 이탈로 뜸** | 2026-12-28 수정. 공통 목표를 빌려 쓰는 경우만 고쳐 계좌 목표에서는 계속 뜨던 사례 → `evaluateAlerts` 3)에서 목표 출처와 관계없이 보유 종목만 비교. 다시 생기면 알림 문구에 '공통 목표 기준'이 있는지부터 확인(6-10) |

---

## 11. 부록 — 데이터 흐름 예시 (포트폴리오 탭 클릭 → 화면 표시)

```
1. 사용자가 "포트폴리오" 탭 클릭
   public/fima.html → switchTab() → renderPortfolio() + 통합 보유표(pfx*)
2. fetch('/api/portfolio', { method: 'POST', body: { owner, accountOwner } })
3. app/api/portfolio/route.ts POST 핸들러
   ├─ getOwnerSheetId(owner)          ← lib/config.ts
   ├─ getSheetValues(sheetId, 'Ledger') ← lib/sheets.ts
   ├─ getSheetValues(sheetId, 'Master')
   ├─ 거래 누적 → 보유 수량/평단가 계산
   ├─ 각 티커별 getStockPrice() / getExchangeRate() ← lib/stock.ts
   │    (여러 종목 병렬 처리)
   └─ Region별 그룹화 + 합계 → JSON 응답
4. fima.html이 응답 받아 테이블 + 카드 렌더
```

이 흐름을 이해하면 새 기능 추가/디버깅이 훨씬 수월합니다.
