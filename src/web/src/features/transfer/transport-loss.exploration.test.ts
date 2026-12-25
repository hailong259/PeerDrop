/**
 * Bug condition exploration test (bugfix spec `android-wifi-transfer-reliability`, task 2.3).
 *
 * Defect 1.4 / Requirement 2.4: a DataChannel enters `closing` (before its `close` event) while a
 * control message is being sent. `Controller.control()` throws `CHANNEL_CLOSED` for any
 * `readyState !== 'open'`. The receiver's commit chain and the sender's send loop catch that error
 * while their abort signals are still live, so they call `ctx.fail('CHANNEL_CLOSED')` and the
 * transfer ends `failed`. The fixed engine classifies this as a transport loss and records `paused`.
 *
 * - Receiver: the commit of block 0 is held, the receiver channel goes `closing`, and the commit is
 *   released, so the receiver sends `CHECKPOINT_ACK` on a closing channel.
 * - Sender: receiver commits are held until the sender has used its full 8 MiB credit, the sender
 *   channel goes `closing`, and the commits are released. The first `CHECKPOINT_ACK` refills credit
 *   and the sender sends its next `BLOCK_BEGIN` on a closing channel.
 *
 * In both cases the close event is then delivered. This test encodes the expected behavior, so it
 * FAILS on the unfixed code.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTerminalStage } from './transfer-types';
import { Channel, cleanupTransfers, file, fixture } from '../../../tests/unit/transfer-fixture';
import type { TransferController } from './transfer-controller';

const BLOCK = 1048576;

afterEach(() => cleanupTransfers());

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Diagnostic only: record every code passed to the controller's internal `fail`. */
function recordFailCodes(controller: TransferController) {
  const codes: string[] = [];
  const original = Reflect.get(controller, 'fail') as (code: string, notify?: boolean) => void;
  Reflect.set(controller, 'fail', (code: string, notify?: boolean) => {
    codes.push(code);
    original.call(controller, code, notify);
  });
  return codes;
}

function errorCodes(channel: Channel) {
  return channel.controls
    .map(raw => JSON.parse(raw) as { type: string; code?: string })
    .filter(message => message.type === 'ERROR')
    .map(message => message.code);
}

/** Wait until the controller stops (paused or terminal), then deliver the close event if needed. */
async function settleAndClose(controller: TransferController, channel: Channel) {
  await vi
    .waitFor(
      () => {
        const stage = controller.progress?.stage;
        expect(stage === 'paused' || (stage !== undefined && isTerminalStage(stage))).toBe(true);
      },
      { timeout: 3000, interval: 10 }
    )
    .catch(() => {});
  if (channel.readyState !== 'closed') channel.close();
  await new Promise(resolve => setTimeout(resolve, 50));
}

describe('transport-loss exploration: send while the channel is closing (1.4 / 2.4)', () => {
  it('receiver ends paused when CHECKPOINT_ACK is sent on a closing channel', async () => {
    const f = fixture();
    const receiverFails = recordFailCodes(f.receiver);
    const gate = deferred();
    f.target.hold(gate.promise);

    void f.sender.offer(file(2 * BLOCK)).catch(() => {});
    // All bytes reach the receiver; block 0's commit is still held, so no ACK has been sent yet.
    await vi.waitFor(
      () => {
        expect(f.receiver.progress?.bytesReceived).toBe(2 * BLOCK);
        expect(f.target.record?.checkpoint.durableOffset).toBe(0);
      },
      { timeout: 5000 }
    );

    f.b.readyState = 'closing';
    gate.resolve();
    await settleAndClose(f.receiver, f.b);

    const stage = f.receiver.progress?.stage;
    const storedStage = f.target.record?.stage;
    const detail =
      `receiver stage=${stage}, stored stage=${storedStage}, ` +
      `receiver fail codes=[${receiverFails.join(', ')}], ` +
      `receiver ERROR sent=[${errorCodes(f.b).join(', ')}]`;
    expect(stage, detail).toBe('paused');
    expect(storedStage, detail).not.toBe('failed');
  });

  it('sender ends paused when the next BLOCK_BEGIN is sent on a closing channel', async () => {
    const f = fixture();
    const senderFails = recordFailCodes(f.sender);
    const gate = deferred();
    f.target.hold(gate.promise);

    void f.sender.offer(file(10 * BLOCK)).catch(() => {});
    // The sender has used its whole 8 MiB credit and is waiting for a CHECKPOINT_ACK.
    await vi.waitFor(
      () => {
        expect(f.sender.progress?.bytesQueued).toBe(8 * BLOCK);
        expect(f.sender.progress?.stage).toBe('transferring');
      },
      { timeout: 10000 }
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.sender.progress?.bytesQueued).toBe(8 * BLOCK);

    f.a.readyState = 'closing';
    gate.resolve();
    await settleAndClose(f.sender, f.a);

    const stage = f.sender.progress?.stage;
    const detail =
      `sender stage=${stage}, bytesQueued=${f.sender.progress?.bytesQueued}, ` +
      `durableOffset=${f.sender.progress?.durableOffset}, ` +
      `sender fail codes=[${senderFails.join(', ')}], ` +
      `sender ERROR sent=[${errorCodes(f.a).join(', ')}], ` +
      `receiver stage=${f.receiver.progress?.stage}`;
    expect(stage, detail).toBe('paused');
  }, 15000);
});
