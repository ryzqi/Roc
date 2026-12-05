import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https from 'node:https';
import {syncBuiltinESMExports} from 'node:module';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let addressApi, reader;
before(async () => {
  [addressApi, reader] = await Promise.all([
    importTypeScriptModule('src/main/services/network/public-network-address.ts', {platform: 'node'}),
    importTypeScriptModule('src/main/services/network/public-http-reader.ts', {platform: 'node'})
  ]);
});

test('public address policy rejects the full set of special IPv4 ranges used by both readers', () => {
  for (const address of [
    '0.0.0.0', '0.255.255.255', '10.0.0.0', '10.255.255.255',
    '100.64.0.0', '100.127.255.255', '127.0.0.0', '127.255.255.255',
    '169.254.0.0', '169.254.255.255', '172.16.0.0', '172.31.255.255',
    '192.0.0.0', '192.0.0.255', '192.0.2.0', '192.0.2.255',
    '192.88.99.0', '192.88.99.255', '192.168.0.0', '192.168.255.255',
    '198.18.0.0', '198.19.255.255', '198.51.100.0', '198.51.100.255',
    '203.0.113.0', '203.0.113.255', '224.0.0.0', '239.255.255.255',
    '240.0.0.0', '255.255.255.255'
  ]) assert.equal(addressApi.isPublicNetworkAddress(address), false, address);
});

test('public IPv4 addresses surrounding blocked ranges remain usable', () => {
  for (const address of [
    '1.0.0.1', '8.8.8.8', '93.184.216.34', '100.63.255.255', '100.128.0.0',
    '126.255.255.255', '128.0.0.0', '169.253.255.255', '169.255.0.0',
    '172.15.255.255', '172.32.0.0', '191.255.255.255', '192.0.1.0', '192.0.1.255',
    '192.0.3.0', '192.0.255.255', '192.1.0.0', '192.2.0.0', '192.2.255.255', '192.3.0.0',
    '192.88.98.255', '192.88.100.0', '192.167.255.255', '192.169.0.0',
    '198.17.255.255', '198.20.0.0', '198.51.99.255', '198.51.101.0',
    '203.0.112.255', '203.0.114.0', '223.255.255.255'
  ]) assert.equal(addressApi.isPublicNetworkAddress(address), true, address);
});

test('expanded, compressed and mixed IPv6 spellings preserve the same security boundary', () => {
  const cases = [
    [false, ['::', '0:0:0:0:0:0:0:0', '0000:0000:0000:0000:0000:0000:0000:0000']],
    [false, ['::1', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['::ffff:8.8.8.8', '::ffff:808:808', '0:0:0:0:0:ffff:808:808', '0000:0000:0000:0000:0000:FFFF:0808:0808']],
    [false, ['::ffff:127.0.0.1', '0:0:0:0:0:ffff:7f00:1']],
    [false, ['::8.8.8.8', '0:0:0:0:0:0:808:808']],
    [false, ['64:ff9b::8.8.8.8', '0064:ff9b:0000:0000:0000:0000:0808:0808']],
    [false, ['100::1', '0100:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['2001::1', '2001:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['2001:1ff::1', '2001:01ff:0000:0000:0000:0000:0000:0001']],
    [false, ['2001:db8::1', '2001:0DB8:0000:0000:0000:0000:0000:0001']],
    [false, ['2002::1', '2002:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['3fff::1', '3FFF:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['3fff:fff::1', '3fff:0fff:0000:0000:0000:0000:0000:0001']],
    [false, ['fc00::1', 'fc00:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['fe80::1', 'FE80:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['fec0::1', 'fec0:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['ff02::1', 'ff02:0000:0000:0000:0000:0000:0000:0001']],
    [false, ['4000::1', '4000:0000:0000:0000:0000:0000:0000:0001']],
    [true, ['2000::1', '2000:0000:0000:0000:0000:0000:0000:0001']],
    [true, ['2001:200::1', '2001:0200:0000:0000:0000:0000:0000:0001']],
    [true, ['2001:4860:4860::8888', '2001:4860:4860:0000:0000:0000:0000:8888']],
    [true, ['2606:4700:4700::1111', '2606:4700:4700:0000:0000:0000:0000:1111']],
    [true, ['2606:4700::8.8.8.8', '2606:4700:0000:0000:0000:0000:0808:0808']],
    [true, ['3ffe:ffff::1', '3ffe:ffff:0000:0000:0000:0000:0000:0001']],
    [true, ['3fff:1000::1', '3fff:1000:0000:0000:0000:0000:0000:0001']]
  ];
  for (const [expected, spellings] of cases) {
    for (const address of spellings) assert.equal(addressApi.isPublicNetworkAddress(address), expected, address);
  }
});

test('non-numeric, malformed and scoped addresses fail closed', () => {
  for (const address of [
    '', 'localhost', 'https://8.8.8.8', '8.8.8.8:443', ' 8.8.8.8', '8.8.8.8\n',
    '127.1', '2130706433', '0x7f000001', '0177.0.0.1', '8.8.8.256', '-1.8.8.8',
    '2606:::1', '2606::1::1', '2606:4700:0:0:0:0:0', '2606:4700:0:0:0:0:0:0:1',
    '[2606:4700:4700::1111]', '2606:4700:4700::1111%en0', 'fe80::1%en0', '::ffff:8.8.8.256'
  ]) assert.equal(addressApi.isPublicNetworkAddress(address), false, address);
});

test('public reader rejects unsafe DNS answers before creating an HTTPS request', async t => {
  let answers = [];
  let requests = 0;
  t.mock.method(dns, 'lookup', async () => answers);
  t.mock.method(https, 'request', () => {requests++; assert.fail('unsafe DNS must prevent all HTTP requests');});
  syncBuiltinESMExports();
  t.after(() => {t.mock.restoreAll(); syncBuiltinESMExports();});
  for (const address of ['192.88.99.1', '192.0.0.1', '192.0.2.1', '::ffff:8.8.8.8',
    '2001:01ff:0000:0000:0000:0000:0000:0001', '3fff:fff::1']) {
    answers = [{address: '93.184.216.34', family: 4}, {address, family: address.includes(':') ? 6 : 4}];
    await assert.rejects(reader.fetchPublicBytes('https://public.example/page'), error => {
      assert.equal(error.code, 'unsafe_address');
      assert.equal(error.terminal, true);
      return true;
    }, address);
  }
  assert.equal(requests, 0);
  answers = [{address: '2606:4700:4700:0000:0000:0000:0000:1111', family: 6}];
  assert.equal((await reader.validatePublicTarget('https://public.example/page')).href, 'https://public.example/page');
});
