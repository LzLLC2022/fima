const fs = require('fs');
const path = require('path');

// 1. 대상 종목 맵핑 — 앱의 재수집 기능(lib/taxBaseCollect.ts)과 함께 쓴다
const etfMap = require('../lib/tax_base_sources.json');

// 2. 수집 — GitHub Actions(해외 IP)에는 자료를 주지 않는 운용사가 있어 서울에서 도는
//    /api/tax-base/source 를 거친다. 운용사별 처리는 lib/taxBaseCollect.ts 에 있다.
const SOURCE_URL = 'https://fima.lim.kr/api/tax-base/source';

async function fetchMonths(ticker, info) {
  if (info.id === 'TODO') return {};
  const res = await fetch(`${SOURCE_URL}?ticker=${ticker}`, { signal: AbortSignal.timeout(30000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.months) throw new Error(json.error || `HTTP ${res.status}`);
  return json.months;
}

async function scrapeTaxBase() {
  const publicDataDir = path.join(__dirname, '../public/data');
  if (!fs.existsSync(publicDataDir)) fs.mkdirSync(publicDataDir, { recursive: true });
  const logPath = path.join(publicDataDir, 'tax_base.log');
  const now = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
  let logMessage = `[${now}] Scrape started.\n`;

  try {
    console.log("Starting ETF tax base scraper...");
    const finalData = {};
    let emptyTickers = [];
    let errorDetails = [];
    
    for (const [ticker, info] of Object.entries(etfMap)) {
      console.log(`Scraping ${info.provider} ETF: ${ticker}...`);
      try {
        const data = await fetchMonths(ticker, info);
        if (Object.keys(data).length > 0) {
          finalData[ticker] = data;
        } else {
          emptyTickers.push(`${info.name}(${ticker})`);
        }
      } catch (err) {
        errorDetails.push(`[${info.name}(${ticker})] ${err.message}`);
      }
    }
    
    const outputPath = path.join(publicDataDir, 'tax_base.json');
    let existingData = {};
    if (fs.existsSync(outputPath)) {
      try { existingData = JSON.parse(fs.readFileSync(outputPath, 'utf8')); } catch(e) {}
    }
    
    const originalDataStr = JSON.stringify(existingData);
    
    let updatedCount = 0;
    for (const ticker of Object.keys(etfMap)) {
      if (finalData[ticker]) {
        if (!existingData[ticker] || !existingData[ticker].name) {
          existingData[ticker] = { name: etfMap[ticker].name, data: {} };
        }
        existingData[ticker].name = etfMap[ticker].name; // 항상 최신 이름으로 업데이트
        Object.assign(existingData[ticker].data, finalData[ticker]);
        updatedCount++;
        console.log(`Fetched data for ${ticker} (${existingData[ticker].name})`);
      }
    }

    const isDataChanged = originalDataStr !== JSON.stringify(existingData);

    fs.writeFileSync(outputPath, JSON.stringify(existingData, null, 2));
    console.log(`\nSuccessfully saved data to ${outputPath} (Changed: ${isDataChanged})`);
    
    logMessage += `[${now}] Scrape finished. Fetched: ${updatedCount}, Empty: ${emptyTickers.length}, Errors: ${errorDetails.length}. Data changed: ${isDataChanged ? 'Yes' : 'No'}\n`;
    if (emptyTickers.length > 0) {
      logMessage += `  - Empty: ${emptyTickers.join(', ')}\n`;
    }
    if (errorDetails.length > 0) {
      logMessage += `  - Errors:\n    ${errorDetails.join('\n    ')}\n`;
    }
  } catch (err) {
    console.error('Scraper failed:', err);
    logMessage += `[${now}] Scrape failed with error: ${err.message}\n`;
  }

  // 로그 파일에 기록 (누적)
  fs.appendFileSync(logPath, logMessage);

  // GitHub 자동 푸시
  try {
    console.log('\nCommitting and pushing files to GitHub...');
    const { execSync } = require('child_process');
    
    // json과 log 파일 모두 추가
    execSync('git add public/data/tax_base.json public/data/tax_base.log', { stdio: 'inherit' });
    
    const status = execSync('git status --porcelain public/data/tax_base.json public/data/tax_base.log').toString();
    if (status.trim() !== '') {
      const dateStr = new Date().toISOString().split('T')[0];
      execSync(`git commit -m "Update tax_base data and log (${dateStr})"`, { stdio: 'inherit' });
      execSync('git push origin main', { stdio: 'inherit' });
      console.log('Successfully pushed to GitHub!');
    } else {
      console.log('No new changes in data or log to push.');
    }
  } catch (err) {
    console.error('Failed to push to GitHub:', err.message);
  }
}

scrapeTaxBase();
