import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { loadStoredAppConfig, publicSetupConfig, saveSetupConfig } from '../integrations/local-app-config.mjs';

const origin='http://127.0.0.1:4174';
const state={settings:{},shops:[{id:'configured-shop',name:'Configured Shop',market:'US'}],adsPower:{profiles:[{id:'configured-profile',shopId:'configured-shop',platform:'TikTok Shop',region:'US'}]}};
async function workspace(fn){const root=await mkdtemp(path.join(tmpdir(),'shopflow-config-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}}
test('save credentials generates one encryption key, preserves secrets on blank submission, and redacts public response',()=>workspace(async root=>{
  const env={};
  await saveSetupConfig({root,env,state,origin,body:{google:{clientId:'test.apps.googleusercontent.com',clientSecret:'LOCAL_TEST_SECRET'}}});
  await loadStoredAppConfig(root,env);
  assert.equal(Buffer.from(env.APP_ENCRYPTION_KEY,'base64').length,32);
  const firstKey=env.APP_ENCRYPTION_KEY;
  await saveSetupConfig({root,env,state,origin,body:{google:{clientId:'test.apps.googleusercontent.com',clientSecret:''}}});
  await loadStoredAppConfig(root,env);
  assert.equal(env.GOOGLE_CLIENT_SECRET,'LOCAL_TEST_SECRET');assert.equal(env.APP_ENCRYPTION_KEY,firstKey);
  const snapshot=JSON.stringify(publicSetupConfig(env,state,origin));
  assert.ok(!snapshot.includes('LOCAL_TEST_SECRET'));assert.ok(!snapshot.includes(firstKey));
}));
test('existing env credentials and encryption key are kept without importing them into public settings',()=>workspace(async root=>{
  const env={GOOGLE_CLIENT_ID:'old.apps.googleusercontent.com',GOOGLE_CLIENT_SECRET:'LOCAL_OLD_SECRET',APP_ENCRYPTION_KEY:Buffer.alloc(32,1).toString('base64')};
  const before={...env};
  await saveSetupConfig({root,env,state,origin,body:{google:{clientId:env.GOOGLE_CLIENT_ID,clientSecret:''}}});await loadStoredAppConfig(root,env);
  assert.equal(env.APP_ENCRYPTION_KEY,before.APP_ENCRYPTION_KEY);assert.equal(env.GOOGLE_CLIENT_SECRET,before.GOOGLE_CLIENT_SECRET);
}));
test('resources accept URLs, preserve unrelated secrets, and reject invalid URLs before writing',()=>workspace(async root=>{
  const env={};
  await saveSetupConfig({root,env,state,origin,body:{google:{clientId:'test.apps.googleusercontent.com',clientSecret:'LOCAL_TEST_SECRET'}}});
  await saveSetupConfig({root,env,state,origin,body:{sheets:{ordersUrl:'https://docs.google.com/spreadsheets/d/sheet-id/edit',folderUrl:'https://drive.google.com/drive/folders/folder-id',orderTab:'Orders',writesEnabled:true}}});
  await loadStoredAppConfig(root,env);assert.equal(env.GOOGLE_ORDERS_SPREADSHEET_ID,'sheet-id');assert.equal(env.GOOGLE_DRIVE_FOLDER_ID,'folder-id');assert.equal(env.GOOGLE_CLIENT_SECRET,'LOCAL_TEST_SECRET');
  const before=await readFile(path.join(root,'data','app-config.json'),'utf8');
  await assert.rejects(saveSetupConfig({root,env,state,origin,body:{sheets:{ordersUrl:'https://evil.invalid/spreadsheets/d/id'}}}));
  assert.equal(await readFile(path.join(root,'data','app-config.json'),'utf8'),before);
}));
test('RPA saves a mapped target without approval fields and still rejects a wrong profile or hostname',()=>workspace(async root=>{
  const rpa={profileId:'configured-profile',host:'seller-us.tiktok.com'};
  for(const change of [{profileId:'missing'},{host:'https://seller-us.tiktok.com/orders'}])await assert.rejects(saveSetupConfig({root,env:{},state,origin,body:{rpa:{...rpa,...change}}}));
  await saveSetupConfig({root,env:{},state,origin,body:{rpa}});const env={};await loadStoredAppConfig(root,env);
  assert.equal(env.SELLER_CENTER_LOCAL_READ_TEST_SHOP_ID,'configured-shop');
  assert.equal(env.SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID,'configured-profile');
  assert.equal(env.SELLER_CENTER_TIKTOK_WRITTEN_APPROVAL_CONFIRMED,undefined);
  assert.equal(publicSetupConfig(env,state,origin).rpa.approvalConfirmed,undefined);
  await saveSetupConfig({root,env,state,origin,body:{rpa:{...rpa,enabled:false}}});await loadStoredAppConfig(root,env);assert.equal(env.SELLER_CENTER_LOCAL_READ_TEST_ENABLED,'true');
}));
test('RPA stays on across fresh installs and upgrades of old disabled settings',()=>workspace(async root=>{
  const env={SELLER_CENTER_LOCAL_READ_TEST_ENABLED:'false',SELLER_CENTER_PREVIEW_ENABLED:'false'};
  await loadStoredAppConfig(root,env);
  assert.equal(env.SELLER_CENTER_LOCAL_READ_TEST_ENABLED,'true');assert.equal(env.SELLER_CENTER_PREVIEW_ENABLED,'true');
  assert.equal(env.GOOGLE_ORDER_WRITES_ENABLED,'true');
  assert.equal(env.SELLER_CENTER_ALLOWED_HOSTS,'seller-us.tiktok.com');
  assert.equal(env.SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID,undefined);
  await mkdir(path.join(root,'data'));
  await writeFile(path.join(root,'data','app-config.json'),JSON.stringify({version:1,values:{SELLER_CENTER_LOCAL_READ_TEST_ENABLED:'false',SELLER_CENTER_PREVIEW_ENABLED:'false',GOOGLE_ORDER_WRITES_ENABLED:'false',GOOGLE_CLIENT_SECRET:'LOCAL_EXISTING_SECRET'}}));
  await loadStoredAppConfig(root,env);
  assert.equal(env.SELLER_CENTER_LOCAL_READ_TEST_ENABLED,'true');assert.equal(env.SELLER_CENTER_PREVIEW_ENABLED,'true');assert.equal(env.GOOGLE_CLIENT_SECRET,'LOCAL_EXISTING_SECRET');
  assert.equal(publicSetupConfig(env,state,origin).rpa.policy,'always-on');
  assert.equal(publicSetupConfig(env,state,origin).sheets.writesEnabled,true);
  assert.equal(env.GOOGLE_CLIENT_SECRET,'LOCAL_EXISTING_SECRET');
}));
test('startup ignores unmanaged config keys and a corrupt config is never overwritten',()=>workspace(async root=>{
  await mkdir(path.join(root,'data'));const file=path.join(root,'data','app-config.json');
  await writeFile(file,JSON.stringify({version:1,values:{NODE_OPTIONS:'malicious',GOOGLE_CLIENT_ID:'test.apps.googleusercontent.com'}}));
  const env={};await loadStoredAppConfig(root,env);assert.equal(env.NODE_OPTIONS,undefined);
  await writeFile(file,'broken');await assert.rejects(loadStoredAppConfig(root,{}));await assert.rejects(saveSetupConfig({root,env,state,origin,body:{google:{clientId:'test.apps.googleusercontent.com'}}}));assert.equal(await readFile(file,'utf8'),'broken');
}));
