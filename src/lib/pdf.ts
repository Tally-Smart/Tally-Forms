import puppeteer, { type Browser } from 'puppeteer-core';
import { config } from '../config.js';

// One shared headless Chromium renders every PDF. Pages run with JavaScript off and
// no network access: the document is self-contained (logo and signatures are data: URLs).

let browserP: Promise<Browser> | null = null;

function browser(): Promise<Browser> {
  if (!browserP) {
    browserP = puppeteer
      .launch({
        executablePath: config.chromePath,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
      })
      .then((b) => {
        b.on('disconnected', () => (browserP = null));
        return b;
      })
      .catch((e) => {
        browserP = null;
        throw e;
      });
  }
  return browserP;
}

export async function renderPdf(documentHtml: string, footerLeft: string, companyLine = 'Tally Solutions (Pty) Ltd · www.tallysolutions.co.za'): Promise<Buffer> {
  const page = await (await browser()).newPage();
  try {
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (r) => (r.url().startsWith('data:') ? r.continue() : r.abort()));
    await page.setContent(documentHtml, { waitUntil: 'load', timeout: 30_000 });
    const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const safe = esc(footerLeft);
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '10mm', bottom: '14mm', left: '8mm', right: '8mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;font-size:7px;color:#888;padding:0 10mm;display:flex;justify-content:space-between;font-family:Arial">
        <span>${esc(companyLine)}</span><span>${safe}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
    });
    return Buffer.from(pdf);
  } finally {
    await page.close().catch(() => {});
  }
}

export async function closePdf(): Promise<void> {
  if (browserP) await (await browserP).close().catch(() => {});
  browserP = null;
}
