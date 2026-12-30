import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TwapHistoryEntry, TwapSliceFill, UserFill } from '@siebly/hyperliquid-api';
import { parseCliArgs } from '../src/args.js';
import { readNativeTwaps } from '../src/commands/native-twap.js';

const user = '0x0000000000000000000000000000000000000001';

test('native TWAP commands default to dry runs and validate actions', () => {
  const submit = parseCliArgs(['native-twap', 'submit', 'ETH', 'buy', '0.1', '--minutes', '15', '--randomise', '--testnet']);
  assert.equal(submit.command, 'native-twap');
  if (submit.command === 'native-twap') {
    assert.equal(submit.live, false);
    assert.equal(submit.minutes, 15);
    assert.equal(submit.randomise, true);
    assert.equal(submit.testnet, true);
  }
  assert.throws(() => parseCliArgs(['native-twap', 'submit', 'ETH', 'buy', '0.1', '--minutes', '2']));
  assert.throws(() => parseCliArgs(['native-twap', 'cancel', '1x']));
  assert.throws(() => parseCliArgs(['native-twap', 'cancel', '1', '--live', '--dry-run']));
  assert.throws(() => parseCliArgs(['native-twap', 'list', '--live']));
});

test('native TWAP progress combines later fills with the activation entry', async () => {
  const state = {
    coin: 'BTC', executedNtl: '0', executedSz: '0', minutes: 30, randomize: false,
    reduceOnly: false, side: 'B' as const, sz: '2', timestamp: 1000000, user,
  };
  const history: TwapHistoryEntry[] = [{ state, status: { status: 'activated' }, time: 1000, twapId: 7 }];
  const fill: UserFill = {
    closedPnl: '0', coin: 'BTC', dir: 'Open Long', crossed: true, fee: '0', feeToken: 'USDC',
    hash: '0x0', oid: 1, px: '100', side: 'B', startPosition: '0', sz: '0.5',
    time: 1001000, tid: 1,
  };
  const fills: TwapSliceFill[] = [{ twapId: 7, fill }];
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected request'); };
  const rows = await readNativeTwaps({
    getTwapHistory: async () => history,
    getUserTwapSliceFillsByTime: async () => fills,
    getPerpAssetContexts: unexpected,
    submitTwapOrder: unexpected,
    cancelTwapOrder: unexpected,
  }, user);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.executed, 0.5);
  assert.equal(rows[0]?.remaining, 1.5);
  assert.equal(rows[0]?.averagePrice, 100);
});
