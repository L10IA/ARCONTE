import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {isIPv4} from 'node:net';
import {freeHTML,freeScriptHash} from './lienzo-11-free-export.ts';
import type {FreeDoc} from './lienzo-11-free.ts';

export type Network11={address:string;prefix:number};
export type PreviewStatus11={active:boolean;remaining:number;opened:boolean;reported:boolean;online:boolean};
export const duration11=300_000;
function ipv4(ip:string){return ip.split('.').reduce((n,v)=>n*256+Number(v),0);}
export function private11(network:Network11){
  return isIPv4(network.address)&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(network.address)
    &&Number.isInteger(network.prefix)&&network.prefix>=16&&network.prefix<=30;
}
export function sameNetwork11(network:Network11,other:string){
  if(network.address==='127.0.0.1')return other===network.address;
  return private11(network)&&isIPv4(other)&&
    ipv4(network.address)>>>(32-network.prefix)===ipv4(other)>>>(32-network.prefix);
}

// The public page contains neither the design nor the fragment credential.
// The child frame inherits a restrictive policy and has its own opaque origin.
const viewer=String.raw`(()=>{
  const token=location.hash.slice(1);
  history.replaceState(null,'','/');
  const state=document.querySelector('p'),test=document.querySelector('button');
  const frame=document.querySelector('iframe');
  let ended=false,checking=false,confirmed=false,expires=0,last=Date.now();
  function stop(){
    if(ended)return;
    ended=true;frame.remove();test.remove();state.textContent='Vista cerrada. Pide un QR nuevo en LIENZO.';
    clearInterval(monitor);
  }
  const monitor=setInterval(()=>{
    if(ended)return;
    if(Date.now()-last>5500||expires&&Date.now()>=expires)return stop();
    if(!checking&&expires)void run('/pulse');
  },1500);
  async function run(path){
    if(ended)return;
    const control=new AbortController(),timeout=setTimeout(()=>control.abort(),4200);
    checking=true;
    try{
      const response=await fetch(path,{method:'POST',headers:{'X-Lienzo':token},
        credentials:'omit',cache:'no-store',redirect:'error',signal:control.signal});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(ended)return;
      last=Date.now();expires=last+data.remaining;
      if(path==='/view'){
        frame.srcdoc=data.html;frame.hidden=false;test.hidden=false;
      }
      if(path==='/tested'){confirmed=true;test.hidden=true;}
      state.textContent=confirmed?'Prueba comunicada al editor.':'Solo datos ficticios · '+Math.ceil(data.remaining/1000)+' s';
    }catch{stop();}finally{checking=false;clearTimeout(timeout);}
  }
  test.onclick=()=>void run('/tested');
  window.addEventListener('pagehide',stop);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){frame.style.visibility='hidden';return;}
    if(!ended)void run('/pulse').then(()=>{if(!ended)frame.style.visibility='visible';});
  });
  if(!/^[a-zA-Z0-9_-]{32}$/.test(token))stop();else void run('/view');
})();`;
const policy="default-src 'none'; connect-src 'self'; frame-src 'self'; img-src data:; object-src 'none'; "+
  "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; script-src 'sha256-"+
  createHash('sha256').update(viewer).digest('base64')+"' 'sha256-"+freeScriptHash+"'";
const shell='<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
  '<title>LIENZO · Prueba privada</title><style>*{box-sizing:border-box}body{background:#14191f;color:#f2f7fb;font:14px system-ui;margin:0;display:flex;flex-direction:column;height:100vh;height:100dvh}'+
  'header{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 10px}p{margin:0}button{border:0;border-radius:8px;padding:10px;background:#9acaff;color:#132239;font-weight:bold;min-height:44px}'+
  'iframe{width:100%;border:0;flex:1;min-height:0;background:white}</style><header><p role="status">Verificando acceso…</p>'+
  '<button hidden>Avisar que ya probé</button></header><iframe hidden title="Prototipo de prueba" sandbox="allow-scripts"></iframe>'+
  '<script>'+viewer+'</script></html>';

export async function openPreview11(doc:FreeDoc,network:Network11,ttl=duration11){
  if((!private11(network)&&network.address!=='127.0.0.1')||!Number.isSafeInteger(ttl)||ttl<1||ttl>duration11)
    throw Error('Elige una red local privada.');
  const html=freeHTML(doc);
  if(Buffer.byteLength(html)>16*1024*1024)throw Error('El prototipo es demasiado grande para esta vista.');
  const key=randomBytes(24).toString('base64url');
  const start=Date.now(),elapsed=performance.now();
  let closed=false,host='',seen=0,reported=false;
  const remaining=()=>closed?0:Math.max(0,Math.floor(ttl-Math.max(Date.now()-start,performance.now()-elapsed)));
  const status=():PreviewStatus11=>{
    const left=remaining();
    return {active:left>0,remaining:left,opened:!!seen,reported,online:!!left&&!!seen&&Date.now()-seen<5500};
  };
  const server=createServer({maxHeaderSize:4096,requestTimeout:5000,headersTimeout:4000},(req,res)=>{
    res.setHeader('Cache-Control','no-store, private, max-age=0');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',policy);
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Connection','close');
    const deny=()=>{res.writeHead(404);res.end();};
    if(!remaining()||!host||req.headers.host!==host||!sameNetwork11(network,req.socket.remoteAddress??'')||
      req.headers['transfer-encoding']||Number(req.headers['content-length']??0)!==0)return deny();
    if(req.method==='GET'&&req.url==='/'){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(shell);return;
    }
    const auth=req.headers['x-lienzo'];
    if(req.method!=='POST'||!['/view','/pulse','/tested'].includes(req.url??'')||
      req.headers.origin!=='http://'+host||typeof auth!=='string'||!/^[a-zA-Z0-9_-]{32}$/.test(auth)||
      !timingSafeEqual(Buffer.from(auth),Buffer.from(key))||(!seen&&req.url!=='/view'))return deny();
    seen=Date.now();
    if(req.url==='/tested')reported=true;
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({remaining:remaining(),html:req.url==='/view'?html:undefined}));
  });
  server.maxConnections=12;
  server.setTimeout(6000,s=>s.destroy());
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);
    server.listen({host:network.address,port:0,exclusive:true},()=>{server.removeListener('error',reject);resolve();});
  });
  const bound=server.address();
  if(!bound||typeof bound==='string'){server.close();throw Error('No se pudo iniciar la vista local.');}
  host=network.address+':'+bound.port;
  const timer=setTimeout(revoke,remaining());
  function revoke(){
    if(closed)return;
    closed=true;clearTimeout(timer);server.close();server.closeAllConnections();
  }
  server.on('error',revoke);
  return {url:'http://'+host+'/#'+key,status,revoke};
}
