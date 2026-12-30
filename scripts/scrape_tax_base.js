const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

// 1. 대상 종목 맵핑 — 앱의 재수집 기능(lib/taxBaseCollect.ts)과 함께 쓴다
const etfMap = require('../lib/tax_base_sources.json');

async function scrapeProvider(page, ticker, info) {
  try {
    let result = {};
    if (info.provider === 'PLUS') {
      console.log(`[${ticker}] Fetching PLUS...`);
      await page.goto(`https://www.plusetf.co.kr/product/detail?n=${info.id}`, { waitUntil: 'networkidle2' });
      
      result = await page.$$eval('#dividendListBody tr', trs => {
        let data = {};
        trs.forEach(tr => {
          const tds = tr.querySelectorAll('td');
          if (tds.length >= 4) {
            let dateRaw = tds[0].innerText.trim();
            let date = dateRaw.replace(/\./g, '').substring(0, 6);
            let dividendStr = tds[2].innerText.trim().replace(/,/g, '');
            let taxBaseStr = tds[3].innerText.trim().replace(/,/g, '');
            
            let dividend = parseInt(dividendStr, 10);
            let taxBase = parseInt(taxBaseStr, 10);
            if (date && !isNaN(taxBase) && !isNaN(dividend)) {
              data[date] = { dividend, taxBase };
            }
          }
        });
        return data;
      });
      console.log(`[${ticker}] Extracted data:`, result);

    } else if (info.provider === 'KODEX') {
      console.log(`[${ticker}] Fetching KODEX API...`);
      if (info.id === 'TODO') return {};
      const apiUrl = `https://m.samsungfund.com/api/v1/kodex/divid-info.do?id=${info.id}`;
      try {
        const response = await fetch(apiUrl);
        const json = await response.json();
        if (json && json.dividList) {
          json.dividList.forEach(item => {
             if (item.basicD && item.taxDividA && item.dividA) {
               const date = item.basicD.substring(0, 6);
               const taxBase = parseInt(item.taxDividA, 10);
               const dividend = parseInt(item.dividA, 10);
               if (!isNaN(taxBase) && !isNaN(dividend)) {
                 result[date] = { dividend, taxBase };
               }
             }
          });
        }
      } catch (err) {
        throw new Error(`KODEX API Error: ${err.message}`);
      }
      console.log(`[${ticker}] Extracted data:`, result);
      
    } else if (info.provider === 'TIGER') {
      console.log(`[${ticker}] Fetching TIGER API...`);
      const apiUrl = `https://investments.miraeasset.com/tigeretf/ko/product/search/detail/refDivAjax.ajax`;
      try {
        for (let pageIdx = 1; pageIdx <= 3; pageIdx++) {
          const response = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `ksdFund=${info.isin}&pageIndex=${pageIdx}`
          });
          const html = await response.text();
          if (!html || !html.includes('<tr')) break; // No more data
          
          const trs = html.split(/<\/tr>/i);
          trs.forEach(tr => {
            const tds = tr.match(/<td[^>]*>([\s\S]*?)<\/td>/gi);
            if (tds && tds.length >= 4) {
              const dateRaw = tds[0].replace(/<[^>]+>/g, '').trim();
              const dividendStr = tds[2].replace(/<[^>]+>/g, '').replace(/,/g, '').trim();
              const taxBaseStr = tds[3].replace(/<[^>]+>/g, '').replace(/,/g, '').trim();
              const date = dateRaw.replace(/[\.\-]/g, '').substring(0, 6);
              
              const dividend = parseInt(dividendStr, 10);
              const taxBase = parseInt(taxBaseStr, 10);
              if (date && !isNaN(taxBase) && !isNaN(dividend)) {
                result[date] = { dividend, taxBase };
              }
            }
          });
        }
      } catch (err) {
        throw new Error(`TIGER API Error: ${err.message}`);
      }
      console.log(`[${ticker}] Extracted data:`, result);

    } else if (info.provider === 'SOL') {
      console.log(`[${ticker}] Fetching SOL API...`);
      if (info.id.includes('TODO')) return {};
      const apiUrl = `https://www.soletf.com/api/etf/pds/dividend/${info.id}`;
      try {
        const response = await fetch(apiUrl);
        const json = await response.json();
        if (json && json.items) {
          json.items.forEach(item => {
            if (item.WORK_DT && item.WEEK_PRI !== undefined && item.DIVIDEND_PRI !== undefined) {
              const date = item.WORK_DT.substring(0, 6);
              const dividend = parseInt(item.DIVIDEND_PRI, 10);
              const taxBase = parseInt(item.WEEK_PRI, 10);
              if (!isNaN(taxBase) && !isNaN(dividend)) {
                result[date] = { dividend, taxBase };
              }
            }
          });
        }
      } catch (err) {
        throw new Error(`SOL API Error: ${err.message}`);
      }
      console.log(`[${ticker}] Extracted data:`, result);

    } else if (info.provider === 'ACE') {
      console.log(`[${ticker}] Fetching ACE API...`);
      const apiUrl = `https://papi.aceetf.co.kr/api/funds/${info.id}/dividend?page=1`;
      try {
        const response = await fetch(apiUrl);
        const json = await response.json();
        if (json && json.dividendList) {
          json.dividendList.forEach(item => {
            if (item.std_DT && item.tax_PRI !== undefined && item.dividend_PRI !== undefined) {
              const date = item.std_DT.substring(0, 6);
              const dividend = parseInt(item.dividend_PRI, 10);
              const taxBase = parseInt(item.tax_PRI, 10);
              if (!isNaN(taxBase) && !isNaN(dividend)) {
                result[date] = { dividend, taxBase };
              }
            }
          });
        }
      } catch (err) {
        throw new Error(`ACE API Error: ${err.message}`);
      }
      console.log(`[${ticker}] Extracted data:`, result);
    }
    return result;
  } catch (err) {
    throw err;
  }
}

async function scrapeTaxBase() {
  const publicDataDir = path.join(__dirname, '../public/data');
  if (!fs.existsSync(publicDataDir)) fs.mkdirSync(publicDataDir, { recursive: true });
  const logPath = path.join(publicDataDir, 'tax_base.log');
  const now = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
  let logMessage = `[${now}] Scrape started.\n`;

  try {
    console.log("Starting ETF tax base scraper with Puppeteer...");
    const browser = await puppeteer.launch({ headless: "new", args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    
    const finalData = {};
    let emptyTickers = [];
    let errorDetails = [];
    
    for (const [ticker, info] of Object.entries(etfMap)) {
      console.log(`Scraping ${info.provider} ETF: ${ticker}...`);
      try {
        const data = await scrapeProvider(page, ticker, info);
        if (Object.keys(data).length > 0) {
          finalData[ticker] = data;
        } else {
          emptyTickers.push(`${info.name}(${ticker})`);
        }
      } catch (err) {
        errorDetails.push(`[${info.name}(${ticker})] ${err.message}`);
      }
    }
    
    await browser.close();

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
