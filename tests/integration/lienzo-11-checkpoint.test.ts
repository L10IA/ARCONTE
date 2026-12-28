import test from 'node:test';
import assert from 'node:assert/strict';
import {checkpoint11,flushCheckpoints11} from '../../apps/desktop/src/renderer/lienzo-11/checkpoint.ts';

test('LIENZO 1.1 · al salir espera la copia iniciada por el temporizador sin duplicarla',async()=>{
  let count=0,done=false;
  const delay=Promise.withResolvers<void>();
  const current=checkpoint11(async()=>{count++;await delay.promise;});
  void current();
  const leaving=flushCheckpoints11({current}).then(ok=>{done=true;return ok;});
  await Promise.resolve();
  assert.equal(done,false);
  delay.resolve();
  assert.equal(await leaving,true);
  assert.equal(count,1);
});

test('LIENZO 1.1 · una copia fallida impide salir hasta proteger el cambio más reciente',async()=>{
  const delay=Promise.withResolvers<void>();
  const pending={current:checkpoint11(()=>delay.promise)};
  const leaving=flushCheckpoints11(pending);
  pending.current=checkpoint11(async()=>{throw Error('disco');});
  delay.resolve();
  assert.equal(await leaving,false);
  assert.equal(await flushCheckpoints11(pending),false);
  pending.current=checkpoint11(async()=>{});
  assert.equal(await flushCheckpoints11(pending),true);
});
