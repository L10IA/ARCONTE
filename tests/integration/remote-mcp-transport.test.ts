import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import {
  RemoteMcpTransport, normalizeEndpoint, validateRemoteArguments, type RemoteTool,
} from '../../packages/core/src/remote-mcp-transport.ts';

const endpoint = 'https://tools.example.org/mcp';
const pin = '93.184.216.34';
const approved: RemoteTool = {
  server:{name:'demo',version:'1',protocol:'2025-06-18'},
  name: 'lookup', description: 'Consultar un título.',
  inputSchema: {
    type:'object', properties:{
      title:{type:'string', minLength:2, maxLength:32},
      limit:{type:'integer', minimum:1, maximum:3},
      exact:{type:'boolean'}, edition:{type:'string',enum:['A','B']},
    }, required:['title'], additionalProperties:false,
  },
};
const tool = {...approved, annotations:{readOnlyHint:true, destructiveHint:false}};
const args = {title:'Sol',limit:2,exact:true,edition:'B'};

type Request = { method: string; params?: { arguments?: Record<string, unknown> }; id?: number };
type Packet = { statusCode: number; headers: Record<string, string>; body: string[] };
type Rewrite = (method: string, packet: Packet) => void;
function server(options: { addresses?:string[]; tools?:unknown[]; patch?: Rewrite } = {}) {
  const requests: { body:Request; options:RequestOptions; target:string }[] = [];
  const resolutions: string[] = [];
  const transport = new RemoteMcpTransport({
    resolve4: async host => { resolutions.push(host); return options.addresses ?? [pin]; },
    request(url, opts, done) {
      const stream = Object.assign(new EventEmitter(),{
        destroy() {},
        end(body?:string) {
          const item = (body ? JSON.parse(body) : {method:'DELETE'}) as Request;
          requests.push({body:item,options:opts,target:url.href});
          const result = item.method === 'initialize'
            ? { protocolVersion:'2025-06-18', serverInfo:{name:'demo',version:'1'}, capabilities:{tools:{}} }
            : item.method === 'tools/list' ? {tools: options.tools ?? [tool]}
            : {content:[{type:'text',text:'Sol'}]};
          const reply:Packet = item.id===undefined ? {statusCode:202,headers:{},body:[]} : {
            statusCode:200,
            headers:{'content-type':'application/json; charset=utf-8'},
            body:[JSON.stringify({jsonrpc:'2.0',id:item.id,result})],
          };
          if (item.method==='initialize') reply.headers['mcp-session-id']='fixture-1';
          options.patch?.(item.method, reply);
          const response = Object.assign(Readable.from(reply.body.map(s=>Buffer.from(s))), {
            headers:reply.headers, statusCode:reply.statusCode,
          });
          queueMicrotask(()=>done(response as unknown as IncomingMessage));
        },
      });
      return stream as unknown as ClientRequest;
    },
  });
  return {transport, requests, resolutions, methods:()=>requests.map(r=>r.body.method)};
}

test('MCP remoto · solo dominios HTTPS públicos sin credenciales ni normalización ambigua',async()=>{
  assert.equal(normalizeEndpoint('HTTPS://TOOLS.EXAMPLE.ORG:443/mcp'),endpoint);
  const {transport,resolutions}=server();
  for(const value of [
    'http://tools.example.org','https://127.0.0.1/', 'https://127.1/', 'https://[::1]/',
    'https://localhost', 'https://name.local/mcp','https://tools.example.org:444/mcp',
    'https://someone'+'@tools.example.org/mcp',endpoint+'?x=1',endpoint+'#x',endpoint+'/../foo',
    endpoint+'%2fnext',endpoint+'//next',endpoint+'\\next', endpoint+'/'+'x'.repeat(40),
  ]) await assert.rejects(transport.list(value));
  assert.deepEqual(resolutions,[]);
});

test('MCP remoto · una dirección no pública entre las respuestas impide incluso initialize',async()=>{
  for(const ip of ['127.0.0.1','0.0.0.0','10.0.0.1','169.254.169.254','192.168.1.2',
      '172.16.1.1','168.63.129.16','224.0.0.1','203.0.113.1','::1','no-es-una-IP']) {
    const { transport, requests }=server({addresses:[pin,ip]});
    await assert.rejects(transport.call(endpoint,approved,args));
    assert.equal(requests.length,0);
  }
});

test('MCP remoto · red fijada, versión negociada, cierre y una única llamada por permiso',async()=>{
  const {transport,requests,resolutions,methods}=server();
  assert.deepEqual(await transport.list(endpoint),[approved]);
  assert.equal(await transport.call(endpoint,approved,args),'Sol');
  assert.deepEqual(resolutions,['tools.example.org','tools.example.org']);
  const sequence=['initialize','notifications/initialized','tools/list'];
  assert.deepEqual(methods(),[...sequence,'DELETE',...sequence,'tools/call','DELETE']);
  for(const {body,options,target} of requests) {
    assert.equal(target,endpoint);
    assert.equal(options.method,body.method==='DELETE'?'DELETE':'POST');
    assert.equal(options.agent,false);
    assert.equal(options.rejectUnauthorized,true);
    assert.equal(options.servername,'tools.example.org');
    assert.equal(options.family,4);
    let address:string|undefined;
    options.lookup!('tools.example.org',{family:4},(_failure,value)=>{address=String(value);});
    assert.equal(address,pin);
    const headers=options.headers as Record<string,string>;
    assert.equal(headers['MCP-Protocol-Version'],body.method==='initialize'?undefined:'2025-06-18');
    assert.equal(headers['MCP-Session-Id'],body.method==='initialize'?undefined:'fixture-1');
    assert.ok(!Object.keys(headers).some(key=>/cookie|authorization/i.test(key)));
    assert.equal(headers.Accept,'application/json, text/event-stream');
    if(body.method==='tools/call') assert.deepEqual(body.params,{name:tool.name,arguments:args});
    else assert.equal(body.params?.arguments,undefined);
  }
});

test('MCP remoto · catálogo filtra herramientas sin garantías mínimas y esquemas complejos',async()=>{
  const {transport}=server({tools:[
    tool, {...tool,name:'unknown',annotations:{}},
    {...tool,name:'change',annotations:{readOnlyHint:false}},
    {...tool,name:'delete',annotations:{readOnlyHint:true,destructiveHint:true}},
    {...tool,name:'complex',inputSchema:{type:'object',properties:{x:{type:'array'}}}},
    {...tool,name:'remote',inputSchema:{type:'object',$ref:'#'}},
    {...tool,name:'private',inputSchema:{type:'object',properties:{password:{type:'string'}}}},
    {...tool,name:'hidden',description:'A\u202eB'},
  ]});
  assert.deepEqual(await transport.list(endpoint),[approved]);
});

test('MCP remoto · identidad y versión del servicio y del protocolo fijadas antes de enviar',async()=>{
  for (const [from,to] of [['"demo"','"distinto"'],['"version":"1"','"version":"2"'],['2025-06-18','2025-11-25']] as const) {
    const {transport,methods}=server({patch(method,res) {
      if (method==='initialize') res.body[0]=res.body[0]!.replace(from,to);
    }});
    await assert.rejects(transport.call(endpoint,approved,args));
    assert.equal(methods().includes('tools/call'),false);
  }
});

test('MCP remoto · esquema o descripción alterados, permisos dudosos y nombres duplicados bloquean el envío',async()=>{
  for(const tools of [
    [],[tool,tool],[{...tool,annotations:{readOnlyHint:false}}],[{...tool,description:'Otra operación'}],
    [{...tool,inputSchema:{...approved.inputSchema,required:[]}}],
  ]) {
    const {transport,methods}=server({tools});
    await assert.rejects(transport.call(endpoint,approved,args));
    assert.equal(methods().includes('tools/call'),false);
    assert.equal(methods().at(-1),'DELETE');
  }
});

test('MCP remoto · rechaza datos privados, campos extra y tipos inválidos sin resolver el dominio',async()=>{
  assert.deepEqual(validateRemoteArguments(approved,args),args);
  const {transport,resolutions}=server();
  for(const value of [{},{...args,title:'x'},{...args,title:'z'.repeat(33)},{...args,extra:3},
      {...args,edition:'C'},{...args,exact:1},{...args,limit:1.5},{...args,limit:4},
      {...args,title:'x\u0000y'}, {...args,title:['demo','example.invalid'].join('@')}]) {
    await assert.rejects(transport.call(endpoint,approved,value));
  }
  assert.deepEqual(resolutions,[]);
});

test('MCP remoto · cierre sin sesión, SSE fragmentado y notificaciones de progreso sin invocar clientes',async()=>{
  const {transport,methods}=server({patch(method,response){
    delete response.headers['mcp-session-id'];
    if(method!=='tools/call') return;
    response.headers['content-type']='text/event-stream';
    response.body=[': ping\r','\nid: 1\ndata: \n\n',
      'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n',
      'event: message\r\nda','ta: '+response.body[0]+'\r','\n\r','\n'];
  }});
  assert.equal(await transport.call(endpoint,approved,args),'Sol');
  assert.equal(methods().includes('DELETE'),false);
});

test('MCP remoto · corta redirecciones, error RPC, renegociación, respuestas grandes y contenido activo',async()=>{
  const cases:Rewrite[]=[
    (m,res)=>{if(m==='tools/list'){res.statusCode=307;res.headers.location='https://another.example.org/';}},
    (m,res)=>{if(m==='initialize') res.headers['mcp-session-id']='not valid';},
    (m,res)=>{if(m==='notifications/initialized') res.statusCode=200;},
    (m,res)=>{if(m==='tools/list') res.headers['mcp-session-id']='replacement';},
    (m,res)=>{if(m==='tools/list') res.headers['content-type']='text/html';},
    (m,res)=>{if(m==='tools/list') res.body=['z'.repeat(256*1024+1)];},
    (m,res)=>{if(m==='tools/list') res.body=['{"jsonrpc":"2.0","id":2,"error":{"message":"internal-123"}}'];},
    (m,res)=>{if(m==='tools/list') res.body=['{"jsonrpc":"2.0","id":1,"result":{}}'];},
    (m,res)=>{if(m==='tools/call') res.body=['{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"image"}]}}'];},
    (m,res)=>{if(m==='tools/call') {res.headers['content-type']='text/event-stream';res.body=[
      'data: {"jsonrpc":"2.0","id":4,"method":"sampling/createMessage"}\n\n','data: '+res.body[0]+'\n\n'];}},
  ];
  for(const patch of cases) {
    const {transport,requests,methods}=server({patch});
    await assert.rejects(transport.call(endpoint,approved,args),err=>err instanceof Error && !err.message.includes('internal-123'));
    assert.ok(requests.every(r=>r.target===endpoint));
    assert.ok(methods().filter(m=>m==='tools/call').length<=1);
  }
});

test('MCP remoto · abortar o revocar tras tools/list cancela antes de transmitir los argumentos',async()=>{
  for (const reason of ['abort','revoked']) {
    const controller=new AbortController();
    let valid=true;
    const {transport,methods}=server({patch(method) {
      if (method==='tools/list') { if(reason==='abort')controller.abort(); else valid=false; }
    }});
    await assert.rejects(transport.call(endpoint,approved,args,controller.signal,()=>{if(!valid)throw Error();}));
    assert.equal(methods().includes('tools/call'),false);
  }
});
