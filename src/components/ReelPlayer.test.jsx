import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

// WebGL, the logo's own animation and the loader's.
vi.mock('./HeroBackground', () => ({ default: ({ paused }) => <div data-testid="hero-background" data-paused={String(paused)} /> }));
vi.mock('./Logo', () => ({ default: () => <div /> }));
vi.mock('./HexagonLoader', () => ({ default: () => <div /> }));

import Hero from './Hero';
import profile from '../data/profile.json';
import { readDuration } from './reelStream';

beforeEach(() => {
  // jsdom has no media loading of its own.
  window.HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  window.HTMLMediaElement.prototype.pause = vi.fn();
  window.HTMLMediaElement.prototype.load = vi.fn();
});

const openReel = () => {
  render(<Hero />);
  fireEvent.click(screen.getByRole('button', { name: profile.reel.text }));
  return screen.getByRole('dialog', { name: profile.reel.title });
};

test('the hero button opens the reel over the page, playing, with the scene parked', () => {
  const dialog = openReel();
  const video = dialog.querySelector('video');
  expect(video.getAttribute('src')).toBe(profile.reel.video);
  expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled();
  expect(screen.getByTestId('hero-background').dataset.paused).toBe('true');
});

test('Escape and the close button both leave, and the scene runs again', async () => {
  for (const leave of [
    () => fireEvent.keyDown(document, { key: 'Escape' }),
    () => fireEvent.click(screen.getByRole('button', { name: 'Close reel' })),
  ]) {


    openReel();
    leave();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getAllByTestId('hero-background').at(-1).dataset.paused).toBe('false');
    document.body.innerHTML = '';
  }
});

test('a #reel link opens on the reel, and closing it takes #reel off the address', async () => {
  history.replaceState(null, '', '/#reel');
  render(<Hero />);
  const dialog = screen.getByRole('dialog', { name: profile.reel.title });
  expect(dialog.querySelector('video').getAttribute('src')).toBe(profile.reel.video);
  expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Close reel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(window.location.hash).toBe('');
  document.body.innerHTML = '';
});

test('#reel put on the address of the open page opens the reel', () => {
  history.replaceState(null, '', '/');
  const { unmount } = render(<Hero />);
  expect(screen.queryByRole('dialog')).toBeNull();
  act(() => {
    history.replaceState(null, '', '/#reel');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  expect(screen.getByRole('dialog', { name: profile.reel.title })).toBeTruthy();
  unmount();
  history.replaceState(null, '', '/');
});

test('Space on the page toggles playback, and not on a focused button', () => {
  const dialog = openReel();
  const play = window.HTMLMediaElement.prototype.play;
  play.mockClear();
  const video = dialog.querySelector('video');
  Object.defineProperty(video, 'paused', { configurable: true, value: true });

  fireEvent.keyDown(dialog, { key: ' ' });
  expect(play).toHaveBeenCalledTimes(1);

  fireEvent.keyDown(screen.getByRole('button', { name: 'Mute' }), { key: ' ' });
  expect(play).toHaveBeenCalledTimes(1);
});

test('a drag on the scrubber seeks once at a time, then to where it was let go', () => {
  const dialog = openReel();
  const video = dialog.querySelector('video');
  const scrub = screen.getByRole('slider', { name: 'Seek' });
  let seeking = false;
  const seeks = [];
  Object.defineProperty(video, 'seeking', { configurable: true, get: () => seeking });
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => seeks.at(-1) ?? 0,
    set: (t) => { seeks.push(t); seeking = true; },
  });
  Object.defineProperty(video, 'duration', { configurable: true, value: 90 });
  fireEvent.loadedMetadata(video);

  for (const t of [10, 20, 30, 40]) fireEvent.input(scrub, { target: { value: String(t) } });
  expect(seeks).toEqual([10]);

  seeking = false;
  fireEvent.seeked(video);
  expect(seeks).toEqual([10, 40]);

  seeking = false;
  fireEvent.seeked(video);
  expect(seeks).toEqual([10, 40]);
});

test("a stream's length comes from the segment index at its head", () => {
  const box = (type, body) => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length);
    out.set([...type].map((c) => c.charCodeAt(0)), 4);
    out.set(body, 8);
    return out;
  };
  // A version 0 sidx: timescale, then each reference's subsegment duration.
  const sidx = (timescale, durations) => {
    const body = new Uint8Array(24 + 12 * durations.length);
    const view = new DataView(body.buffer);
    view.setUint32(8, timescale);
    view.setUint16(22, durations.length);
    durations.forEach((d, i) => view.setUint32(24 + 12 * i + 4, d));
    return box('sidx', body);
  };
  const parts = [box('ftyp', new Uint8Array(8)), sidx(1000, [2000, 1500]), sidx(48000, [180000]), box('moof', new Uint8Array(4))];
  const head = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (head.set(p, at), at + p.length), 0);

  expect(readDuration(head)).toBe(3.75);
  expect(readDuration(head.subarray(0, 40))).toBeNull();
});

test('streamed, a seek stops at the edge of what has loaded', () => {
  window.MediaSource = class {
    static isTypeSupported = () => true;
    addEventListener() {}
  };
  URL.createObjectURL = vi.fn(() => 'blob:reel');
  URL.revokeObjectURL = vi.fn();
  globalThis.fetch = vi.fn(() => new Promise(() => {}));
  try {
    const dialog = openReel();
    const video = dialog.querySelector('video');
    expect(fetch).toHaveBeenCalledWith(profile.reel.stream);
    const seeks = [];
    Object.defineProperty(video, 'seeking', { configurable: true, value: false });
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => seeks.at(-1) ?? 0, set: (t) => seeks.push(t) });
    Object.defineProperty(video, 'duration', { configurable: true, value: 90 });
    Object.defineProperty(video, 'buffered', { configurable: true, value: { length: 1, end: () => 30 } });
    fireEvent.loadedMetadata(video);

    fireEvent.input(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '60' } });
    expect(seeks).toEqual([29.4]);
  } finally {
    delete window.MediaSource;
  }
});
