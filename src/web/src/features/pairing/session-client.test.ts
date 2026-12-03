import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionClient } from './session-client';
const actor = { actorId: 'actor-id', expiresAt: '2026-11-18T00:00:00Z', csrfToken: 'initial-csrf' };
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());
describe('session API authorization boundary', () => {
  it('bootstraps with same-origin cookies and a custom header', async () => {
    const fetch = vi.fn().mockResolvedValue(json(actor));
    vi.stubGlobal('fetch', fetch);
    expect(await new SessionClient().bootstrap()).toEqual(actor);
    expect(fetch).toHaveBeenCalledWith(
      '/api/actor',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        headers: expect.objectContaining({ 'X-PeerDrop-Bootstrap': '1' })
      })
    );
  });
  it('uses the renewed CSRF token for later mutations', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(actor))
      .mockResolvedValueOnce(json({ ...actor, csrfToken: 'renewed-csrf' }))
      .mockResolvedValueOnce(json({ session: {}, invitation: {} }));
    vi.stubGlobal('fetch', fetch);
    const client = new SessionClient();
    await client.bootstrap();
    await client.renew();
    await client.create();
    const headers1 = fetch.mock.calls[1]?.[1]?.headers as Record<string, string> | undefined;
    const init2 = fetch.mock.calls[2]?.[1] as
      { headers?: Record<string, string>; credentials?: string } | undefined;
    expect(headers1?.['X-CSRF-TOKEN']).toBe('initial-csrf');
    expect(init2?.headers?.['X-CSRF-TOKEN']).toBe('renewed-csrf');
    expect(init2?.credentials).toBe('same-origin');
  });
  it('rejects mutations before bootstrap without sending a request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(new SessionClient().create()).rejects.toMatchObject({ code: 'AUTH_NOT_READY' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('preserves the API error code without exposing arbitrary response text', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(actor))
      .mockResolvedValueOnce(
        json({ code: 'INVITATION_INVALID', message: 'private response text' }, 400)
      );
    vi.stubGlobal('fetch', fetch);
    const client = new SessionClient();
    await client.bootstrap();
    await expect(client.join('AAAAA')).rejects.toMatchObject({
      code: 'INVITATION_INVALID',
      status: 400,
      message: 'INVITATION_INVALID'
    });
  });
  it('retrieves the active current session on 200 or returns null on 404', async () => {
    const mockSession = {
      sessionId: 'session-1',
      ownerId: 'actor-id',
      guestId: 'guest-id',
      state: 'paired'
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(actor))
      .mockResolvedValueOnce(json({ session: mockSession }))
      .mockResolvedValueOnce(json({ error: 'NO_ACTIVE_SESSION' }, 404));
    vi.stubGlobal('fetch', fetch);
    const client = new SessionClient();
    await client.bootstrap();
    expect(await client.getCurrentSession()).toEqual(mockSession);
    expect(await client.getCurrentSession()).toBeNull();
  });
  it('exposes isRenewing during renew and notifies onRenewalFailed on rejection', async () => {
    let resolveRenew!: (res: Response) => void;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(actor))
      .mockImplementationOnce(
        () =>
          new Promise<Response>(resolve => {
            resolveRenew = resolve;
          })
      )
      .mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    const client = new SessionClient();
    const onFailed = vi.fn();
    client.onRenewalFailed(onFailed);
    await client.bootstrap();

    const p = client.renew();
    expect(client.isRenewing).toBe(true);
    resolveRenew(json({ ...actor, csrfToken: 'c2' }));
    await p;
    expect(client.isRenewing).toBe(false);
    expect(onFailed).not.toHaveBeenCalled();

    await expect(client.renew()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(client.isRenewing).toBe(false);
    expect(onFailed).toHaveBeenCalledOnce();
  });
  it('caches turn credentials and proactively refreshes when remaining ttl is below 20 percent', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));
      const turn1 = {
        username: 'u1',
        credential: 'c1',
        ttlSeconds: 1000,
        urls: ['turn:relay.invalid:3478']
      };
      const turn2 = {
        username: 'u2',
        credential: 'c2',
        ttlSeconds: 1000,
        urls: ['turn:relay.invalid:3478']
      };
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(json(actor))
        .mockResolvedValueOnce(json(turn1))
        .mockResolvedValueOnce(json(turn2));
      vi.stubGlobal('fetch', fetchMock);

      const client = new SessionClient();
      await client.bootstrap();

      expect(await client.getTurnCredentials()).toEqual(turn1);
      await vi.advanceTimersByTimeAsync(799_000);
      expect(await client.getTurnCredentials()).toEqual(turn1);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(await client.getTurnCredentials()).toEqual(turn2);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
