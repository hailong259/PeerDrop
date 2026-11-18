import {expect,type Page,type BrowserContext} from '@playwright/test';
import type {LocalApp} from './local-app';
import type {PeerPair} from './peer-pair';
export async function pairUi(app:LocalApp,existing?:PeerPair){
  const peers=existing??await app.createPeers();await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  const code=await peers.owner.getByTestId('pair-code').innerText();await peers.guest.getByLabel('Mã ghép đôi').fill(code);await peers.guest.getByRole('button',{name:'Tham gia'}).click();
  await peers.owner.getByTestId('approve-peer').click();
  for(const page of [peers.owner,peers.guest])await expect(page.getByTestId('connection-state')).toHaveAttribute('data-state','connected');return peers;
}
export async function chooseAndOffer(page:Page,filename:string){await expect(page.getByLabel('Chọn file')).toBeEnabled();await page.getByLabel('Chọn file').setInputFiles(filename);await page.getByRole('button',{name:'Gửi file',exact:true}).click();}
export async function expectVerified(page:Page){await expect(page.getByTestId('transfer-stage')).toHaveAttribute('data-stage','verified',{timeout:30000});await expect(page.getByTestId('transfer-stage')).toHaveText('Đã xác minh');}
export async function storedFile(context:BrowserContext,origin:string,name:string){
  const tab=await context.newPage();try{
    await tab.goto(origin+'/tests/harness/host.html');return await tab.evaluate(async name=>{
      const h=Reflect.get(window,'peerDropHarness');await h.initStorage();const records=await h.storage.list();const record=records.find((value:{manifest:{name:string}})=>value.manifest.name===name);
      if(!record)return null;return {stage:record.stage,...await h.storageSnapshot(record.manifest.transferId)};
    },name);
  }finally{await tab.close();}
}
export async function observeNativeSends(page:Page){await page.addInitScript(()=>{
  const counts={binary:0,channels:[] as RTCDataChannel[]};Object.assign(window,{__PEERDROP_OBSERVED__:counts});const create=RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel=function(label,options){const channel=create.call(this,label,options);counts.channels.push(channel);const send=channel.send.bind(channel);channel.send=((value:unknown)=>{if(value instanceof ArrayBuffer)counts.binary++;send(value as string);}) as RTCDataChannel['send'];return channel;};
});}
