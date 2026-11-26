import { test, expect } from '../harness/fixtures/local-app';

test('native_webrtc_baseline_without_product_signaling', async ({ app }, testInfo) => {
  const peers = await app.createPeers();
  if (!(await peers.owner.evaluate(() => typeof RTCPeerConnection === 'function'))) {
    await expect(peers.owner.getByTestId('capability-warning')).toContainText('WebRTC');
    await testInfo.attach('native-baseline', {
      body: 'expected-unsupported: RTCPeerConnection is absent',
      contentType: 'text/plain'
    });
    return;
  }
  const result = await peers.owner.evaluate(async () => {
    const a = new RTCPeerConnection(),
      b = new RTCPeerConnection();
    const events: string[] = [];
    const errors: string[] = [];
    const candidates: string[] = [];
    a.onicecandidate = e => {
      if (e.candidate) {
        candidates.push(e.candidate.candidate);
        b.addIceCandidate(e.candidate).catch(e => errors.push(e.name));
      }
    };
    b.onicecandidate = e => {
      if (e.candidate) {
        candidates.push(e.candidate.candidate);
        a.addIceCandidate(e.candidate).catch(e => errors.push(e.name));
      }
    };
    a.oniceconnectionstatechange = () => events.push('a:' + a.iceConnectionState);
    b.oniceconnectionstatechange = () => events.push('b:' + b.iceConnectionState);
    const channel = a.createDataChannel('baseline');
    let received = false;
    b.ondatachannel = e => {
      e.channel.onmessage = () => {
        received = true;
      };
    };
    channel.onopen = () => channel.send('baseline');
    try {
      await a.setLocalDescription(await a.createOffer());
      await b.setRemoteDescription(a.localDescription!);
      await b.setLocalDescription(await b.createAnswer());
      await a.setRemoteDescription(b.localDescription!);
      await new Promise<void>(resolve => {
        const until = Date.now() + 5000;
        const poll = () => (received || Date.now() > until ? resolve() : setTimeout(poll, 50));
        poll();
      });
      return {
        received,
        events,
        errors,
        candidateCount: candidates.length,
        candidateTypes: candidates.map(value => value.match(/ typ (\w+)/)?.[1] ?? 'unknown'),
        mdnsHostCandidates: candidates.filter(value => value.includes('.local')).length
      };
    } finally {
      a.close();
      b.close();
    }
  });
  await testInfo.attach('native-baseline', {
    body: JSON.stringify(result, null, 2),
    contentType: 'application/json'
  });
  expect(result.received).toBe(true);
});
