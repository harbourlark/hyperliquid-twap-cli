import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCliArgs, UsageError } from '../src/args.js';

describe('parseCliArgs', () => {
  it('parses markets defaults and options', () => {
    assert.deepEqual(parseCliArgs(['markets']), { command: 'markets', top: 20, sort: 'volume', json: false, testnet: false });
    assert.deepEqual(parseCliArgs(['markets', '--top', '5', '--sort', 'oi', '--json', '--testnet']), {
      command: 'markets',
      top: 5,
      sort: 'oi',
      json: true,
      testnet: true,
    });
    assert.throws(() => parseCliArgs(['markets', '--sort', 'price']), UsageError);
    assert.throws(() => parseCliArgs(['markets', '--top', '0']), UsageError);
  });

  it('parses book options', () => {
    assert.deepEqual(parseCliArgs(['book', 'BTC', '--once', '--levels', '5']), {
      command: 'book',
      coin: 'BTC',
      levels: 5,
      once: true,
      testnet: false,
    });
    assert.deepEqual(parseCliArgs(['book', 'eth', '--duration', '4']), {
      command: 'book',
      coin: 'eth',
      levels: 10,
      once: false,
      duration: 4,
      testnet: false,
    });
    assert.throws(() => parseCliArgs(['book']), /COIN is required/);
    assert.throws(() => parseCliArgs(['book', 'BTC', '--levels', '50']), /--levels/);
  });

  it('parses ladder options', () => {
    assert.deepEqual(
      parseCliArgs(['ladder', 'BTC', 'buy', '0.1', '--from', '40000', '--to', '42000', '--levels', '4', '--post-only']),
      {
        command: 'ladder',
        coin: 'BTC',
        side: 'buy',
        totalSize: '0.1',
        from: '40000',
        to: '42000',
        levels: 4,
        postOnly: true,
        reduceOnly: false,
        live: false,
        testnet: false,
      },
    );
    assert.throws(() => parseCliArgs(['ladder', 'BTC', 'hold', '0.1', '--from', '1', '--to', '2', '--levels', '2']), /buy.*sell/);
    assert.throws(() => parseCliArgs(['ladder', 'BTC', 'buy', '0.1', '--to', '2', '--levels', '2']), /--from is required/);
    assert.throws(() => parseCliArgs(['ladder', 'BTC', 'buy', '0.1', '--from', '1', '--to', '2']), /--levels is required/);
  });

  it('parses twap options', () => {
    assert.deepEqual(parseCliArgs(['twap', 'ETH', 'SELL', '0.2', '--slices', '2', '--interval', '1', '--tif', 'gtc']), {
      command: 'twap',
      coin: 'ETH',
      side: 'sell',
      totalSize: '0.2',
      slices: 2,
      interval: 1,
      offsetBps: 5,
      tif: 'Gtc',
      reduceOnly: false,
      live: false,
      testnet: false,
    });
    assert.throws(() => parseCliArgs(['twap', 'ETH', 'buy', '0.2', '--interval', '1']), /--slices is required/);
    assert.throws(() => parseCliArgs(['twap', 'ETH', 'buy', '0.2', '--slices', '2', '--tif', 'fok']), /--tif/);
  });

  it('parses positions and cancel-all', () => {
    const address = '0x0000000000000000000000000000000000000001';
    assert.deepEqual(parseCliArgs(['positions', '--address', address, '--json']), {
      command: 'positions',
      address,
      json: true,
      testnet: false,
    });
    assert.throws(() => parseCliArgs(['positions', '--address', '0x123']), /Address/);
    assert.deepEqual(parseCliArgs(['cancel-all', '--coin', 'BTC', '--live']), {
      command: 'cancel-all',
      coin: 'BTC',
      live: true,
      testnet: false,
    });
  });

  it('handles help, version and unknown commands', () => {
    assert.deepEqual(parseCliArgs([]), { command: 'help', topic: undefined });
    assert.deepEqual(parseCliArgs(['ladder', '--help']), { command: 'help', topic: 'ladder' });
    assert.deepEqual(parseCliArgs(['--version']), { command: 'version' });
    assert.throws(() => parseCliArgs(['trade']), /Unknown command/);
    assert.throws(() => parseCliArgs(['markets', '--bogus']), UsageError);
  });
});
