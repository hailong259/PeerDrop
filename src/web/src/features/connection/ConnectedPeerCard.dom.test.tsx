import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { ConnectedPeerCard } from './ConnectedPeerCard';

function renderCard(routeType: 'LAN' | 'P2P' | 'TURN', isTransferring: boolean) {
  return render(
    <I18nProvider locale="en">
      <ConnectedPeerCard
        connectionState="connected"
        routeType={routeType}
        isTransferring={isTransferring}
      />
    </I18nProvider>
  );
}

describe('ConnectedPeerCard TURN relay notice', () => {
  it('explains the relay, its 300 MB limit and the Wi-Fi cause during a TURN transfer', () => {
    renderCard('TURN', true);
    const notice = screen.getByTestId('turn-relay-notice');
    expect(screen.getByRole('note')).toBe(notice);
    expect(notice.textContent).toContain('relay server');
    expect(notice.textContent).toContain('300 MB');
    // The locale uses a non-breaking hyphen (U+2011) in "Wi‑Fi".
    expect(notice.textContent).toMatch(/Wi[-\u2011]Fi/);
  });

  it('hides the notice on a TURN route while idle', () => {
    renderCard('TURN', false);
    expect(screen.queryByTestId('turn-relay-notice')).toBeNull();
  });

  it.each(['LAN', 'P2P'] as const)('hides the notice on a %s route during a transfer', route => {
    renderCard(route, true);
    expect(screen.queryByTestId('turn-relay-notice')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });
});
