import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { offsetPrice, planSliceSizes } from '../src/twap.js';

describe('planSliceSizes', () => {
  it('splits evenly when the size divides cleanly', () => {
    const plan = planSliceSizes('0.2', 2, 4);
    assert.deepEqual(plan.sizes, ['0.1', '0.1']);
    assert.equal(plan.totalSize, '0.2');
  });

  it('gives remainder lots to the earliest slices', () => {
    const plan = planSliceSizes('1', 3, 2);
    assert.deepEqual(plan.sizes, ['0.34', '0.33', '0.33']);
  });

  it('respects integer sizes (szDecimals 0)', () => {
    const plan = planSliceSizes('10', 4, 0);
    assert.deepEqual(plan.sizes, ['3', '3', '2', '2']);
  });

  it('rejects invalid slice counts and sizes', () => {
    assert.throws(() => planSliceSizes('1', 0, 2), /--slices/);
    assert.throws(() => planSliceSizes('1', 1.5, 2), /--slices/);
    assert.throws(() => planSliceSizes('0', 2, 2), /greater than zero/);
    assert.throws(() => planSliceSizes('0.001', 2, 2), /decimal places/);
    assert.throws(() => planSliceSizes('0.02', 3, 2), /too small/);
  });
});

describe('offsetPrice', () => {
  it('moves buys above mid and sells below mid for positive offsets', () => {
    // 10 bps above 50000 is 50050.
    assert.equal(offsetPrice('50000', 'buy', 10, 5), '50050');
    assert.equal(offsetPrice('50000', 'sell', 10, 5), '49950');
  });

  it('moves passively for negative offsets', () => {
    assert.equal(offsetPrice('2000', 'buy', -25, 4), '1995');
    assert.equal(offsetPrice('2000', 'sell', -25, 4), '2005');
  });

  it('returns the canonical mid when the offset is zero', () => {
    assert.equal(offsetPrice('1543.35', 'buy', 0, 4), '1543.4');
  });

  it('applies Hyperliquid price rules', () => {
    const price = offsetPrice('46443.5', 'buy', 5, 5);
    assert.equal(price, '46467');
  });
});
