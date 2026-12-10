import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanStamp } from '../src/site-report/model.js';
import { stampHtml } from '../src/views/site-report-document.js';

test('a photo keeps its time and location, rounded and labelled by source', () => {
  const s = cleanStamp({ taken_at: '2026-12-09T12:22:10.000Z', taken_src: 'photo', lat: '-25.7812333', lng: '28.2765333', geo_src: 'photo' });
  assert.equal(s.taken_at?.toISOString(), '2026-12-09T12:22:10.000Z');
  assert.equal(s.taken_source, 'photo');
  assert.equal(s.lat, -25.781233);
  assert.equal(s.lng, 28.276533);
  assert.equal(s.geo_source, 'photo');
  assert.equal(s.geo_accuracy, null);
});

test('nonsense is dropped, never refused', () => {
  assert.deepEqual(cleanStamp({}), { taken_at: null, taken_source: null, lat: null, lng: null, geo_accuracy: null, geo_source: null });
  const s = cleanStamp({ taken_at: 'yesterday', lat: '95', lng: '10', acc: '-3' });
  assert.equal(s.taken_at, null);
  assert.equal(s.lat, null);
  assert.equal(cleanStamp({ lat: '0', lng: '0' }).lat, null, '0,0 is a broken GPS fix');
  assert.equal(cleanStamp({ taken_at: new Date(Date.now() + 3 * 86_400_000).toISOString() }).taken_at, null, 'not days in the future');
  const d = cleanStamp({ lat: '-25.5', lng: '28.1', acc: '12.4', geo_src: 'whatever', taken_at: '2026-12-10T06:00:00Z', taken_src: 'x' });
  assert.equal(d.geo_source, 'device');
  assert.equal(d.geo_accuracy, 12);
  assert.equal(d.taken_source, 'device');
});

test('the report shows when and where, or says it is not available', () => {
  const out = stampHtml({ taken_at: new Date('2026-12-09T12:22:10Z'), taken_source: 'photo', lat: -25.781233, lng: 28.276533, geo_accuracy: 8, geo_source: 'device' }).value;
  assert.match(out, /09 Dec 2026, 14:22:10/);
  assert.match(out, /-25\.781233, 28\.276533/);
  assert.match(out, /±8 m/);
  assert.match(out, /openstreetmap\.org\/\?mlat=-25\.781233&amp;mlon=28\.276533#map=18\/-25\.781233\/28\.276533/);
  const none = stampHtml({ taken_at: null, taken_source: null, lat: null, lng: null, geo_accuracy: null, geo_source: null }).value;
  assert.match(none, /Time not available/);
  assert.match(none, /Location not available/);
});
