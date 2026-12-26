// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PinohubServer, PinohubWatch, watchPinohubServer } from '@3pino/app-kit-web/pinohub';
import { applyServerUrl, getServerUrl } from '../config';
import { disnansAddress, FIRST_ANSWER_MS, PinohubConnection, previousServer } from './pinohubServer.svelte';

const ADDRESS = 'http://100.64.0.1:8100';
const API = 'http://100.64.0.1:8100/disnans';

const answer = (phase: PinohubServer['phase'], url = ADDRESS, more: Partial<PinohubServer> = {}): PinohubServer => ({
  phase,
  installed: phase !== 'missing',
  denied: phase === 'denied',
  v: 1,
  url,
  login: '',
  state: '',
  error: '',
  version: '',
  tailnet: '',
  serverPeer: 'unknown',
  problem: '',
  overridden: false,
  ...more,
});

function start() {
  const connection = new PinohubConnection();
  const moved = vi.fn();
  const reached = vi.fn();
  const refresh = vi.fn(async () => {});
  const stop = vi.fn();
  let tell!: (server: PinohubServer) => void;
  const watch = ((onChange: (server: PinohubServer) => void): PinohubWatch => {
    tell = onChange;
    return { refresh, stop };
  }) as typeof watchPinohubServer;
  const end = connection.start({ moved, reached }, watch);
  return { connection, moved, reached, refresh, stop, end, tell: (server: PinohubServer) => tell(server) };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  applyServerUrl(null);
});

afterEach(() => vi.useRealTimers());

describe('the server address from pinohub', () => {
  it('is pinohub’s address with /disnans, kept for the next start', () => {
    const t = start();
    expect(t.connection.url).toBe('');
    t.tell(answer('connecting'));
    expect(t.connection.url).toBe(API);
    expect(getServerUrl()).toBe(API);
    expect(localStorage.getItem('disnans.pinohubServer')).toBe(API);
    expect(t.connection.blocked).toBeNull();
    expect(disnansAddress('HTTP://Host:80/')).toBe('http://host/disnans');
  });

  it('does not use the address an earlier version saved in the app', () => {
    localStorage.setItem('disnans.server', 'http://typed.test/disnans');
    const t = start();
    vi.advanceTimersByTime(FIRST_ANSWER_MS * 2);
    expect(t.connection.url).toBe('');
  });

  it.each(['missing', 'old', 'stopped'] as const)('uses the address of the last run while pinohub is %s', (phase) => {
    localStorage.setItem('disnans.pinohubServer', API);
    const t = start();
    t.tell(answer(phase, ''));
    expect(t.connection.url).toBe(API);
    expect(t.connection.blocked).not.toBeNull();
  });

  it('uses the address of the last run when pinohub does not answer', () => {
    localStorage.setItem('disnans.pinohubServer', API);
    const t = start();
    vi.advanceTimersByTime(FIRST_ANSWER_MS - 1);
    expect(t.connection.url).toBe('');
    vi.advanceTimersByTime(1);
    expect(t.connection.url).toBe(API);
  });

  it('does not use the address of the last run once the server was removed in pinohub', () => {
    localStorage.setItem('disnans.pinohubServer', API);
    const t = start();
    t.tell(answer('unset', ''));
    vi.advanceTimersByTime(FIRST_ANSWER_MS);
    expect(t.connection.url).toBe('');
    expect(t.connection.blocked?.title).toBe('サーバーが未設定');
  });

  it('keeps the address when pinohub stops, is updated or restarts, and comes back with the same one', () => {
    const t = start();
    t.tell(answer('connected'));
    for (const phase of ['stopped', 'old', 'missing', 'denied', 'unset', 'connecting'] as const) {
      t.tell(answer(phase, phase === 'connecting' ? ADDRESS : ''));
      expect(getServerUrl()).toBe(API);
    }
    expect(t.moved).not.toHaveBeenCalled();
  });

  it('asks to start over for another address, remembering the one before', () => {
    const t = start();
    t.tell(answer('connected'));
    t.tell(answer('connected', 'http://other.test:8100'));
    expect(t.moved).toHaveBeenCalledExactlyOnceWith('http://other.test:8100/disnans');
    // What was started with is kept until the app is read again
    expect(t.connection.url).toBe(API);
    expect(localStorage.getItem('disnans.pinohubServer')).toBe('http://other.test:8100/disnans');
    expect(previousServer.address()).toBe(API);
    previousServer.taken();
    expect(previousServer.address()).toBeNull();
  });

  it('carries nothing over from another address it never started with', () => {
    const t = start();
    t.tell(answer('connected'));
    t.tell(answer('connected', 'http://100.64.0.2:8100'));
    t.tell(answer('connected'));
    expect(previousServer.address()).toBeNull();
    expect(t.connection.latest).toBe(API);
  });

  it('remembers the address before when the server was removed and another one is set', () => {
    const t = start();
    t.tell(answer('connected'));
    t.tell(answer('unset', ''));
    expect(t.connection.latest).toBeNull();
    t.tell(answer('connected', 'http://other.test:8100'));
    expect(t.connection.latest).toBe('http://other.test:8100/disnans');
    expect(previousServer.address()).toBe(API);
  });

  it('starts over when the first answer is another address than the one it started with', () => {
    localStorage.setItem('disnans.pinohubServer', API);
    const t = start();
    vi.advanceTimersByTime(FIRST_ANSWER_MS);
    t.tell(answer('connected', 'http://other.test:8100'));
    expect(t.moved).toHaveBeenCalledTimes(1);
  });

  it('says once each time pinohub reaches the server', () => {
    const t = start();
    t.tell(answer('connecting'));
    t.tell(answer('connected'));
    t.tell(answer('connected', ADDRESS, { login: 'alice' }));
    expect(t.reached).toHaveBeenCalledTimes(1);
    t.tell(answer('connecting'));
    t.tell(answer('connected'));
    expect(t.reached).toHaveBeenCalledTimes(2);
  });

  it('reads again when asked, and stops', () => {
    const t = start();
    t.connection.refresh();
    expect(t.refresh).toHaveBeenCalledTimes(1);
    t.end();
    expect(t.stop).toHaveBeenCalledTimes(1);
  });
});
