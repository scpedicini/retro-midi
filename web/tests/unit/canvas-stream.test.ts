import { expect, test, vi } from 'vitest';
import { PCMStream } from '../../src/audio/pcm-stream';

function channel() {
  const postMessage = vi.fn();
  const port = { onmessage: null, postMessage, close: vi.fn() } as unknown as MessagePort;
  const send = (pcm: number[], ended = false) => {
    const data = { pcm: new Float32Array(pcm), ended };
    port.onmessage?.(new MessageEvent('message', { data }));
  };
  return { port, send, postMessage };
}

test('the worklet waits for a reserve, returns credits and advances only on audio', () => {
  const { port, postMessage, send } = channel();
  const stream = new PCMStream(port, 0, 2, vi.fn());
  expect(postMessage).not.toHaveBeenCalled();
  stream.render(128);
  expect(postMessage.mock.calls).toEqual([[44]]);
  for (let i = 0; i < 4; i++) send([1, 2, 3, 4]);
  stream.render(128);
  expect(stream.position).toBe(0);
  expect(stream.underruns).toBe(0);
  send([1, 2, 3, 4]);
  stream.render(3);
  expect(Array.from(stream.left().slice(0, 3))).toEqual([1, 2, 1]);
  expect(Array.from(stream.right().slice(0, 3))).toEqual([3, 4, 3]);
  expect(postMessage.mock.calls).toEqual([[44], [1]]);
  stream.render(128);
  expect(stream.position).toBeCloseTo(10 / 44100, 9);
  expect(stream.underruns).toBe(1);
  expect(stream.left()[7]).toBe(0);
  expect(postMessage).toHaveBeenCalledTimes(6);
});

test('seeking discards old blocks and plays a short final block without waiting', () => {
  const old = channel(), next = channel();
  const stream = new PCMStream(old.port, 0, 1, vi.fn());
  stream.render(128);
  old.send([1, 1]);
  stream.replace(next.port, 0.5);
  expect(old.port.close).toHaveBeenCalledOnce();
  old.send([2, 2], true);
  stream.render(128);
  expect(stream.position).toBe(0.5);
  next.send([3, 4], true);
  expect(stream.render(128)).toBe(1);
  expect(stream.left()[0]).toBe(3);
  expect(stream.right()[0]).toBe(4);
  expect(stream.render(128)).toBe(0);
  expect(stream.underruns).toBe(0);
});

test('Windows playback absorbs a 200 ms worker stall and recovers from a longer one', () => {
  const { port, postMessage, send } = channel();
  const stream = new PCMStream(port, 0, 30, vi.fn(), true);
  stream.render(128);
  const reserve = postMessage.mock.calls[0][0];
  const block = new Array(4096).fill(0.5);
  for (let i = 0; i < reserve; i++) send(block);

  // No further messages while the synth is blocked. The worklet still has audio.
  for (let i = 0; i < Math.ceil(44100 * 0.2 / 128); i++) {
    expect(stream.render(128)).toBe(128);
    expect(stream.left()[127]).toBe(0.5);
  }
  expect(stream.underruns).toBe(0);
  for (let i = 0; i < reserve * 16; i++) stream.render(128);
  expect(stream.underruns).toBe(1);
  const stoppedAt = stream.position;
  send(block);
  stream.render(128);
  expect(stream.position).toBe(stoppedAt);
  send(block);
  stream.render(128);
  expect(stream.position).toBeGreaterThan(stoppedAt);
  expect(stream.left()[0]).toBe(0.5);
});
