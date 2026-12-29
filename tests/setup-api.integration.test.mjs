import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import net from 'node:net';
import http from 'node:http';
import {spawn} from 'node:child_process';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('setup API rejects foreign origins, applies persisted config on restart and never returns secrets',{timeout:20000},async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'shopflow-setup-api-'));let child;
  try{
    const source=new URL('..',import.meta.url);
    await Promise.all(['server.mjs','integrations','public','package.json'].map(file=>cp(new URL(file,source),path.join(root,file),{recursive:true})));
    const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
    const base=`http://127.0.0.1:${port}`;
    async function start(){child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(port),HOST:'127.0.0.1',APP_MODE:'live',SHOPFLOW_DESKTOP_RESTART_SUPPORTED:'true',GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:'',APP_ENCRYPTION_KEY:''},stdio:'ignore'});for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)return;}catch{}await delay(40);}throw new Error('server did not start');}
    await start();const first=await fetch(base+'/api/app/setup').then(r=>r.json());assert.equal(first.google.secretSaved,false);
    const payload={google:{clientId:'test.apps.googleusercontent.com',clientSecret:'LOCAL_TEST_API_SECRET'}};
    const post=(origin,body)=>fetch(base+'/api/app/setup',{method:'POST',headers:{'content-type':'application/json',...(origin?{origin}:{})},body:JSON.stringify(body)});
    assert.equal((await post('https://evil.invalid',payload)).status,403);assert.equal((await post('',payload)).status,403);
    const response=await post(base,payload);assert.equal(response.status,200);assert.ok(!(await response.text()).includes('LOCAL_TEST_API_SECRET'));
    await new Promise(resolve=>child.once('exit',resolve));assert.equal(child.exitCode,42);
    await start();const after=await fetch(base+'/api/app/setup').then(r=>r.json());assert.equal(after.google.secretSaved,true);assert.equal(after.google.encryptionReady,true);assert.notEqual(after.bootId,first.bootId);assert.ok(!JSON.stringify(after).includes('LOCAL_TEST_API_SECRET'));
    const workspace=await fetch(base+'/api/state').then(r=>r.text());assert.ok(!workspace.includes('LOCAL_TEST_API_SECRET'));
    const file=JSON.parse(await readFile(path.join(root,'data','app-config.json'),'utf8'));assert.equal(file.values.GOOGLE_CLIENT_SECRET,'LOCAL_TEST_API_SECRET');
  }finally{if(child&&child.exitCode===null){child.kill();await new Promise(resolve=>child.once('exit',resolve));}await rm(root,{recursive:true,force:true});}
});

test('AdsPower key can be tested before saving and applies without reboot or exposure',{timeout:20000},async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'shopflow-ads-config-'));
  const key='ADS_FIXTURE_KEY_FROM_NEW_INSTALL';
  const calls=[];
  const fixture=http.createServer((req,res)=>{
    calls.push({path:req.url,accepted:req.headers.authorization===`Bearer ${key}`});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(req.headers.authorization===`Bearer ${key}`
      ? {code:0,data:{list:[]}} : {code:-1,msg:'Invalid API key'}));
  });
  let child;
  try{
    await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
    const apiBase=`http://127.0.0.1:${fixture.address().port}`;
    await Promise.all(['server.mjs','integrations','public','package.json'].map(file=>cp(new URL('../'+file,import.meta.url),path.join(root,file),{recursive:true})));
    const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
    const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
    const base=`http://127.0.0.1:${port}`;
    const env={...process.env,PORT:String(port),HOST:'127.0.0.1',APP_MODE:'live',ADSPOWER_LOCAL_API_KEY:''};
    const start=async()=>{
      child=spawn(process.execPath,['server.mjs'],{cwd:root,env,stdio:'ignore'});
      for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)return;}catch{}await delay(40);}
      throw new Error('server did not start');
    };
    const post=(route,body,origin=base)=>fetch(base+route,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
    await start();
    const first=await fetch(base+'/api/app/setup').then(r=>r.json());
    assert.equal((await post('/api/adspower/check',{apiBase,apiKey:key},'https://elsewhere.invalid')).status,403);
    const tested=await (await post('/api/adspower/check',{apiBase,apiKey:key})).json();
    assert.equal(tested.ok,true);assert.equal(tested.checks.length,2);
    assert.deepEqual(calls.map(call=>call.path.split('?')[0]),['/api/v1/user/list','/api/v1/browser/local-active']);
    assert.ok(!JSON.stringify(tested).includes(key));
    assert.equal((await fetch(base+'/api/app/setup').then(r=>r.json())).adspower.apiKeySaved,false);
    const saved=await (await post('/api/app/setup',{adspower:{apiBase,apiKey:key}})).json();
    assert.equal(saved.restartRequired,false);assert.equal(saved.bootId,first.bootId);
    assert.equal(saved.adspower.apiKeySaved,true);
    assert.ok(!JSON.stringify(saved).includes(key));
    assert.equal((await post('/api/app/setup',{adspower:{apiBase,apiKey:''}})).status,200);
    assert.equal((await post('/api/profiles/refresh',{})).status,200);
    assert.equal(calls.every(call=>call.accepted),true);
    child.kill();await new Promise(resolve=>child.once('exit',resolve));
    await start();
    const restored=await fetch(base+'/api/app/setup').then(r=>r.json());
    assert.equal(restored.adspower.apiBase,apiBase);assert.equal(restored.adspower.apiKeySaved,true);
    assert.ok(!JSON.stringify(restored).includes(key));
    assert.ok(!(await fetch(base+'/api/state').then(r=>r.text())).includes(key));
  }finally{
    if(child&&child.exitCode===null&&child.signalCode===null){child.kill();await new Promise(resolve=>child.once('exit',resolve));}
    if(fixture.listening)await new Promise(resolve=>fixture.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});
