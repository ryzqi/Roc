import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import {connect,isIP} from 'node:net';
import {syncBuiltinESMExports} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {build} from 'esbuild';

const publicIp='93.184.216.34',nextIp='93.184.216.35';
const proxyKeys=['http_proxy','HTTP_PROXY','https_proxy','HTTPS_PROXY','no_proxy','NO_PROXY','NODE_USE_ENV_PROXY'];
let directory,api,publicApi,key,cert;
before(async()=>{
 directory=mkdtempSync(join(tmpdir(),'roc-reading-network-'));
 const config=join(directory,'certificate.conf');
 writeFileSync(config,'[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=reading.example\n[ext]\nsubjectAltName=DNS:reading.example,DNS:next.example\n');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',config,
   '-keyout',join(directory,'key.pem'),'-out',join(directory,'cert.pem')],{stdio:'ignore'});
 key=readFileSync(join(directory,'key.pem'));cert=readFileSync(join(directory,'cert.pem'));
 symlinkSync(join(process.cwd(),'node_modules'),join(directory,'node_modules'),'dir');
 const outfile=join(directory,'network.mjs');
 // The public reader and Executor must share one module graph, including the retry scope.
 await build({stdin:{contents:`
   export * from './src/main/plugins/research/reading-network';
   export * from './src/main/services/network/public-http-reader';
   export * from './src/main/services/search/providers/provider-executor';
   export * from './src/main/services/search/providers/direct-reader-provider';
   export * from './src/main/services/search/credentials/key-health-store';
   export * from './src/main/services/search/credentials/key-scheduler';
   export * from './src/main/services/search/quota/quota-manager';
   export * from './src/main/services/search/config/search-config-defaults';
 `,resolveDir:process.cwd()},outfile,bundle:true,
   format:'esm',platform:'node',packages:'external',logLevel:'silent'});
 api=await import(outfile);
 publicApi=api;
});
after(()=>{if(directory)rmSync(directory,{recursive:true,force:true});});

function retryTimers(t){
 const waits=[],schedule=globalThis.setTimeout;
 t.mock.method(Math,'random',()=>0.5);
 // Keep HTTPS, TLS and their deadlines real; only advance the retry waits.
 t.mock.method(globalThis,'setTimeout',(callback,milliseconds,...args)=>{
   if(milliseconds>=1000){waits.push(milliseconds);return schedule(callback,1,...args);}
   return schedule(callback,milliseconds,...args);
 });
 return waits;
}

function accountedReader(t,limit=100){
 const storage=mkdtempSync(join(directory,'accounted-'));
 let timestamp=Date.parse('2026-12-07T00:00:00Z');const now=()=>timestamp;
 const config=api.createDefaultSearchConfig(),settings=config.providers.direct;
 settings.enabled=true;settings.budget.localHardLimit=limit;
 const quota=new api.QuotaManager(storage,now);quota.initialize();
 const health=new api.KeyHealthStore(now,storage);health.initialize(config);
 const waits=[],events=[];
 const executor=new api.ProviderExecutor({config:{get:async()=>structuredClone(config)},
   credentials:{read:async()=>assert.fail('Direct must remain anonymous'),readForTest:async()=>assert.fail('No credential test')},
   health,quota,scheduler:new api.ProviderKeyScheduler(health),registry:new Map(),
   readRegistry:new Map([['direct',new api.DirectReadProvider()]]),now,random:()=>0.5,
   wait:async milliseconds=>{waits.push(milliseconds);timestamp+=milliseconds;},onEvent:event=>events.push(event)});
 return {executor,quota,health,settings,waits,events,storage};
}

async function network(t,handler){
 const connects=[],direct=[],requests=[],sockets=new Set();
 const addresses=new Map([
   ['reading.example',[{address:publicIp,family:4}]],
   ['next.example',[{address:nextIp,family:4}]],
   ['private.example',[{address:'10.0.0.1',family:4}]],
   ['mixed.example',[{address:publicIp,family:4},{address:'127.0.0.1',family:4}]]
 ]);
 const track=socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));};
 const origin=https.createServer({key,cert},async(req,res)=>{
   let body='';for await(const chunk of req)body+=chunk;
   requests.push({url:req.url,method:req.method,host:req.headers.host,servername:req.socket.servername,contentType:req.headers['content-type'],body});
   handler(req,res);
 });
 const proxy=http.createServer();
 origin.on('connection',track);proxy.on('connection',track);
 proxy.on('connect',(req,client,head)=>{
   connects.push(req.url);
   const upstream=connect(origin.address().port,'127.0.0.1');track(upstream);
   upstream.once('connect',()=>{
     client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
     if(head.length)upstream.write(head);
     client.pipe(upstream);upstream.pipe(client);
   });
   client.once('close',()=>upstream.destroy());upstream.once('close',()=>client.destroy());
 });
 const savedEnv=Object.fromEntries(proxyKeys.map(name=>[name,process.env[name]]));
 const savedHttpAgent=http.globalAgent,savedHttpsAgent=https.globalAgent;
 t.after(async()=>{
   t.mock.restoreAll();syncBuiltinESMExports();
   http.globalAgent.destroy();https.globalAgent.destroy();
   http.globalAgent=savedHttpAgent;https.globalAgent=savedHttpsAgent;
   for(const name of proxyKeys){if(savedEnv[name]===undefined)delete process.env[name];else process.env[name]=savedEnv[name];}
   for(const socket of sockets)socket.destroy();
   await Promise.all([new Promise(resolve=>proxy.close(resolve)),new Promise(resolve=>origin.close(resolve))]);
 });
 await Promise.all([new Promise(resolve=>origin.listen(0,'127.0.0.1',resolve)),
   new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve))]);
 const proxyUrl=`http://127.0.0.1:${proxy.address().port}`;
 for(const name of ['http_proxy','HTTP_PROXY','https_proxy','HTTPS_PROXY'])process.env[name]=proxyUrl;
 process.env.NODE_USE_ENV_PROXY='1';process.env.no_proxy='';process.env.NO_PROXY='';
 http.setGlobalProxyFromEnv();
 const lookup=t.mock.method(dns,'lookup',async hostname=>{
   if(addresses.has(hostname))return addresses.get(hostname);
   if(isIP(hostname))return [{address:hostname,family:isIP(hostname)}];
   throw new Error(`Unexpected fixture DNS lookup: ${hostname}`);
 });
 // Only replace DNS and trust the disposable fixture certificate; the HTTPS
 // request, CONNECT tunnel, TLS verification and response streams remain real.
 const originalRequest=https.request,originalConnect=tls.connect;
 t.mock.method(https,'request',(url,options,callback)=>originalRequest(url,{...options,ca:cert},callback));
 t.mock.method(tls,'connect',(options,...args)=>{
   if(!options.socket&&['reading.example','next.example',publicIp,nextIp].includes(options.host)){
     let destination=options.host;
     if(!isIP(destination)&&options.lookup)
       options.lookup(destination,{all:true},(error,rows)=>{assert.equal(error,null);destination=rows[0].address;});
     direct.push({destination,servername:options.servername});
     return originalConnect({...options,host:'127.0.0.1',port:origin.address().port,lookup:undefined},...args);
   }
   return originalConnect(options,...args);
 });
 syncBuiltinESMExports();
 return {connects,direct,requests,addresses,proxy,lookup};
}

test('reading HTTPS uses the configured proxy after public DNS validation and retains original TLS identity',async t=>{
 const f=await network(t,(_req,res)=>res.end('fixture response'));
 assert.equal(await api.fetchReadingText('https://reading.example/feed?limit=1'),'fixture response');
 assert.deepEqual(f.connects,['reading.example:443'],'let the configured proxy resolve the original hostname');
 assert.equal(f.direct.length,0,'do not bypass the environment proxy');
 assert.deepEqual(f.requests,[{url:'/feed?limit=1',method:'GET',host:'reading.example',servername:'reading.example',contentType:undefined,body:''}]);
});

test('reading network rejects private or mixed DNS and revalidates redirect destinations',async t=>{
 const f=await network(t,(req,res)=>{
   res.writeHead(302,{Location:req.url==='/private'?'https://private.example/secret':
     req.url==='/mixed'?'https://mixed.example/secret':'http://next.example/feed'});res.end();
 });
 for(const url of ['https://127.0.0.1','https://private.example','https://mixed.example'])
   await assert.rejects(()=>api.fetchReadingText(url),/公开互联网/);
 assert.equal(f.requests.length,0);
 await assert.rejects(()=>api.fetchReadingText('https://reading.example/private'),/公开互联网/);
 await assert.rejects(()=>api.fetchReadingText('https://reading.example/mixed'),/公开互联网/);
 await assert.rejects(()=>api.fetchReadingText('https://reading.example/downgrade'),/HTTPS/);
 assert.equal(f.requests.length,3,'unsafe redirect destinations never receive a request');
});

test('proxied reading requests verify the original hostname against the server certificate',async t=>{
 const f=await network(t,(_req,res)=>res.end('must not be read'));
 f.addresses.set('untrusted.example',[{address:publicIp,family:4}]);
 await assert.rejects(()=>api.fetchReadingText('https://untrusted.example/feed'),
   error=>error.code==='ERR_TLS_CERT_ALTNAME_INVALID');
 assert.equal(f.requests.length,0);
 assert.equal(f.connects.length,1,'certificate configuration failures must not retry');
});

test('reading follows public GET redirects, limits responses, and never forwards a translation form',async t=>{
 const f=await network(t,(req,res)=>{
   if(req.url==='/final'){res.end('redirected');return;}
   if(req.url==='/large'){res.end(Buffer.alloc(8_000_001));return;}
   if(req.url==='/missing'){res.writeHead(302);res.end();return;}
   res.writeHead(302,{Location:req.url==='/loop'?'/loop':'https://next.example/final'});res.end();
 });
 assert.equal(await api.fetchReadingText('https://reading.example/redirect'),'redirected');
 assert.deepEqual(f.connects,['reading.example:443','next.example:443']);
 await assert.rejects(()=>api.fetchReadingText('https://reading.example/loop'),/重定向次数/);
 await assert.rejects(()=>api.fetchReadingText('https://reading.example/missing'),/缺少目标地址/);
 const beforeForm=f.requests.length;
 await assert.rejects(()=>api.fetchReadingText('https://reading.example/redirect',{
   form:new URLSearchParams({q:'A & B'})
 }),/翻译请求发生重定向/);
 assert.deepEqual(f.requests.slice(beforeForm),[{url:'/redirect',method:'POST',host:'reading.example',servername:'reading.example',
   contentType:'application/x-www-form-urlencoded;charset=UTF-8',body:'q=A+%26+B'}]);
 await assert.rejects(()=>api.fetchReadingText('https://reading.example/large'),/8 MB/);
});

test('proxy bypass honors NO_PROXY on the original hostname while direct TLS stays pinned',async t=>{
 const f=await network(t,(_req,res)=>res.end('direct response'));
 for(const bypass of ['reading.example','.reading.example','*.example','reading.example:443','*']){
   process.env.no_proxy=bypass;http.setGlobalProxyFromEnv();
   assert.equal(await api.fetchReadingText('https://reading.example/feed'),'direct response');
 }
 assert.equal(f.connects.length,0);assert.equal(f.direct.length,5);
 assert.ok(f.direct.every(row=>row.destination===publicIp&&row.servername==='reading.example'));
 process.env.NO_PROXY='reading.example';process.env.no_proxy='unrelated.example';http.setGlobalProxyFromEnv();
 assert.equal(await api.fetchReadingText('https://reading.example/feed'),'direct response');
 assert.deepEqual(f.connects,['reading.example:443'],'lowercase no_proxy takes precedence and nonmatching hosts use the proxy');
});

test('reading deadline reports a timeout and caller cancellation preserves its original reason',async t=>{
 retryTimers(t);
 let started;
 const entered=()=>new Promise(resolve=>{started=resolve;});
 await network(t,()=>started());
 const timeout=new AbortController();
 const timeoutMock=t.mock.method(AbortSignal,'timeout',()=>timeout.signal);
 let ready=entered();
 const expired=api.fetchReadingText('https://reading.example/stall');await ready;
 timeout.abort(new DOMException('The operation was aborted due to timeout','TimeoutError'));
 await assert.rejects(()=>expired,error=>error.name==='TimeoutError'&&/来源请求超时/.test(error.message));
 const freshTimeout=new AbortController();timeoutMock.mock.mockImplementation(()=>freshTimeout.signal);
 const caller=new AbortController(),reason=new DOMException('Fixture caller cancelled','AbortError');
 ready=entered();const cancelled=api.fetchReadingText('https://reading.example/stall',{signal:caller.signal});await ready;
 caller.abort(reason);await assert.rejects(()=>cancelled,error=>error===reason);
});

test('reading cancellation stops pending DNS and closes an unfinished CONNECT tunnel',async t=>{
 const f=await network(t,(_req,res)=>res.end('unused'));
 const pendingDns=Promise.withResolvers(),dnsStarted=Promise.withResolvers();
 f.lookup.mock.mockImplementation(()=>{dnsStarted.resolve();return pendingDns.promise;});
 const dnsCaller=new AbortController(),dnsReason=new DOMException('DNS cancelled','AbortError');
 const waiting=api.fetchReadingText('https://reading.example/feed',{signal:dnsCaller.signal});
 await dnsStarted.promise;dnsCaller.abort(dnsReason);
 try{
   await Promise.race([assert.rejects(()=>waiting,error=>error===dnsReason),
     delay(500).then(()=>{throw new Error('Cancellation did not stop pending DNS');})]);
 }finally{pendingDns.resolve([{address:publicIp,family:4}]);}
 f.lookup.mock.mockImplementation(async()=>[{address:publicIp,family:4}]);
 const opened=Promise.withResolvers(),closed=Promise.withResolvers();
 f.proxy.removeAllListeners('connect');
 f.proxy.on('connect',(_req,socket)=>{
   socket.once('close',()=>closed.resolve());socket.once('end',()=>socket.destroy());socket.resume();opened.resolve();
 });
 const caller=new AbortController(),reason=new DOMException('CONNECT cancelled','AbortError');
 const connecting=api.fetchReadingText('https://reading.example/feed',{signal:caller.signal});
 await opened.promise;caller.abort(reason);
 await Promise.race([assert.rejects(()=>connecting,error=>error===reason),
   delay(500).then(()=>{throw new Error('Cancellation waited for CONNECT establishment');})]);
 await Promise.race([closed.promise,delay(500).then(()=>{throw new Error('Cancelled CONNECT socket was retained');})]);
});

test('shared binary reader preserves bytes, content type, status and final URL through public redirects',async t=>{
 const bytes=Buffer.from([0,255,1,254,2]);
 const f=await network(t,(req,res)=>{
   if(req.url==='/first'){res.writeHead(302,{Location:'https://next.example/document'});res.end();return;}
   res.writeHead(200,{'Content-Type':'application/pdf'});res.end(bytes);
 });
 const value=await publicApi.fetchPublicBytes('https://reading.example/first');
 assert.deepEqual(Buffer.from(value.bytes),bytes);
 assert.equal(value.contentType,'application/pdf');assert.equal(value.status,200);
 assert.equal(value.finalUrl,'https://next.example/document');
 assert.deepEqual(f.connects,['reading.example:443','next.example:443']);
});

test('public target validation rejects reserved addresses and mixed DNS without dispatching a request',async t=>{
 const f=await network(t,(_req,res)=>res.end('unused'));
 for(const address of ['0.0.0.0','100.64.0.1','169.254.169.254','172.16.0.1','192.0.0.1','192.0.2.1',
   '198.18.0.1','198.51.100.1','203.0.113.1','224.0.0.1','::1','::ffff:127.0.0.1','2001:db8::1','2001:0db8::1',
   '2001::1','2002:7f00:1::1','3fff::1','fc00::1','fe80::1']){
   const host=isIP(address)===6?`[${address}]`:address;
   await assert.rejects(publicApi.validatePublicTarget(`https://${host}/`),e=>e.code==='unsafe_address'&&e.terminal);
 }
 for(const url of ['http://reading.example/','https://reading.example:8443/','https://user:secret@reading.example/',
   'https://reading.example/\nsecret','https://mixed.example/'])
   await assert.rejects(publicApi.validatePublicTarget(url),e=>e.terminal&&!e.message.includes('secret'));
 assert.equal((await publicApi.validatePublicTarget('https://reading.example/')).hostname,'reading.example');
 assert.equal(f.requests.length,0);
});

test('binary reader enforces streaming and declared lengths, encoding and safe target HTTP errors',async t=>{
 const f=await network(t,(req,res)=>{
   if(req.url==='/declared'){res.writeHead(200,{'Content-Length':'6'});res.end('123456');return;}
   if(req.url==='/encoded'){res.writeHead(200,{'Content-Encoding':'gzip'});res.end('12345');return;}
   if(req.url==='/error'){res.writeHead(401);res.end('upstream-secret');return;}
   res.writeHead(200,{'Transfer-Encoding':'chunked'});res.write('123');res.end('456');
 });
 for(const path of ['declared','stream'])await assert.rejects(
   publicApi.fetchPublicBytes(`https://reading.example/${path}`,{maxBytes:5}),e=>e.code==='content_too_large'&&e.terminal&&!e.retryable);
 await assert.rejects(publicApi.fetchPublicBytes('https://reading.example/encoded'),e=>e.code==='unsupported_encoding'&&e.terminal&&!e.retryable);
 await assert.rejects(publicApi.fetchPublicBytes('https://reading.example/error'),e=>
   e.code==='target_http_error'&&e.httpStatus===401&&!e.terminal&&!e.message.includes('secret'));
 assert.equal(f.requests.length,4,'size, encoding and authentication failures each dispatch once');
});

test('shared validation and byte reader preserve caller cancellation and classify their own deadline',async t=>{
 const waits=retryTimers(t);
 const deadlines=[];
 t.mock.method(AbortSignal,'timeout',milliseconds=>{
   const controller=new AbortController();deadlines.push({milliseconds,controller});return controller.signal;
 });
 const f=await network(t,()=>{
   // Expire this attempt only after real CONNECT/TLS reaches the HTTPS origin.
   assert.equal(deadlines.length,f.requests.length,'each request allocates its own deadline');
   const {controller}=deadlines[f.requests.length-1];
   assert.equal(controller.signal.aborted,false);
   controller.abort(new DOMException('The operation was aborted due to timeout','TimeoutError'));
 });
 const controller=new AbortController(),reason=new DOMException('caller stopped','AbortError');controller.abort(reason);
 await assert.rejects(publicApi.validatePublicTarget('https://reading.example/',controller.signal),e=>e===reason);
 await assert.rejects(publicApi.fetchPublicBytes('https://reading.example/',{signal:controller.signal}),e=>e===reason);
 assert.equal(f.requests.length,0);
 assert.equal(deadlines.length,0,'pre-aborted callers never allocate a deadline');
 await assert.rejects(publicApi.fetchPublicBytes('https://reading.example/',{timeoutMs:25}),e=>e.code==='target_timeout'&&!e.terminal);
 assert.equal(f.requests.length,4,'every standalone retry gets a fresh per-attempt deadline');
 assert.deepEqual(deadlines.map(deadline=>deadline.milliseconds),[25,25,25,25]);
 assert.equal(new Set(deadlines.map(({controller})=>controller.signal)).size,4);
 assert.ok(deadlines.every(({controller})=>controller.signal.aborted));
 assert.deepEqual(waits,[1500,3000,6000]);
});

test('standalone HTTPS retries transient statuses four times with exponential jitter and revalidates DNS',async t=>{
 const waits=retryTimers(t);
 const f=await network(t,(req,res)=>{res.writeHead(Number(req.url.slice(1)));res.end('private upstream detail');});
 for(const status of [408,425,429,500,503,599]){
   const before=f.requests.length,dnsBefore=f.lookup.mock.callCount();
   await assert.rejects(publicApi.fetchPublicBytes(`https://reading.example/${status}`),error=>
     error.code==='target_http_error'&&error.httpStatus===status&&error.retryable&&!error.message.includes('private'));
   assert.equal(f.requests.length-before,4,`HTTP ${status}`);
   assert.equal(f.lookup.mock.callCount()-dnsBefore,4,'validate public addresses again before every attempt');
 }
 assert.deepEqual(waits,Array(6).fill([1500,3000,6000]).flat());
});

test('standalone reading replays a translation form only to its validated original endpoint',async t=>{
 const waits=retryTimers(t);let attempts=0;
 const f=await network(t,(_req,res)=>{
   if(++attempts<4){res.writeHead(503);res.end();return;}
   res.end('translated');
 });
 assert.equal(await api.fetchReadingText('https://reading.example/translate',{
   form:new URLSearchParams({q:'A & B'})
 }),'translated');
 assert.deepEqual(waits,[1500,3000,6000]);
 assert.equal(f.requests.length,4);
 assert.ok(f.requests.every(row=>row.url==='/translate'&&row.method==='POST'&&row.body==='q=A+%26+B'));
});

test('standalone reader honors numeric and HTTP-date Retry-After and preserves safe final metadata',async t=>{
 const waits=retryTimers(t),now=Date.parse('2026-12-07T00:00:00Z');
 t.mock.method(Date,'now',()=>now);
 const attempts=new Map();
 const f=await network(t,(req,res)=>{
   const count=(attempts.get(req.url)??0)+1;attempts.set(req.url,count);
   if(count===1||req.url==='/persistent'){
     res.writeHead(429,{'Retry-After':req.url==='/date'?new Date(now+120_000).toUTCString():'12',
       'X-Private-Diagnostic':'must-not-escape'});res.end('must-not-escape');return;
   }
   res.end('available');
 });
 for(const [path,expected] of [['numeric',12_000],['date',120_000]]){
   const start=waits.length;
   assert.equal(Buffer.from((await publicApi.fetchPublicBytes(`https://reading.example/${path}`)).bytes).toString(),'available');
   assert.equal(waits.slice(start).reduce((sum,ms)=>sum+ms,0),expected);
 }
 await assert.rejects(publicApi.fetchPublicBytes('https://reading.example/persistent'),error=>{
   assert.equal(error.httpStatus,429);assert.equal(error.retryAfterMs,12_000);
   assert.deepEqual(error.headers,{'retry-after':'12'});
   assert.doesNotMatch(`${error.stack}${JSON.stringify(error)}`,/must-not-escape/);return true;
 });
 assert.equal(f.requests.length,8);
});

test('standalone reader retries opaque DNS and partial body socket failures before returning any bytes',async t=>{
 const waits=retryTimers(t);let attempts=0;
 const f=await network(t,(_req,res)=>{
   if(++attempts<3){res.writeHead(200,{'Content-Length':'100'});res.write('partial');setImmediate(()=>res.destroy());return;}
   res.end('complete');
 });
 let dnsAttempts=0;
 f.lookup.mock.mockImplementation(async()=>{
   if(++dnsAttempts===1)throw Object.assign(new Error('opaque'),{code:'EAI_AGAIN'});
   return [{address:publicIp,family:4}];
 });
 const value=await publicApi.fetchPublicBytes('https://reading.example/stream');
 assert.equal(Buffer.from(value.bytes).toString(),'complete','discard incomplete buffered bodies');
 assert.equal(f.requests.length,3);assert.equal(dnsAttempts,4);
 assert.deepEqual(waits,[1500,3000,6000]);
});

test('a retried reader rejects newly private DNS before another request and permanent statuses never retry',async t=>{
 const waits=retryTimers(t);
 const f=await network(t,(req,res)=>{
   if(req.url==='/rebind'){
     f.addresses.set('reading.example',[{address:'127.0.0.1',family:4}]);res.writeHead(503);
   }else res.writeHead(Number(req.url.slice(1)));
   res.end();
 });
 await assert.rejects(publicApi.fetchPublicBytes('https://reading.example/rebind'),error=>error.code==='unsafe_address'&&error.terminal);
 assert.equal(f.requests.length,1);assert.deepEqual(waits,[1500]);
 f.addresses.set('reading.example',[{address:publicIp,family:4}]);
 for(const status of [400,401,403,404])await assert.rejects(
   publicApi.fetchPublicBytes(`https://reading.example/${status}`),error=>error.httpStatus===status&&!error.retryable);
 assert.equal(f.requests.length,5);assert.deepEqual(waits,[1500]);
});

test('caller cancellation during backoff preserves its reason and prevents the next DNS or HTTPS request',async t=>{
 const f=await network(t,(_req,res)=>{res.writeHead(503);res.end();});
 const scheduled=Promise.withResolvers(),schedule=globalThis.setTimeout;
 t.mock.method(globalThis,'setTimeout',(callback,milliseconds,...args)=>{
   const timer=schedule(callback,milliseconds,...args);
   if(milliseconds>=1000)scheduled.resolve();return timer;
 });
 const caller=new AbortController(),reason=new Error('caller stopped during retry');
 const pending=publicApi.fetchPublicBytes('https://reading.example/',{signal:caller.signal});
 const rejected=assert.rejects(pending,error=>error===reason);
 await scheduled.promise;caller.abort(reason);await rejected;
 assert.equal(f.requests.length,1);assert.equal(f.lookup.mock.callCount(),1);
});

test('Executor is the sole retry owner around the real public reader, with four reservations and target-safe health',async t=>{
 const innerWaits=retryTimers(t),f=accountedReader(t),failuresBeforeDispatch=[];
 const n=await network(t,(_req,res)=>{
   const count=n.requests.length,records=f.quota.records();
   assert.equal(records.length,count,'reserve a distinct budget entry before every HTTPS request');
   assert.equal(records.filter(row=>row.state==='completed').length,count-1);
   failuresBeforeDispatch.push(JSON.parse(readFileSync(join(f.storage,'search-health.json'),'utf8'))
     .accounts.find(row=>row.providerId==='direct').state.failures);
   res.writeHead(503,{'Retry-After':'12'});res.end();
 });
 await assert.rejects(f.executor.executeRead('direct',{url:'https://reading.example/'},{runId:'run_public_retry'}),
   error=>error.httpStatus===503&&error.retryAfterMs===12_000);
 assert.equal(n.requests.length,4,'the nested helper must not multiply four attempts into sixteen');
 assert.deepEqual(innerWaits,[],'Executor owns every retry wait');
 assert.deepEqual(f.waits,[12_000,12_000,12_000]);
 assert.equal(f.quota.records().length,4);
 assert.ok(f.quota.records().every(row=>row.state==='completed'&&row.runId==='run_public_retry'));
 assert.equal(f.quota.snapshot('direct',f.settings.quotaGroup,f.settings.budget).estimatedUsed,4);
 assert.deepEqual(failuresBeforeDispatch,[0,0,0,0],'target failures must not poison provider health');
 assert.equal(f.events.filter(event=>event.dispatched).length,4);
 assert.notEqual(f.health.providerSnapshot('direct',f.settings).health,'cooldown');
});

test('a local budget stops nested public reads before an unreserved retry can reach HTTPS',async t=>{
 const innerWaits=retryTimers(t),f=accountedReader(t,2);
 const n=await network(t,(_req,res)=>{res.writeHead(503);res.end();});
 await assert.rejects(f.executor.executeRead('direct',{url:'https://reading.example/'}),{code:'search_local_budget_exhausted'});
 assert.equal(n.requests.length,2);assert.equal(f.quota.records().length,2);
 assert.deepEqual(innerWaits,[]);
 assert.equal(f.quota.snapshot('direct',f.settings.quotaGroup,f.settings.budget).estimatedUsed,2);
});
