import {describe,expect,it} from 'vitest';
import {parseInvitationUrl} from './invitation-link';

const origin = 'http://localhost:8080';
describe('invitation URLs', () => {
  it('extracts exactly one five-character code at the configured origin', () => {
    expect(parseInvitationUrl(origin + '/?code=K7M4P', origin)).toBe('K7M4P');
  });

  it.each([
    'https://localhost:8080/?code=K7M4P',
    'http://other.invalid:8080/?code=K7M4P',
    'http://localhost:8443/?code=K7M4P',
    origin + '/path?code=K7M4P',
    origin + '/?code=K7M4P#section',
    'http://user@localhost:8080/?code=K7M4P',
    origin + '/?code=K7M4P&code=AAAAA',
    origin + '/?code=K7M4P&next=foo',
    origin + '/?code=K7M4PI',
    origin + '/?code=K7M4I',
    '/?code=K7M4P',
  ])('rejects %s', url => expect(parseInvitationUrl(url, origin)).toBeNull());
});
