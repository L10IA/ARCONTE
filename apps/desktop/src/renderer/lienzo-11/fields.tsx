import {useState} from 'react';

export function Field({label,value,onApply,num=false,disabled=false}:{label:string;value:string|number;onApply:(value:string)=>void;num?:boolean;disabled?:boolean}){
  const [draft,set]=useState<string>();
  return <label>{label}<input aria-label={label} type={num?'number':'text'} step={num?'any':undefined} disabled={disabled} maxLength={120} value={draft??value}
    onChange={e=>set(e.target.value)} onBlur={()=>{if(draft?.trim()&&draft.trim()!==String(value))onApply(draft.trim().toWellFormed().replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim()||String(value));set(undefined);}}
    onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();if(e.key==='Escape')set(undefined);}}/></label>;
}
export function Tone({label,value,change}:{label:string;value:string;change:(color:string)=>void}){
  return <label className="fs-tone">{label}<span><input type="color" aria-label={label} value={value==='transparent'||!value?'#ffffff':value}
    onChange={e=>change(e.target.value)}/>{value==='transparent'?'Sin fondo':value?value.toUpperCase():'Varios'}</span></label>;
}
export function Slide({label,unit='',value,min,max,change}:{label:string;unit?:string;value:number;min:number;max:number;change:(n:number)=>void}){
  return <label>{label} · {value}{unit}<input type="range" aria-label={label} min={min} max={max} value={value} onChange={e=>change(Number(e.target.value))}/></label>;
}
