import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { parseClaudeOutput } from '../../packages/agents/src/cli-agent-runner.ts';
import { sanitizeTokenUsage, validTokenUsage } from '../../packages/core/src/agent-token-usage.ts';
import { InboxStore, type LocalThread } from '../../packages/core/src/chat-inbox-store.ts';
import { AuthorizedSavingsService } from '../../packages/core/src/authorized-savings-service.ts';
import { compactRepetitions, contextPolicy, measureContext } from '../../packages/core/src/context-efficiency.ts';
import { selectChatContext } from '../../packages/core/src/chat-context-selection.ts';
import { workerChatCompletion } from '../../packages/core/src/api-worker-client.ts';
import type { ChatWorkTurn } from '../../packages/core/src/chat-work-service.ts';

const line = 'Operaciones recibidas por la mañana y por la tarde. '.repeat(4);
const record = [line, line, line, 'Cierre con 21 unidades.', line, ''].join('\n');
const grant = {projectId:'p', techniqueId:'prompt-deduplication' as const};

test('Eficiencia · la revocación durante una espera impide la segunda llamada del transporte simulado', async () => {
  let calls = 0;
  const opts = {
    baseUrl:'https://example.invalid/v1',apiKey:'ejemplo-de-prueba',retryBaseMs:0,
    verifySource() { if (calls) throw new Error('Permiso retirado'); },
    async fetchImpl() { calls++; return new Response('',{status:429}); },
  };
  await assert.rejects(workerChatCompletion({model:'ejemplo',messages:[{role:'user',content:'Dato'}]},opts),/Permiso retirado/);
  assert.equal(calls,1);
});

test('Eficiencia · líneas exactas, multiplicidad, UTF-8, sin ganancia y saltos inalterados', () => {
  for (const eol of ['\r\n','\n']) {
    const original = record.replaceAll('\n',eol);
    const slim = compactRepetitions(original);
    assert.equal(slim, [line, '⟦ARCONTE repetir la línea anterior 2 veces más⟧', 'Cierre con 21 unidades.', line, ''].join(eol));
    assert.equal(compactRepetitions(slim),slim);
  }
  for (const original of ['x\nx',line+'\n'+line+' ',record+'⟦ARCONTE ',record+'\r\n']) {
    assert.equal(compactRepetitions(original),original);
  }
});

test('Eficiencia · permiso por proyecto, topes, formatos estructurados y revocación antes del envío', async t => {
  const root = mkdtempSync(join(tmpdir(),'eficiencia-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const savings = new AuthorizedSavingsService(root);
  assert.equal(contextPolicy(savings,'p').compact(record),record);
  const trim = { projectId:'p', techniqueId:'context-window-trim' as const, maxContextTrimRatio:0.25 };
  await savings.grantAuthorization(trim);
  const text = contextPolicy(savings,'p').compact(record);
  assert.ok(Buffer.byteLength(text) >= Buffer.byteLength(record)*0.75);
  assert.ok(text.includes('igual a la línea original 1'));
  assert.equal(text.split('⟦ARCONTE').length,2);
  await savings.grantAuthorization(grant);
  assert.equal(contextPolicy(savings,'p').compact(record), text);
  await savings.revokeAuthorization(trim);
  await savings.grantAuthorization(grant);
  assert.equal(contextPolicy(savings,'q').compact(record),record);
  const policy = contextPolicy(savings,'p');
  for (const path of ['ejemplo.ts','datos.csv','prueba.json']) assert.equal(policy.document(path, record), record);
  assert.equal(policy.document('resumen.md',record), compactRepetitions(record));
  policy.verify();
  await new AuthorizedSavingsService(root).revokeAuthorization(grant);
  assert.throws(policy.verify);
});

test('Eficiencia · chat sin proyecto reduce solo respuestas idénticas del mismo hilo y no lee memoria de proyectos', async () => {
  const row = { client:'codex',text:'Revisión',output:record };
  const turn: ChatWorkTurn = { project:{id:'temporary',name:'Libre',root:tmpdir()},
    item:{agent:'codex',instruction:record,id:'1',model:'m',status:'waiting',actions:[]},
    prompt: record, context:JSON.stringify({conversation:[row,row,{...row,client:'claude'}]}),
    verify(){},async ready(){},sending(){assert.fail()},signal:new AbortController().signal };
  const picked = await selectChatContext({ memory(){assert.fail()},savings:{contextPermissions(){assert.fail()}} },turn,true);
  assert.equal(picked.prompt,record);
  assert.equal(picked.memories,0);
  const history = JSON.parse(picked.context).conversation;
  assert.equal(history.length,2);
  assert.equal(history[0].repetitions,2);
  assert.equal(history[1].client,'claude');
  assert.equal(history[0].output,compactRepetitions(record));
});

test('Eficiencia · caché disjunta de Claude e incluida en Codex, medición ausente o incoherente queda sin dato', () => {
  const counters = { inputTokens:100, outputTokens:25, cachedInputTokens:60, totalTokens:125, usageKey:'private' };
  const codex = measureContext('Á','a',1,'codex',counters);
  const claude = measureContext('Á','a',1,'claude-code',{...counters,inputTokens:40});
  assert.deepEqual(codex,claude);
  assert.deepEqual(codex,{inputTokens:100,outputTokens:25,totalTokens:125,cachedTokens:60,beforeBytes:2,afterBytes:1,memories:1});
  assert.equal(measureContext('a','b',0,'codex').totalTokens,null);
  assert.equal(measureContext('a','b',0,'claude-code',counters).totalTokens,null);
  assert.equal(measureContext('a','b',0,'codex',{...counters,cachedInputTokens:101}).totalTokens,null);
});

test('Eficiencia · Claude distingue creación de lectura sin sumar dos veces ni inventar aciertos', () => {
  const result = (usage: object) => parseClaudeOutput(JSON.stringify({type:'result', result:'OK', usage}), '', 0).tokenUsage!;
  const usage = result({input_tokens:2, output_tokens:589, cache_read_input_tokens:2013, cache_creation_input_tokens:400});
  assert.equal(usage.cachedInputTokens,2413);
  assert.equal(usage.totalTokens,3004);
  assert.ok(validTokenUsage(usage));
  assert.deepEqual(sanitizeTokenUsage(usage,'turn'),{...usage,usageKey:'turn'});
  const metrics = measureContext('a','b',0,'claude-code',usage);
  assert.deepEqual(metrics,{beforeBytes:1,afterBytes:1,memories:0,inputTokens:2415,outputTokens:589,
    totalTokens:3004,cachedTokens:2413,cacheReadTokens:2013,cacheCreationTokens:400});
  const camel = result({inputTokens:2,outputTokens:1,cacheReadInputTokens:0,cacheCreationInputTokens:10});
  assert.equal(camel.cacheReadTokens,0);
  assert.equal(camel.cacheCreationTokens,10);
  assert.equal(camel.totalTokens,13);
  const partial = result({inputTokens:2,outputTokens:1,cacheReadInputTokens:8});
  assert.equal(partial.cacheReadTokens,8);
  assert.ok(!('cacheCreationTokens' in partial));
  const aggregate = result({inputTokens:2,outputTokens:1,cachedInputTokens:8});
  assert.equal(aggregate.cachedInputTokens,8);
  assert.ok(!('cacheReadTokens' in aggregate));
  assert.ok(!('cacheCreationTokens' in aggregate));
  assert.ok(!('cacheReadTokens' in measureContext('a','b',0,'codex',{...usage,inputTokens:2415})));
  for (const cacheReadTokens of [-1, 2012, 2414, Number.MAX_SAFE_INTEGER+1, 1.5]) {
    const corrupt = {...usage,cacheReadTokens};
    assert.equal(validTokenUsage(corrupt),false);
    assert.equal(measureContext('a','b',0,'claude-code',corrupt).totalTokens,null);
    assert.equal(sanitizeTokenUsage(corrupt,'turn')?.cacheReadTokens,undefined);
  }
});

test('Eficiencia · el historial admite el agregado anterior y valida el desglose de los turnos nuevos', t => {
  const root = mkdtempSync(join(tmpdir(),'cache-inbox-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const cipher = {isAvailable:()=>true,encrypt:(text:string)=>Buffer.from(text),decrypt:(blob:Buffer)=>blob.toString()};
  const now = new Date().toISOString();
  const metrics = {beforeBytes:1,afterBytes:1,memories:0,inputTokens:21,outputTokens:3,totalTokens:24,cachedTokens:18};
  const turn = {dispatchId:randomUUID(),client:'claude' as const,text:'Hola',output:'Bien',createdAt:now,status:'completed' as const};
  const thread: LocalThread = {id:randomUUID(),title:'Chat',projectId:null,projectSeal:null,contextStart:0,updatedAt:now,
    turns:[{...turn,efficiency:metrics},{...turn,dispatchId:randomUUID(),efficiency:{...metrics,cacheReadTokens:0,cacheCreationTokens:18}}]};
  const store = new InboxStore(root,cipher);
  store.put(thread);
  assert.deepEqual(new InboxStore(root,cipher).read(),[thread]);
  for (const invalid of [{cacheReadTokens:19},{cacheReadTokens:2,cacheCreationTokens:15},{cacheReadTokens:3,other:15}]) {
    assert.throws(()=>store.put({...thread,turns:[{...turn,efficiency:{...metrics,...invalid}}]}));
  }
  assert.throws(()=>store.put({...thread,turns:[{...turn,client:'codex',efficiency:{...metrics,cacheReadTokens:18}}]}));
  assert.deepEqual(new InboxStore(root,cipher).read(),[thread]);
});
