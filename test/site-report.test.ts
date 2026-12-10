import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageInfo } from '../src/site-report/image.js';
import { cleanPin, finalProblems, type ReportFile } from '../src/site-report/model.js';
import { drawingLetter, siteReportHtml, snippetBox } from '../src/views/site-report-document.js';
import { siteReport } from '../src/forms/site-report.js';
import { FORMS } from '../src/forms/registry.js';
import { buildWorkbook } from '../src/lib/excel.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
// Smallest valid-looking JPEG header: SOI, APP0, SOF0 with 640 x 480.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

test('pictures are recognised by their bytes, not their name', () => {
  assert.deepEqual(imageInfo(PNG), { mime: 'image/png', width: 1, height: 1 });
  assert.deepEqual(imageInfo(JPEG), { mime: 'image/jpeg', width: 640, height: 480 });
  assert.equal(imageInfo(Buffer.from('%PDF-1.7 not a picture at all, sorry')), null);
  assert.equal(imageInfo(Buffer.alloc(10)), null);
});

test('the close-up keeps the marker on the spot and stays inside the drawing', () => {
  // Middle of a 4000 x 2000 drawing: marker in the middle of the 300 x 200 box.
  const mid = snippetBox(4000, 2000, 0.5, 0.5);
  assert.equal(mid.mx, 150);
  assert.equal(mid.my, 100);
  // Top-left corner: the view stops at the edge, so the marker moves towards the corner.
  const corner = snippetBox(4000, 2000, 0, 0);
  assert.equal(corner.bgX, 0);
  assert.equal(corner.bgY, 0);
  assert.equal(corner.mx, 0);
  // Bottom-right corner: background is pulled as far as it goes and no further.
  const end = snippetBox(4000, 2000, 1, 1);
  assert.equal(Math.round(end.bgW + end.bgX), 300);
  assert.equal(Math.round(end.bgH + end.bgY), 200);
  assert.equal(end.mx, 300);
});

test('drawings are lettered A, B … Z, AA', () => {
  assert.deepEqual([0, 1, 25, 26, 27].map(drawingLetter), ['A', 'B', 'Z', 'AA', 'AB']);
});

test('a position must be on one of the report\'s own drawings', () => {
  const ids = new Set(['d1']);
  assert.deepEqual(cleanPin({ drawing: 'd1', x: 0.2, y: 0.9 }, ids), { drawing: 'd1', x: 0.2, y: 0.9 });
  assert.equal(cleanPin({ drawing: 'other', x: 0.2, y: 0.9 }, ids), undefined);
  assert.equal(cleanPin({ drawing: 'd1', x: 1.2, y: 0.9 }, ids), undefined);
  assert.equal(cleanPin(null, ids), null);
  assert.equal(cleanPin(undefined, ids), undefined);
});

const photo = (id: string, description: string, pin?: [string, number, number]): ReportFile => ({
  id, kind: 'photo', position: Number(id.slice(1)), name: '', mime: 'image/png', width: 1, height: 1, description,
  pin_drawing: pin?.[0] ?? null, pin_x: pin?.[1] ?? null, pin_y: pin?.[2] ?? null,
  taken_at: null, taken_source: null, lat: null, lng: null, geo_accuracy: null, geo_source: null,
});

test('final submit needs the site details, a photo and every description', () => {
  const details = { site_name: 'Acme DC', client: 'Acme', technician_name: 'Tech One', report_date: '2026-12-09' };
  assert.deepEqual(finalProblems(details, [photo('p1', 'Gate')]), []);
  assert.deepEqual(finalProblems(details, []), ['Add at least one photo']);
  assert.deepEqual(finalProblems({ ...details, client: '' }, [photo('p1', 'Gate'), photo('p2', ' ')]), ['Client is required', 'Photo 2: add a description']);
});

test('the report document numbers photos and puts each drawing in once', () => {
  const drawing = { ...photo('d1', ''), kind: 'drawing' as const, name: 'Ground <floor>', width: 4000, height: 2000, bytes: PNG };
  const files = [drawing, { ...photo('p1', 'Gate <3>', ['d1', 0.5, 0.5]), bytes: PNG }, { ...photo('p2', 'No pin'), bytes: PNG }];
  const doc = siteReportHtml(siteReport, { reference: 'SR-261209-AB12', created_at: new Date(), status: 'final', data: { site_name: 'Acme', client: 'C', technician_name: 'T', report_date: '2026-12-09' } }, files);
  assert.equal(doc.split(PNG.toString('base64')).length - 1, 3); // drawing once (CSS) + two photos
  assert.match(doc, /Photo 2 of 2/);
  assert.match(doc, /Gate &lt;3&gt;/);
  assert.match(doc, /Ground &lt;floor&gt;/);
  assert.match(doc, /Not marked on a drawing/);
  assert.doesNotMatch(doc, /Draft ·/);
});

test('Site Report is listed and gets its own Excel sheet with photo counts', () => {
  assert.ok(FORMS.includes(siteReport));
  const wb = buildWorkbook([{ id: '1', form_slug: 'site-report', reference: 'SR-1', created_at: new Date(), data: { site_name: 'Acme', photo_count: 4, drawing_count: 2 }, email_status: 'sent' }]);
  const ws = wb.getWorksheet('Site Report')!;
  const headers = (ws.getRow(1).values as unknown[]).slice(1);
  assert.ok(headers.includes('Photos'));
  assert.equal(ws.getRow(2).getCell(headers.indexOf('Photos') + 1).value, '4');
});
