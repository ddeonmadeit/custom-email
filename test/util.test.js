// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLocalPart,
  isEmail,
  formatAddress,
  parseAddress,
  cleanDisplayName,
  textToHtml,
  snippetFrom,
  base64Size,
  safeEqual,
} from '../src/util.js';

test('from address: anything before @ works, junk does not', () => {
  assert.equal(normalizeLocalPart('Sales.Team'), 'sales.team');
  assert.equal(normalizeLocalPart(' hello '), 'hello');
  assert.equal(normalizeLocalPart('a'), 'a');
  assert.equal(normalizeLocalPart('first+tag'), 'first+tag');
  for (const bad of ['', '.hello', 'hello.', 'a..b', 'has space', 'x@y', 'a'.repeat(65), 'émoji']) {
    assert.equal(normalizeLocalPart(bad), null, bad);
  }
});

test('recipient validation', () => {
  assert.ok(isEmail('jane@example.com'));
  assert.ok(isEmail('j.doe+x@sub.example.co.uk'));
  for (const bad of ['jane', 'jane@', '@x.com', 'jane@x', 'a b@x.com', 'jane@x..com', '<jane@x.com>']) {
    assert.ok(!isEmail(bad), bad);
  }
});

test('display names cannot break headers', () => {
  assert.equal(cleanDisplayName('Deon\r\nBcc: evil@x.com'), 'Deon Bcc: evil@x.com');
  assert.equal(cleanDisplayName('"Deon" <x>'), 'Deon x');
  assert.equal(formatAddress('Deon', 'hi@deonmade.com'), 'Deon <hi@deonmade.com>');
  assert.equal(formatAddress('Made, Deon', 'hi@deonmade.com'), '"Made, Deon" <hi@deonmade.com>');
  assert.equal(formatAddress('', 'hi@deonmade.com'), 'hi@deonmade.com');
});

test('parse "Name <address>"', () => {
  assert.deepEqual(parseAddress('Jane Cooper <Jane@Example.com>'), { name: 'Jane Cooper', address: 'jane@example.com' });
  assert.deepEqual(parseAddress('"Cooper, Jane" <jane@example.com>'), { name: 'Cooper, Jane', address: 'jane@example.com' });
  assert.deepEqual(parseAddress('jane@example.com'), { name: null, address: 'jane@example.com' });
});

test('plain text becomes safe HTML', () => {
  const out = textToHtml('Hi <b>there</b>\nhttps://deonmade.com/a?b=1\n> quoted');
  assert.ok(out.includes('Hi &lt;b&gt;there&lt;/b&gt;<br>'));
  assert.ok(out.includes('<a href="https://deonmade.com/a?b=1"'));
  assert.ok(out.includes('<blockquote'));
  assert.ok(!out.includes('<b>there'));
});

test('snippet skips quoted lines', () => {
  assert.equal(snippetFrom('Thanks!\n\n> old message\n> more'), 'Thanks!');
});

test('base64 size', () => {
  assert.equal(base64Size(Buffer.from('hello world').toString('base64')), 11);
  assert.equal(base64Size(Buffer.alloc(1000).toString('base64')), 1000);
});

test('access code comparison', async () => {
  assert.equal(await safeEqual('abc', 'abc'), true);
  assert.equal(await safeEqual('abc', 'abd'), false);
  assert.equal(await safeEqual('abc', 'abcd'), false);
});
