import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleWorkspaceAdapter } from '../integrations/google-workspace.mjs';

test('Google backend reports missing variable names without exposing values', () => {
  const status = createGoogleWorkspaceAdapter({ GOOGLE_CLIENT_SECRET: 'secret-fixture' }).status();
  assert.deepEqual(status.missingConfiguration, ['GOOGLE_CLIENT_ID', 'APP_ENCRYPTION_KEY', 'GOOGLE_DRIVE_FOLDER_ID']);
  assert.equal(status.connected, false);
  assert.equal(JSON.stringify(status).includes('secret-fixture'), false);
});

const scope='https://www.googleapis.com/auth/drive.file';
function makePicker({writable=true,connectedAccess=true}={}){
  const reads=[];
  const adapter=createGoogleWorkspaceAdapter({
    GOOGLE_CLIENT_ID:'test',GOOGLE_CLIENT_SECRET:'fixture-only',GOOGLE_DRIVE_FOLDER_ID:'folder',APP_ENCRYPTION_KEY:Buffer.alloc(32,8).toString('base64')
  },{
    accessTokenProvider:async()=>'existing',
    fetchImpl:async(url,options)=>{
      if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'once',scope});
      const target=new URL(url);
      assert.equal(target.pathname,'/drive/v3/files/folder');
      assert.equal(target.searchParams.get('supportsAllDrives'),'true');
      reads.push(options.headers.authorization);
      if(!connectedAccess&&reads.length===2)return Response.json({error:{}},{status:404});
      return Response.json({id:'folder',trashed:false,mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:writable}});
    }
  });
  const start=new URL(adapter.startOAuth({pickerFolderId:'folder'}).authorizationUrl);
  const callback=new URL(start.searchParams.get('redirect_uri'));
  callback.searchParams.set('code','fixture');
  callback.searchParams.set('state',start.searchParams.get('state'));
  callback.searchParams.set('picked_file_ids','folder');
  return {start,adapter,callback,reads,finish:()=>adapter.handleCallback(callback,{currentFolderId:'folder'})};
}
test('Picker requests only the saved Drive folder, rechecks workspace access and keeps the Sheets grant separate',async()=>{
  const f=makePicker();
  for(const [key,value] of Object.entries({scope,trigger_onepick:'true',allow_folder_selection:'true',file_ids:'folder',access_type:'online',include_granted_scopes:'false',prompt:'consent'}))assert.equal(f.start.searchParams.get(key),value);
  assert.equal(f.start.href.includes('fixture-only'),false);
  assert.deepEqual(await f.finish(),{ok:true,folderGranted:true});
  assert.deepEqual(f.reads,['Bearer once','Bearer existing']);
  assert.equal(f.adapter.status().connected,false);
  await assert.rejects(f.finish(),{code:'OAUTH_STATE_INVALID'});
});
test('Picker refuses wrong folders, stale selection, read-only access and a different workspace account',async()=>{
  for(const value of ['wrong','folder,other','']){
    const f=makePicker();
    f.callback.searchParams.set('picked_file_ids',value);
    await assert.rejects(f.finish(),{code:'DRIVE_FOLDER_MISMATCH'});
    assert.equal(f.reads.length,0);
  }
  const f=makePicker();
  await assert.rejects(f.adapter.handleCallback(f.callback,{currentFolderId:'replaced'}),{code:'DRIVE_FOLDER_MISMATCH'});
  await assert.rejects(makePicker({writable:false}).finish(),{code:'DRIVE_FOLDER_READ_ONLY'});
  await assert.rejects(makePicker({connectedAccess:false}).finish(),{code:'GOOGLE_RESOURCE_NOT_FOUND'});
});
