import {execFile} from 'node:child_process';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseUnited,type StudioSource} from '../../../../../packages/core/src/lienzo-11-document.ts';
import {qrImage11} from '../../../../../packages/core/src/lienzo-11-qr.ts';
import {openPreview11,private11,type Network11,type PreviewStatus11} from '../../../../../packages/core/src/lienzo-11-preview.ts';

type Wifi=Network11&{index:number;profile:string};
type Access=Awaited<ReturnType<typeof openPreview11>>;

// Read only the physical private WLAN interfaces. No discovery of other devices.
// Arguments are static and never contain user-controlled content.
const inspect=String.raw`
$ErrorActionPreference='Stop'
$profiles=@(Get-NetConnectionProfile | Where-Object NetworkCategory -eq Private)
$ids=@($profiles.InterfaceIndex)
$wifi=@(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' -and $_.InterfaceType -eq 71 -and $ids -contains $_.InterfaceIndex })
$rows=@(foreach($i in $wifi) {
  $profileId=($profiles | Where-Object InterfaceIndex -eq $i.InterfaceIndex | Select-Object -First 1).InstanceID
  foreach($ip in (Get-NetIPAddress -InterfaceIndex $i.InterfaceIndex -AddressFamily IPv4 -AddressState Preferred)){
    [pscustomobject]@{address=$ip.IPAddress;prefix=[int]$ip.PrefixLength;index=[int]$i.InterfaceIndex;profile=([guid]$profileId).ToString()}
  }
})
ConvertTo-Json -InputObject $rows -Compress`;
async function query(script:string){
  if(process.platform!=='win32'||!process.env.SystemRoot)return '';
  const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const result=await new Promise<string>((resolve,reject)=>{
    execFile(exe,['-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,timeout:30000,maxBuffer:65536,encoding:'utf8'},(e,out)=>e?reject(e):resolve(out));
  });
  return result.trim();
}
export async function privateWifi11():Promise<Wifi[]>{
  const entries=JSON.parse(await query(inspect));
  if(!Array.isArray(entries))return [];
  const current=Object.values(networkInterfaces()).flat();
  return entries.filter((v:Wifi)=>v&&typeof v.profile==='string'&&v.profile.length===36&&Number.isSafeInteger(v.index)&&private11(v)&&current.some(n=>
    n?.family==='IPv4'&&!n.internal&&n.address===v.address&&n.cidr===v.address+'/'+v.prefix));
}

export function deviceBridge11(source:StudioSource,laboratory:boolean){
  const options=new Map<string,Wifi>();
  let active:Access|undefined,epoch=0,monitor:ReturnType<typeof setInterval>|undefined;
  const available=async()=>laboratory?[{address:'127.0.0.1',prefix:32,index:0,profile:'local'}]:privateWifi11();
  function revokeQR(){
    epoch++;
    clearInterval(monitor);monitor=undefined;
    active?.revoke();active=undefined;
  }
  const matches=async(net:Wifi)=>{
    if(laboratory)return net.address==='127.0.0.1';
    if(!Number.isSafeInteger(net.index)||net.index<1||!private11(net))return false;
    const present=Object.values(networkInterfaces()).flat().some(n=>n?.address===net.address&&n.cidr===net.address+'/'+net.prefix);
    if(!present)return false;
    // Use only the verified numeric Windows interface index. Do not repeat
    // the slow adapter inventory on each check of an active session.
    const id=await query("$p=Get-NetConnectionProfile -InterfaceIndex "+net.index+
      " -ErrorAction Stop; if($p.NetworkCategory -eq 'Private'){([guid]$p.InstanceID).ToString()}");
    return id===net.profile;
  };
  return {
    async networks(){
      const entries=await available();
      options.clear();
      return entries.map(net=>{
        const id=randomUUID();
        options.set(id,net);
        return {id,label:laboratory?'Prueba local en este equipo':'Wi-Fi privada · '+net.address};
      });
    },
    async shareQR(id:string,raw:string,consent:boolean){
      const net=options.get(id);
      if(!net||consent!==true||typeof raw!=='string'||raw.length>16777216)throw Error('Elige una red y confirma el envío de esta vista.');
      options.clear();revokeQR();
      const request=epoch;
      const {doc}=parseUnited(raw,source);
      if(!await matches(net)||request!==epoch)throw Error('La red cambió. Vuelve a elegir el destino.');
      const next=await openPreview11(doc,net);
      if(request!==epoch){next.revoke();throw Error('Se canceló la vista.');}
      active=next;
      let checking=false;
      monitor=setInterval(async()=>{
        if(!next.status().active){if(request===epoch)revokeQR();return;}
        if(checking)return;
        checking=true;
        const ok=await matches(net).catch(()=>false);
        checking=false;
        if(request===epoch&&!ok)revokeQR();
      },15000);
      try{return {image:qrImage11(next.url),state:next.status()};}
      catch(error){revokeQR();throw error;}
    },
    qrStatus():PreviewStatus11|null{return active?.status()??null;},
    revokeQR
  };
}
