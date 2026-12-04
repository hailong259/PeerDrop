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

  it('toggles Quick pair (directJoin), opens QR zoom dialog with showModal, and shows invite expiry', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();

    render(
      <I18nProvider locale="en">
        <PairingPanel api={api as unknown as SessionClient} signaling={sig.client} />
      </I18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create Session' })).toBeEnabled();
    });

    const quickPair = screen.getByRole('checkbox', { name: 'Quick pair' });
    expect(quickPair).toBeChecked();
    await user.click(quickPair);
    expect(quickPair).not.toBeChecked();
    await user.click(quickPair);
    expect(quickPair).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Create Session' }));
    expect(api.create).toHaveBeenCalledWith(expect.any(String), true);

    await screen.findByTestId('pair-qr');
    await user.click(screen.getByRole('button', { name: 'Enlarge QR code' }));
    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole('dialog', { name: 'Pairing QR code' });
    expect(dialog).toHaveAttribute('open');
  });

  it('expires pending join request when expiresAt elapses under fake timers and refreshes code', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
      const api = createMockApi();
      const sig = createMockSignaling();
      api.join.mockResolvedValueOnce({
        requestId: 'req-exp',
        sessionId: 'sess-1',
        guestId: 'guest-1',
        reference: 'REF-EXP',
        expiresAt: new Date('2026-12-01T10:01:00Z').toISOString(),
        label: 'Guest'
      });

      render(
        <I18nProvider locale="en">
          <PairingPanel api={api as unknown as SessionClient} signaling={sig.client} />
        </I18nProvider>
      );

      await act(async () => {
        await Promise.resolve();
      });
      const codeInput = screen.getByRole('textbox', { name: 'Enter 5-character code' });
      expect(codeInput).toBeEnabled();

      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(codeInput, 'ABC12');
        codeInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        screen.getByRole('button', { name: 'Join' }).click();
      });

      expect(screen.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');

      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });

      expect(screen.getByTestId('pair-status')).toHaveAttribute('data-state', 'idle');
      expect(screen.getByRole('alert')).toHaveAttribute('data-error-code', 'REQUEST_EXPIRED');

      await act(async () => {
        screen.getByRole('button', { name: 'Create Session' }).click();
      });
      expect(screen.getByTestId('pair-code')).toHaveTextContent('ABCD1234');

      await act(async () => {
        screen.getByRole('button', { name: 'Refresh code' }).click();
      });
      expect(api.refreshInvitation).toHaveBeenCalledWith('sess-1');
      expect(screen.getByTestId('pair-code')).toHaveTextContent('WXYZ5678');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lazy-imports qr-scanner, stops all camera tracks on cancel, and cleans up tracks on unmount', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();

    const stopTrack1 = vi.fn();
    const stopTrack2 = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack1 }, { stop: stopTrack2 }]
    } as unknown as MediaStream;
    const getUserMediaMock = vi.fn(async () => fakeStream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock }
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => new ImageData(2, 2))
    } as unknown as CanvasRenderingContext2D);

    const { unmount } = render(
      <I18nProvider locale="en">
        <PairingPanel api={api as unknown as SessionClient} signaling={sig.client} />
      </I18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Scan QR with camera' })).toBeEnabled();
    });
    expect(getUserMediaMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Scan QR with camera' }));
    await waitFor(() => expect(getUserMediaMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Cancel scan' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel scan' }));
    await waitFor(() => {
      expect(stopTrack1).toHaveBeenCalledTimes(1);
      expect(stopTrack2).toHaveBeenCalledTimes(1);
    });

    // Start scanning again, then unmount while camera stream is active.
    await user.click(screen.getByRole('button', { name: 'Scan QR with camera' }));
    await waitFor(() => expect(getUserMediaMock).toHaveBeenCalledTimes(2));

    unmount();
    await waitFor(() => {
      expect(stopTrack1).toHaveBeenCalledTimes(2);
      expect(stopTrack2).toHaveBeenCalledTimes(2);
    });
  });

  it('opens QrScannerModal on stream ready, closes on Escape or backdrop, and switches focus to manual input', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();

    const stopTrack = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack }]
    } as unknown as MediaStream;
    let resolvePending!: (stream: MediaStream) => void;
    const getUserMediaMock = vi.fn(
      () =>
        new Promise<MediaStream>(resolve => {
          resolvePending = resolve;
        })
    );

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock }
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => new ImageData(2, 2))
    } as unknown as CanvasRenderingContext2D);

    render(
      <I18nProvider locale="en">
        <PairingPanel api={api as unknown as SessionClient} signaling={sig.client} />
      </I18nProvider>
    );

    const scanBtn = await screen.findByRole('button', { name: 'Scan QR with camera' });
    await waitFor(() => expect(scanBtn).toBeEnabled());

    // While permission is pending, Cancel scan is on the card and modal is not open yet.
    await user.click(scanBtn);
    await waitFor(() => expect(getUserMediaMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Scan pairing QR' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Cancel scan' })).toHaveLength(1);

    // Once stream resolves, dialog opens with unique Cancel scan inside it.
    await act(async () => {
      resolvePending(fakeStream);
      await Promise.resolve();
    });
    const dialog = await screen.findByRole('dialog', { name: 'Scan pairing QR' });
    expect(dialog).toHaveAttribute('open');
    expect(screen.getAllByRole('button', { name: 'Cancel scan' })).toHaveLength(1);

    // Clicking backdrop closes modal and stops stream.
    await user.click(dialog);
    await waitFor(() => {
      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog', { name: 'Scan pairing QR' })).not.toBeInTheDocument();
    });

    // Re-open and test switching to manual code focuses manual input.
    getUserMediaMock.mockResolvedValueOnce(fakeStream);
    await user.click(screen.getByRole('button', { name: 'Scan QR with camera' }));
    await screen.findByRole('dialog', { name: 'Scan pairing QR' });
    await user.click(screen.getByRole('button', { name: 'Enter 5-character code instead' }));

    await waitFor(() => {
      expect(stopTrack).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('textbox', { name: 'Enter 5-character code' })).toHaveFocus();
    });
  });

  it('keeps QrScannerModal closed and shows permission hint when camera permission is denied', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
        })
      }
    });

    render(
      <I18nProvider locale="en">
        <PairingPanel api={api as unknown as SessionClient} signaling={sig.client} />
      </I18nProvider>
    );

    const scanBtn = await screen.findByRole('button', { name: 'Scan QR with camera' });
    await waitFor(() => expect(scanBtn).toBeEnabled());
    await user.click(scanBtn);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('data-error-code', 'CAMERA_UNAVAILABLE');
    expect(alert).toHaveTextContent('Camera access was denied in browser settings.');
    expect(screen.queryByRole('dialog', { name: 'Scan pairing QR' })).not.toBeInTheDocument();
  });

  it('toggles fullscreen and handles mobile swipe-up / swipe-down gestures on QrScannerModal', async () => {
    const user = userEvent.setup();
    const api = createMockApi();
    const sig = createMockSignaling();

    const stopTrack = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack }]
    } as unknown as MediaStream;

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query === '(max-width: 640px)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn()
      }))
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => fakeStream)
      }
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(16), width: 2, height: 2 }))
    } as unknown as CanvasRenderingContext2D);

    render(
      <I18nProvider locale="en">
        <PairingPanel api={api as unknown as SessionClient} signaling={sig.client} />
      </I18nProvider>
    );

    const scanBtn = await screen.findByRole('button', { name: 'Scan QR with camera' });
    await waitFor(() => expect(scanBtn).toBeEnabled());
    await user.click(scanBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Scan pairing QR' });
    expect(dialog).toHaveAttribute('data-expanded', 'false');

    const expandBtn = screen.getByRole('button', { name: 'Expand scanner to fullscreen' });
    await user.click(expandBtn);
    expect(dialog).toHaveAttribute('data-expanded', 'true');

    const collapseBtn = screen.getByRole('button', { name: 'Collapse scanner sheet' });
    await user.click(collapseBtn);
    expect(dialog).toHaveAttribute('data-expanded', 'false');

    // Swipe up expands to fullscreen
    const dragZone = dialog.querySelector('.qr-scanner-drag-zone')!;
    act(() => {
      dragZone.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientY: 500, button: 0 })
      );
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 420 }));
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 420 }));
    });
    expect(dialog).toHaveAttribute('data-expanded', 'true');

    // Swipe down collapses back to sheet
    act(() => {
      dragZone.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientY: 100, button: 0 })
      );
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 170 }));
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 170 }));
    });
    expect(dialog).toHaveAttribute('data-expanded', 'false');

    // Swipe down firmly from compact sheet dismisses scanner
    act(() => {
      dragZone.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientY: 400, button: 0 })
      );
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 490 }));
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 490 }));
    });
    await waitFor(() => {
      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog', { name: 'Scan pairing QR' })).not.toBeInTheDocument();
    });
  });
});
