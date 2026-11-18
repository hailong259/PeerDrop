import {test,expect} from '../harness/fixtures/local-app';

test('paired_browsers_open_direct_datachannel',async({app})=>{
  const peers=await app.createPeers();await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  await peers.guest.getByLabel('Mã ghép đôi').fill(await peers.owner.getByTestId('pair-code').innerText());
  await peers.guest.getByRole('button',{name:'Tham gia'}).click();await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state','connected',{timeout:25000});
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state','connected',{timeout:25000});
});

test('no_candidate_pair_returns_error_without_upload_fallback',async({app})=>{
  test.setTimeout(60000);
  app.beforePeerLoad=page=>page.addInitScript(()=>Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{dropCandidates:true}));
  const peers=await app.createPeers();const posts:string[]=[];
  for(const page of [peers.owner,peers.guest])await expect(page.getByTestId('control-status')).toHaveAttribute('data-state','connected');
  for(const page of [peers.owner,peers.guest])page.on('request',request=>{if(request.method()==='POST')posts.push(new URL(request.url()).pathname);});
  await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  await peers.guest.getByLabel('Mã ghép đôi').fill(await peers.owner.getByTestId('pair-code').innerText());
  await peers.guest.getByRole('button',{name:'Tham gia'}).click();await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state','failed',{timeout:30000});
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-reason','ICE_TIMEOUT');
  expect(posts.every(route=>/^\/api\/(sessions|join-requests)(\/|$)/.test(route)||route==='/hubs/peer/negotiate')).toBe(true);
});
