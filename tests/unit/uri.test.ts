import { encodeSegment, isAddressableKey, serializeParams, serializeQuery, toPositional, UriBuilder } from '@miyako/four-d';
import { describe, expect, it } from 'vitest';

const uri = new UriBuilder('https://server.example.com/');
const R = 'https://server.example.com/rest';

describe('UriBuilder golden cases', () => {
  it.each([
    [uri.catalog(), `${R}/$catalog`],
    [uri.catalog('$all'), `${R}/$catalog/$all`],
    [uri.catalog('authentify'), `${R}/$catalog/authentify`],
    [uri.dataClass('Employees'), `${R}/Employees`],
    [uri.dataClass('employees'), `${R}/employees`],
    [uri.dataClass('Employees', { key: 22 }), `${R}/Employees(22)`],
    [uri.dataClass('Employees', { key: 22, attributes: ['firstName', 'lastName'] }), `${R}/Employees(22)/firstName,lastName`],
    [uri.dataClass('Employees', { key: 22, call: 'greet' }), `${R}/Employees(22)/greet`],
    [uri.dataClass('Employees', { entitySet: 'ABC' }), `${R}/Employees/$entityset/ABC`],
    [uri.dataClass('Employees', { call: 'total', entitySet: 'ABC' }), `${R}/Employees/total/$entityset/ABC`],
    [uri.dataClass('商品', { key: 'B 2/3' }), `${R}/%E5%95%86%E5%93%81(B%202%2F3)`],
    [uri.dataClass('Products', { key: "a'b(c&d=e?f#g%20+" }), `${R}/Products(a%27b%28c%26d%3De%3Ff%23g%2520%2B)`],
    [uri.singleton('Billing', 'issueInvoice'), `${R}/$singleton/Billing/issueInvoice`],
    [uri.upload({ $rawPict: true }), `${R}/$upload?$rawPict=true`],
    [uri.directoryLogin(), `${R}/$directory/login`],
    // The 4D documentation puts a dataclass in this path; a real server answers that with 404.
    [uri.releaseEntitySets(), `${R}/$entityset/$release`],
  ])('%s', (actual, expected) => { expect(actual).toBe(expected); });

  it('normalizes base URL and REST prefix once', () => {
    expect(new UriBuilder('https://h:8443/app/', 'rest/').root).toBe('https://h:8443/app/rest');
    expect(new UriBuilder('https://H.example/', '/api/rest').root).toBe('https://h.example/api/rest');
  });
  it('refuses keys that 4D cannot parse in a path', () => {
    expect(isAddressableKey('a)b')).toBe(false);
    expect(isAddressableKey('a,b')).toBe(false);
    expect(isAddressableKey('a(b')).toBe(true);
    expect(() => uri.dataClass('P', { key: 'a,b' })).toThrow(/cannot be expressed/);
  });
  it('keeps existing query parameters and does not encode twice', () => {
    expect(uri.resolve('/rest/Employees[1]/photo?$imageformat=best&$version=1', { $expand: 'photo' })).toBe(`${R}/Employees[1]/photo?$imageformat=best&$version=1&$expand=photo`);
    expect(uri.resolve('/rest/A?$expand=x', { $expand: 'y' })).toBe(`${R}/A?$expand=x`);
    expect(() => uri.resolve('https://evil.example/rest/A')).toThrow(/another origin/);
  });
  it('escapes path syntax', () => { expect(encodeSegment("()!*',")).toBe('%28%29%21%2A%27%2C'); });
});

describe('query serialization', () => {
  it('serializes $params as a single-quoted JSON array', () => {
    expect(serializeParams(["O'Neil", 'a"b\\c', null, [1, 2], { a: ["'"] }, true])).toBe(`'["O\\u0027Neil","a\\"b\\\\c",null,[1,2],{"a":["\\u0027"]},true]'`);
  });
  it('emits only the options that are set', () => {
    expect(Object.fromEntries(Object.entries(serializeQuery({ filter: 'ID > :1', params: [3], top: 0, attributes: ['a', 'b.c'] })).filter(([, v]) => v !== undefined)))
      .toEqual({ $filter: '"ID > :1"', $params: "'[3]'", $top: 0, $attributes: 'a,b.c' });
  });
  it('converts named parameters deterministically and leaves quoted text alone', () => {
    expect(toPositional('a = :x and b = :y and c = :x and d = ":x"', { y: 2, x: 1 })).toEqual({ filter: 'a = :1 and b = :2 and c = :1 and d = ":x"', params: [1, 2] });
    expect(() => toPositional('a = :x', {})).toThrow(/Missing/);
    expect(() => toPositional('a = :toString', {})).toThrow(/Missing/);
  });
  it('rejects impossible paging', () => { expect(() => serializeQuery({ skip: -1 })).toThrow(RangeError); expect(() => serializeQuery({ top: 1.5 })).toThrow(RangeError); });
});
