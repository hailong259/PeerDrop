import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { PairingPanel } from './PairingPanel';
import { ApiError, type SessionClient } from './session-client';
import type { CreateSessionReply, Invitation, JoinRequestView, SessionView } from './session-types';
import type { SignalingClient, SignalingEvents } from './signalr-client';

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn(async (url: string) => `data:image/png;base64,QR:${encodeURIComponent(url)}`)
  }
}));

interface MockSignalingHarness {
  client: SignalingClient;
  emit: <K extends keyof SignalingEvents>(event: K, payload: SignalingEvents[K]) => void;
}

function createMockSignaling(): MockSignalingHarness {
  const listeners = new Map<keyof SignalingEvents, Set<(payload: unknown) => void>>();
  let observedSessionId = '';

  const client = {
    canSignal: true,
    get observedSessionId() {
      return observedSessionId;
    },
    on: vi.fn(
      <K extends keyof SignalingEvents>(
        event: K,
        handler: (payload: SignalingEvents[K]) => void
      ) => {
        const set = listeners.get(event) ?? new Set();
        set.add(handler as (payload: unknown) => void);
        listeners.set(event, set);
        return () => {
          set.delete(handler as (payload: unknown) => void);
        };
      }
    ),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    observe: vi.fn(async (sessionId: string) => {
      observedSessionId = sessionId;
    }),
    heartbeat: vi.fn(async () => {}),
    resetControl: vi.fn(async () => {
      observedSessionId = '';
    })
  } as unknown as SignalingClient;

  return {
    client,
    emit(event, payload) {
      const set = listeners.get(event);
      if (!set) return;
      for (const handler of set) {
        handler(payload);
      }
    }
  };
}

function createMockApi() {
  const createReply: CreateSessionReply = {
    session: {
      sessionId: 'sess-1',
      ownerId: 'owner-1',
      guestId: null,
      state: 'inviting',
      ownerLabel: 'Owner Mac',
      directJoin: true
    },
    invitation: {
      code: 'ABCD1234',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      url: 'https://peerdrop.test/?code=ABCD1234'
    }
  };

  return {
    bootstrap: vi.fn(async () => ({
      actorId: 'owner-1',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      csrfToken: 'csrf-1'
    })),
    create: vi.fn(async () => createReply),
    join: vi.fn(async (): Promise<JoinRequestView | { session: SessionView }> => ({
      requestId: 'req-1',
      sessionId: 'sess-1',
      guestId: 'guest-1',
      reference: 'REF-42',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      label: 'Guest Phone'
    })),
    approve: vi.fn(async (sessionId: string): Promise<SessionView> => ({
      sessionId,
      ownerId: 'owner-1',
      guestId: 'guest-1',
      state: 'paired',
      ownerLabel: 'Owner Mac',
      guestLabel: 'Guest Phone'
    })),
    reject: vi.fn(async () => {}),
    refreshInvitation: vi.fn(async (): Promise<Invitation> => ({
      code: 'WXYZ5678',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      url: 'https://peerdrop.test/?code=WXYZ5678'
    })),
    close: vi.fn(async () => {}),
    getCurrentSession: vi.fn(async () => null)
  };
}

describe('PairingPanel (DOM)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    }) as unknown as () => void;
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    }) as unknown as () => void;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => {})
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('creates an inviting session, renders QR and copy controls, and refreshes invitation', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();
    const onSessionChange = vi.fn();

    render(
      <I18nProvider locale="en">
        <PairingPanel
          api={api as unknown as SessionClient}
          signaling={sig.client}
          onSessionChange={onSessionChange}
        />
      </I18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create Session' })).toBeEnabled();
    });

    await user.click(screen.getByRole('checkbox', { name: 'Quick pair' }));
    await user.click(screen.getByRole('button', { name: 'Create Session' }));

    expect(api.create).toHaveBeenCalledWith(expect.any(String), false);
    expect(screen.getByTestId('pair-code')).toHaveTextContent('ABCD1234');
    expect(screen.getByTestId('invitation-link')).toHaveAttribute(
      'href',
      'https://peerdrop.test/?code=ABCD1234'
    );
    expect(await screen.findByTestId('pair-qr')).toBeInTheDocument();

    await user.click(screen.getByTestId('copy-pair-code'));
    expect(screen.getByTestId('copy-pair-code')).toHaveTextContent('Copied');

    await user.click(screen.getByRole('button', { name: 'Refresh code' }));
    expect(api.refreshInvitation).toHaveBeenCalledWith('sess-1');
    expect(screen.getByTestId('pair-code')).toHaveTextContent('WXYZ5678');
  });

  it('handles owner approval and rejection of incoming join requests', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();
    const onSessionChange = vi.fn();

    render(
      <I18nProvider locale="en">
        <PairingPanel
          api={api as unknown as SessionClient}
          signaling={sig.client}
          onSessionChange={onSessionChange}
        />
      </I18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create Session' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Create Session' }));

    act(() => {
      sig.emit('JoinRequested', {
        requestId: 'req-1',
        sessionId: 'sess-1',
        guestId: 'guest-1',
        reference: 'REF-1',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        label: 'Guest One'
      });
      sig.emit('JoinRequested', {
        requestId: 'req-2',
        sessionId: 'sess-1',
        guestId: 'guest-2',
        reference: 'REF-2',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        label: 'Guest Two'
      });
    });

    expect(screen.getAllByTestId('pending-peer')).toHaveLength(2);
    await user.click(screen.getAllByRole('button', { name: 'Decline' })[0]!);
    expect(api.reject).toHaveBeenCalledWith('sess-1', 'req-1');
    expect(screen.getAllByTestId('pending-peer')).toHaveLength(1);

    await user.click(screen.getByTestId('approve-peer'));
    expect(api.approve).toHaveBeenCalledWith('sess-1', 'req-2');
    expect(screen.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
    expect(onSessionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: 'paired', sessionId: 'sess-1' }),
      'owner-1',
      false
    );
  });

  it('submits manual code join and handles pending resolution or immediate direct-join pairing', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();

    render(
      <I18nProvider locale="en">
        <PairingPanel api={api as unknown as SessionClient} signaling={sig.client} />
      </I18nProvider>
    );

    const codeInput = screen.getByRole('textbox', { name: 'Enter 5-character code' });
    await waitFor(() => {
      expect(codeInput).toBeEnabled();
    });

    await user.type(codeInput, ' abc12 ');
    await user.click(screen.getByRole('button', { name: 'Join' }));

    expect(api.join).toHaveBeenCalledWith('ABC12', expect.any(String));
    expect(screen.getByTestId('request-reference')).toHaveTextContent('REF-42');
    expect(screen.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');

    act(() => {
      sig.emit('JoinRequestResolved', {
        requestId: 'req-1',
        reason: 'JOIN_REJECTED'
      });
    });

    expect(screen.getByRole('alert')).toHaveAttribute('data-error-code', 'JOIN_REJECTED');
    expect(screen.getByTestId('pair-status')).toHaveAttribute('data-state', 'idle');

    api.join.mockResolvedValueOnce({
      session: {
        sessionId: 'sess-direct',
        ownerId: 'owner-2',
        guestId: 'owner-1',
        state: 'paired'
      }
    });

    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(screen.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  });

  it('closes session via UserClosedSession and onRequestCloseRef, and shows retry on error', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();
    const onUserClose = vi.fn();
    const closeRef: { current: (() => Promise<void>) | null } = { current: null };

    render(
      <I18nProvider locale="en">
        <PairingPanel
          api={api as unknown as SessionClient}
          signaling={sig.client}
          onUserClose={onUserClose}
          onRequestCloseRef={closeRef}
        />
      </I18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create Session' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Create Session' }));

    await act(async () => {
      await closeRef.current?.();
    });

    expect(api.close).toHaveBeenCalledWith('sess-1');
    expect(onUserClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('pair-status')).toHaveAttribute('data-state', 'closed');

    api.join.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0));
    await user.type(screen.getByRole('textbox', { name: 'Enter 5-character code' }), 'zzz99');
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(screen.getByRole('button', { name: 'Retry invitation' })).toBeInTheDocument();
  });
});
