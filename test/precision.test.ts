import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseDecimal, decimalToString } from '../src/decimal.js';
import { formatPrice, formatSize, maxPriceDecimals } from '../src/precision.js';

describe('decimal helpers', () => {
  it('round-trips plain strings without trailing zeros', () => {
    assert.equal(decimalToString(parseDecimal('46443.500')), '46443.5');
    assert.equal(decimalToString(parseDecimal('0.00010')), '0.0001');
    assert.equal(decimalToString(parseDecimal(1e-7)), '0.0000001');
    assert.equal(decimalToString(parseDecimal('12')), '12');
  });
});

describe('formatPrice', () => {
  it('limits perpetual prices to 5 significant figures', () => {
    // BTC has szDecimals 5, so at most 1 decimal place.
    assert.equal(formatPrice('46443.56', 5), '46444');
    assert.equal(formatPrice('1234.56', 2), '1234.6');
    assert.equal(formatPrice('123.456', 1), '123.46');
  });

  it('limits decimal places to 6 - szDecimals', () => {
    assert.equal(maxPriceDecimals(0), 6);
    assert.equal(maxPriceDecimals(5), 1);
    // ETH szDecimals 4: at most 2 decimals, and 5 sig figs allows 2.
    assert.equal(formatPrice('1543.3567', 4), '1543.4');
    // szDecimals 0: at most 6 decimals.
    assert.equal(formatPrice('0.0012345678', 0), '0.001235');
    // szDecimals 1: at most 5 decimals, even though 5 sig figs would allow more.
    assert.equal(formatPrice('0.0123456789', 3), '0.012');
  });

  it('always allows integer prices regardless of significant figures', () => {
    assert.equal(formatPrice('123456', 0), '123456');
    assert.equal(formatPrice('123456.0', 2), '123456');
    assert.equal(formatPrice('123456.7', 0), '123457');
  });

  it('removes trailing zeros', () => {
    assert.equal(formatPrice('2500.10', 3), '2500.1');
    assert.equal(formatPrice('1.2000', 0), '1.2');
    assert.equal(formatPrice('46443.50', 5), '46444');
    assert.equal(formatPrice('1543.50', 4), '1543.5');
  });

  it('supports directional rounding', () => {
    assert.equal(formatPrice('1234.56', 2, 'down'), '1234.5');
    assert.equal(formatPrice('1234.51', 2, 'up'), '1234.6');
    assert.equal(formatPrice('1234.50', 2, 'up'), '1234.5');
  });

  it('handles carries into a new integer digit', () => {
    assert.equal(formatPrice('9.99996', 0), '10');
    assert.equal(formatPrice('99.9996', 1), '100');
  });

  it('rejects non-positive prices', () => {
    assert.throws(() => formatPrice('0', 2), /greater than zero/);
    assert.throws(() => formatPrice('-5', 2), /greater than zero/);
  });
});

describe('formatSize', () => {
  it('rounds down to szDecimals by default', () => {
    assert.equal(formatSize('0.123456789', 5), '0.12345');
    assert.equal(formatSize('1.9999', 2), '1.99');
  });

  it('removes trailing zeros', () => {
    assert.equal(formatSize('1.500', 3), '1.5');
    assert.equal(formatSize('2.000', 3), '2');
  });

  it('rejects sizes that round to zero', () => {
    assert.throws(() => formatSize('0.0001', 2), /rounds to zero/);
  });
});
