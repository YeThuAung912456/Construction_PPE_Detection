import assert from 'node:assert/strict';
import { publisherUrl } from './app/publisher.mjs';

const unitId = 'CCTV-000001';
assert.equal(
  publisherUrl('rtmp://192.0.2.10:1935', unitId, 'test-token'),
  'rtmp://192.0.2.10:1935/CCTV-000001?user=CCTV-000001&pass=test-token',
);
const secureUrl = new URL(publisherUrl('rtmps://video.example.com:1936/', unitId, 'a+b&c'));
assert.equal(secureUrl.protocol, 'rtmps:');
assert.equal(secureUrl.searchParams.get('pass'), 'a+b&c');
for (const invalidOrigin of ['', 'https://video.example.com', 'rtmp://', 'rtmp:///x', 'rtmp://host:65536',
  'rtmp://user@host', 'rtmp://host/path', 'rtmp://host?pass=wrong', 'rtmp://host#fragment']) {
  assert.equal(publisherUrl(invalidOrigin, unitId, 'test-token'), '');
}
console.log('CCTV publisher URL checks passed.');
