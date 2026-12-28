import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Sealed11} from '../../packages/core/src/lienzo-11-sealed.ts';
import {blankTaste11,decide11,direction11,forget11,inferences11,parseTaste11,tasteBrief11,type Taste11} from '../../packages/core/src/lienzo-11-taste.ts';

const cipher={isAvailable:()=>true,encrypt:(t:string)=>Buffer.from(t).map(b=>b^0x5a) as Buffer,decrypt:(d:Buffer)=>Buffer.from(d.map(b=>b^0x5a)).toString()};
const yes=(t:Taste11,title:string,traits:object,reason='')=>decide11(t,{title,outcome:'accepted',origin:'Prueba',traits,reason});
const no=(t:Taste11,title:string,traits:object,reason='')=>decide11(t,{title,outcome:'rejected',origin:'Prueba',traits,reason});

test('LIENZO 1.1 · una sugerencia nombra sus decisiones y la regla escrita prevalece',()=>{
  let t=yes(blankTaste11(),'Arcilla',{radius:22,color:'#883a23',font:'Georgia'});
  assert.deepEqual(inferences11(t),[],'una sola decisión no basta');
  t=yes(t,'Lavanda',{radius:30,color:'#644696',font:'Verdana'});
  const [only]=inferences11(t);
  assert.equal(inferences11(t).length,1);
  assert.equal(only!.id,'radio:redondas');
  assert.deepEqual(only!.because,t.decisions.map(d=>d.id));
  assert.deepEqual(direction11(t).direction,{voice:'original',radius:24});
  const ruled={...t,direction:{voice:'editorial' as const,radius:0}};
  assert.equal(inferences11(ruled)[0]!.overruled,'Esquinas de 0 px');
  assert.deepEqual(direction11(ruled).direction,{voice:'editorial',radius:0});
  assert.deepEqual(direction11(ruled).notes,['Tono editorial · Regla tuya','Esquinas de 0 px · Regla tuya']);
  assert.deepEqual(inferences11(forget11(t,only!.id)),[]);
  assert.equal(forget11(t,only!.id).decisions.length,2,'olvidar conserva las decisiones');
  assert.deepEqual(inferences11(no(t,'Otra',{radius:20})),[],'un rechazo posterior la retira');
  assert.deepEqual(inferences11({...t,decisions:t.decisions.slice(1)}),[],'borrar la decisión retira lo deducido');
  assert.equal(direction11({...t,remember:false}).direction,undefined);
  assert.equal(yes({...t,remember:false},'No',{}).decisions.length,2);
});

test('LIENZO 1.1 · el encargo lleva reglas y motivos de rechazo, sin fechas ni identificadores',()=>{
  const id=crypto.randomUUID();
  const t=no({...blankTaste11(),rules:[{id,kind:'tone',text:'Trata de usted.',time:1}]},'Azul',{},'Parece\nun banco');
  const brief=tasteBrief11(t);
  assert.deepEqual(brief,['Tono: Trata de usted.','Se rechazó antes: Parece un banco']);
  assert.ok(!brief.join().includes(id));
});

test('LIENZO 1.1 · las preferencias rechazan datos ajenos o fuera de límite',()=>{
  const good=blankTaste11(),rule={id:crypto.randomUUID(),kind:'brand',text:'x',time:1};
  for(const bad of [null,[],{...good,extra:1},{...good,remember:1},{...good,rules:[{...rule,text:''}]},{...good,rules:[{...rule,text:'a\nb'}]},
    {...good,rules:[{...rule,kind:'toString'}]},{...good,rules:[rule,rule]},{...good,direction:{voice:'constructor'}},
    {...good,direction:{voice:'close',color:'red'}},{...good,forgotten:['../x']}])assert.throws(()=>parseTaste11(bad),Error,JSON.stringify(bad));
  assert.deepEqual(parseTaste11({...good,rules:[rule]}).rules,[rule]);
});

test('LIENZO 1.1 · el registro cifrado separa proyectos, detecta ediciones cruzadas y recupera la copia anterior',t=>{
  const roots=[0,1].map(()=>mkdtempSync(join(tmpdir(),'lienzo-11-gusto-')));
  t.after(()=>roots.forEach(r=>rmSync(r,{recursive:true,force:true})));
  const open=(root:string)=>new Sealed11(root,'taste',cipher,parseTaste11,blankTaste11);
  const [a,b]=roots.map(open);
  const rule=(text:string)=>({id:crypto.randomUUID(),kind:'visual' as const,text,time:1});
  const first=a!.write({...blankTaste11(),rules:[rule('Rectas secretas')]},0);
  b!.write({...blankTaste11(),rules:[rule('Redondas')]},0);
  assert.throws(()=>a!.write(blankTaste11(),0),/cambió mientras/);
  const second=a!.update(v=>({...v,rules:[...v.rules,rule('Segunda')]}));
  assert.equal(second.value.rules.length,2);
  assert.equal(open(roots[0]!).read().value.rules.length,2,'sobrevive a cerrar y abrir');
  assert.equal(b!.read().value.rules[0]!.text,'Redondas');
  for(const f of readdirSync(roots[0]!))assert.ok(!readFileSync(join(roots[0]!,f)).includes('Rectas secretas'));
  const db=new DatabaseSync(join(roots[0]!,'lienzo-11.taste.sqlite'));
  db.prepare('UPDATE copies SET data=? WHERE seq=?').run(Buffer.from('roto'),second.revision);db.close();
  assert.equal(a!.read().revision,first.revision);
  const third=a!.write(a!.read().value,first.revision);
  assert.ok(third.revision>second.revision);
  a!.erase();
  assert.deepEqual(a!.read(),{revision:0,value:blankTaste11()});
  assert.equal(b!.read().value.rules.length,1,'borrar un proyecto no toca el otro');
});
