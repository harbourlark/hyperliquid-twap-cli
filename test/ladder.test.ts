import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildLadder } from '../src/ladder.js';

describe('buildLadder', () => {
  it('spaces prices evenly from --from to --to inclusive', () => {
    const plan = buildLadder({
      coin: 'BTC',
      side: 'buy',
      totalSize: '0.1',
      from: '44000',
      to: '43000',
      levels: 5,
      szDecimals: 5,
      midPrice: '46443.5',
    });
    assert.deepEqual(plan.levels.map((level) => level.price), ['44000', '43750', '43500', '43250', '43000']);
    assert.deepEqual(plan.levels.map((level) => level.size), ['0.02', '0.02', '0.02', '0.02', '0.02']);
    assert.equal(plan.totalSize, '0.1');
    assert.equal(plan.weightedAveragePrice, '43500');
  });

  it('distributes remainder lots to the earliest levels', () => {
    const plan = buildLadder({
      coin: 'ETH',
      side: 'sell',
      totalSize: '1',
      from: '1500',
      to: '1600',
      levels: 3,
      szDecimals: 4,
      midPrice: '1543.35',
    });
    assert.deepEqual(plan.levels.map((level) => level.size), ['0.3334', '0.3333', '0.3333']);
    assert.equal(plan.totalSize, '1');
    const weighted = Number(plan.weightedAveragePrice);
    assert.ok(weighted > 1549 && weighted < 1551, `weighted ${weighted}`);
  });

  it('applies canonical price formatting to interpolated prices', () => {
    const plan = buildLadder({
      coin: 'BTC',
      side: 'buy',
      totalSize: '0.3',
      from: '46443.5',
      to: '46100.5',
      levels: 3,
      szDecimals: 5,
      midPrice: '46443.5',
    });
    // 46443.5 and 46100.5 have 6 significant figures, so they round to integers.
    assert.deepEqual(plan.levels.map((level) => level.price), ['46444', '46272', '46101']);
    for (const level of plan.levels) {
      assert.ok(!/\.\d*0$/.test(level.price), 'no trailing zeros');
    }
  });

  it('computes distance from mid', () => {
    const plan = buildLadder({
      coin: 'BTC',
      side: 'buy',
      totalSize: '0.1',
      from: '45000',
      to: '44000',
      levels: 2,
      szDecimals: 5,
      midPrice: '50000',
    });
    assert.equal(plan.levels[0]?.distanceFromMidPct, -10);
    assert.equal(plan.levels[1]?.distanceFromMidPct, -12);
  });

  it('supports ascending sell ladders and a single level', () => {
    const single = buildLadder({
      coin: 'ETH',
      side: 'buy',
      totalSize: '0.5',
      from: '1500',
      to: '1500',
      levels: 1,
      szDecimals: 4,
      midPrice: '1543.35',
    });
    assert.equal(single.levels.length, 1);
    assert.equal(single.levels[0]?.price, '1500');
    assert.equal(single.levels[0]?.size, '0.5');
  });

  it('rejects invalid input', () => {
    const base = {
      coin: 'BTC',
      side: 'buy' as const,
      totalSize: '0.1',
      from: '44000',
      to: '43000',
      levels: 4,
      szDecimals: 5,
      midPrice: '46443.5',
    };
    assert.throws(() => buildLadder({ ...base, levels: 0 }), /--levels/);
    assert.throws(() => buildLadder({ ...base, levels: 2.5 }), /--levels/);
    assert.throws(() => buildLadder({ ...base, from: '-1' }), /--from/);
    assert.throws(() => buildLadder({ ...base, to: 'abc' }), /--to/);
    assert.throws(() => buildLadder({ ...base, totalSize: '0' }), /TOTAL_SIZE/);
    assert.throws(() => buildLadder({ ...base, from: '44000', to: '44000' }), /must differ/);
    assert.throws(() => buildLadder({ ...base, totalSize: '0.000001' }), /decimal places/);
    assert.throws(() => buildLadder({ ...base, totalSize: '0.00002', levels: 4 }), /too small/);
    assert.throws(() => buildLadder({ ...base, from: '44000', to: '44001', levels: 4 }), /same price/);
  });
});
