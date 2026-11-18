import {joinViaInvitation} from '../harness/fixtures/peer-pair';
import {test,expect} from '../harness/fixtures/local-app';

test('paired_browsers_open_direct_datachannel',async({app})=>{
  const peers=await app.createPeers();await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  await joinViaInvitation(peers.owner,peers.guest);await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state','connected',{timeout:25000});
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state','connected',{timeout:25000});
});

test('no_candidate_pair_returns_error_without_upload_fallback',async({app})=>{
  test.setTimeout(60000);
  app.beforePeerLoad=page=>page.addInitScript(()=>Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{dropCandidates:true}));
  const peers=await app.createPeers();const posts:URL[]=[];
  for(const page of [peers.owner,peers.guest])await expect(page.getByTestId('control-status')).toHaveAttribute('data-state','connected');
  for(const page of [peers.owner,peers.guest])page.on('request',request=>{if(request.method()==='POST')posts.push(new URL(request.url()));});
  await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  await joinViaInvitation(peers.owner,peers.guest);await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state','failed',{timeout:30000});
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-reason','ICE_TIMEOUT');
  const unexpected=posts.filter(({origin,pathname})=>origin!==app.origin||
    !(pathname==='/api/actor'||pathname==='/hubs/peer/negotiate'||/^\/api\/(sessions|join-requests)(\/|$)/.test(pathname)));
  expect(unexpected.map(({origin,pathname})=>origin+pathname)).toEqual([]);
});
