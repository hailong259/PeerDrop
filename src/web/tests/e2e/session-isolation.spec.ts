import {test,expect} from '../harness/fixtures/local-app';
import {createFileFixture} from '../harness/fixtures/files';
import {pairUi,chooseAndOffer,expectVerified,storedFile} from '../harness/fixtures/ui-transfer';
test('two_simultaneous_pairs_keep_membership_signaling_and_files_isolated',async({app})=>{
  test.setTimeout(90000);const first=await pairUi(app),owner=await app.createExtraPeer('second-owner'),guest=await app.createExtraPeer('second-guest');
  await owner.getByRole('button',{name:'Tạo phiên',exact:true}).click();const code=await owner.getByTestId('pair-code').innerText();await guest.getByLabel('Mã ghép đôi').fill(code);await guest.getByRole('button',{name:'Tham gia',exact:true}).click();await owner.getByTestId('approve-peer').click();for(const page of [owner,guest])await expect(page.getByTestId('connection-state')).toHaveAttribute('data-state','connected');
  const a=await createFileFixture(app.artifactRoot,1048576+17,'pair-a.bin',11),b=await createFileFixture(app.artifactRoot,1048576+19,'pair-b.bin',47);
  await Promise.all([chooseAndOffer(first.owner,a.path),chooseAndOffer(owner,b.path)]);await expect(first.guest.getByTestId('incoming-name')).toHaveText('pair-a.bin');await expect(guest.getByTestId('incoming-name')).toHaveText('pair-b.bin');
  await Promise.all([first.guest.getByRole('button',{name:'Nhận file',exact:true}).click(),guest.getByRole('button',{name:'Nhận file',exact:true}).click()]);await Promise.all([first.owner,first.guest,owner,guest].map(expectVerified));
  expect(await storedFile(first.guestContext,app.origin,'pair-a.bin')).toEqual({stage:'verified',size:a.size,hash:a.sha256});expect(await storedFile(guest.context(),app.origin,'pair-b.bin')).toEqual({stage:'verified',size:b.size,hash:b.sha256});expect(await storedFile(first.guestContext,app.origin,'pair-b.bin')).toBeNull();expect(await storedFile(guest.context(),app.origin,'pair-a.bin')).toBeNull();
  await first.owner.getByRole('button',{name:'Đóng phiên',exact:true}).click();for(const page of [owner,guest])await expect(page.getByTestId('connection-state')).toHaveAttribute('data-state','connected');
  const reverse=await createFileFixture(app.artifactRoot,17,'pair-b-reverse.bin');await chooseAndOffer(guest,reverse.path);await owner.getByRole('button',{name:'Nhận file',exact:true}).click();await Promise.all([owner,guest].map(expectVerified));expect(await storedFile(owner.context(),app.origin,'pair-b-reverse.bin')).toEqual({stage:'verified',size:reverse.size,hash:reverse.sha256});
});
