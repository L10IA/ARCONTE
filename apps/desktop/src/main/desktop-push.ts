import { BrowserWindow, screen, powerMonitor, type Session } from 'electron';
import { notificationDefaults, type NotificationPreferences } from '../../../../packages/contracts/src/preferences.ts';
import type { LanguageCode } from '../../../../packages/contracts/src/language.ts';
import type { AgentEvent } from '../../../../packages/contracts/src/event.ts';
import { inspectLocalUpdate } from '../../../../packages/core/src/local-update-notice.ts';
import { UPDATE_NOTICE_KEYS } from '../../../../packages/core/src/update-channel.ts';
import { barActivity, type BarActivity } from './governance/bar-activity.ts';
import { barBounds, barTheme } from './bar-surface.ts';
import { barAddress } from './bar-page.ts';
import { activityPreview, previewTest, previewVersion, renderPush, type PushContent } from './push-page.ts';

type Item={key:string; content:PushContent; valid:()=>boolean; open:()=>void};

// A bounded, in-memory queue. No grant, task text, filesystem path, or user
// identity in a notification. It cannot execute a provider or approve an action.
export class DesktopPush {
  private settings:NotificationPreferences={...notificationDefaults};
  private queue:Item[]=[];
  private active?:{item:Item;win:BrowserWindow};
  private paused=false;
  private locked=false;
  private poll?:ReturnType<typeof setInterval>;
  private lastVersion='';
  private seen=new Map<string,number>();
  private lock=()=>{this.locked=true;this.flush();this.onLock();};
  private unlock=()=>{this.locked=false;this.updates();};
  private listening=false;
  constructor(
    private owner:()=>BrowserWindow|null,private lang:LanguageCode,
    private dataRoot:string, private version:string,private isolated:()=>Session,
    private configure:()=>void,private tasks:()=>void, private follow:(id:string)=>void,
    private onLock:()=>void,private managed:()=>boolean,
  ) {}
  get enabled(){return this.settings.enabled;}
  get permissions(){return this.enabled && this.settings.permission && !this.locked && this.managed();}
  private allowed(item:Item) {
    return this.enabled && !this.locked && (item.content.kind==='test'||(this.settings[item.content.kind] && this.managed())) && item.valid();
  }
  private flush() {
    this.queue=[];
    const win=this.active?.win;
    this.active=undefined;
    if(win&&!win.isDestroyed()) win.destroy();
  }
  configurePrefs(next:NotificationPreferences) {
    this.settings={...next};
    clearInterval(this.poll);
    this.poll=undefined;
    if(!this.listening) {
      this.listening=true;
      powerMonitor.on('lock-screen',this.lock);
      powerMonitor.on('unlock-screen',this.unlock);
    }
    if(!this.enabled) { this.flush(); this.seen.clear(); this.lastVersion=''; return; }
    this.prune();
    if(next.update) {
      this.updates();
      if(UPDATE_NOTICE_KEYS.length) {
        this.poll=setInterval(()=>this.updates(),3600_000);
        this.poll.unref();
      }
    } else this.lastVersion='';
  }
  dispose(){
    this.configurePrefs({...notificationDefaults});
    if(this.listening) {
      powerMonitor.removeListener('lock-screen',this.lock);
      powerMonitor.removeListener('unlock-screen',this.unlock);
      this.listening=false;
    }
  }
  clear(){this.flush();}
  get availableVersion():string|undefined {
    if (!this.enabled || !this.settings.update || !UPDATE_NOTICE_KEYS.length) return;
    const result=inspectLocalUpdate({dataRoot:this.dataRoot,currentVersion:this.version,pinnedPublicKeys:UPDATE_NOTICE_KEYS});
    if(result.status==='available') return result.version;
  }
  private updates() {
    this.prune();
    const version=this.availableVersion;
    if(!version || this.locked || version===this.lastVersion) return;
    this.enqueue({key:'update',content:previewVersion(version),valid:()=>this.availableVersion===version,open:this.configure});
  }
  suspend(block:boolean) {
    this.paused=block;
    if(block && this.active) {
      const {win,item}=this.active;
      this.active=undefined;
      if(item.content.kind!=='test') this.queue.unshift(item);
      if(!win.isDestroyed()) win.destroy();
    }
    if(!block) this.pump();
  }
  private prune(){
    this.queue=this.queue.filter(item=>this.allowed(item));
    if(this.active && !this.allowed(this.active.item)) {
      const {win}=this.active;
      this.active=undefined;
      if(!win.isDestroyed()) win.destroy();
      this.pump();
    }
  }
  activity(row:BarActivity|null){
    if(!this.enabled) return;
    this.prune();
    if(!row || row.status==='running') return;
    const id=row.id;
    this.enqueue({key:id,content:activityPreview(row.agent,row.status),
      valid:()=>barActivity.list().some(item=>item.id===id),open:()=>this.follow(id)});
  }
  event(event:AgentEvent){
    if(!this.enabled || event.type!=='run.status'||event.runId.startsWith('desktop:')) return;
    const key=event.runId;
    if((this.seen.get(key)??-1)>=event.expectedRevision) return;
    const revision=event.expectedRevision;
    this.seen.set(key,revision);
    if(this.seen.size>100) this.seen.delete(this.seen.keys().next().value!);
    this.prune();
    if(!['succeeded','failed','cancelled','interrupted','waiting-input'].includes(event.status)) return;
    this.enqueue({key,content:activityPreview(undefined,event.status),valid:()=>this.seen.get(key)===revision,open:this.tasks});
  }
  test() {
    if(!this.enabled||this.paused||this.locked||this.active) return false;
    return this.enqueue({key:'test',content:previewTest(),valid:()=>true,open:()=>{}});
  }
  private enqueue(item:Item) {
    if(!this.allowed(item) || this.active?.item.key===item.key || this.queue.some(p=>p.key===item.key)) return false;
    this.queue=[...this.queue.slice(-7),item];
    this.pump();
    return true;
  }
  private pump() {
    if(this.paused || this.active || !this.enabled || this.locked) return;
    const owner=this.owner();
    if(!owner || owner.isDestroyed()) return;
    while(this.queue.length) {
      const item=this.queue.shift()!;
      if(!this.allowed(item)) continue;
      void this.present(item,owner).catch(()=>{ /* A notification must never abort a task. */ });
      break;
    }
  }
  private async present(item:Item,owner:BrowserWindow) {
    const area=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const win=new BrowserWindow({
      ...barBounds(area,408,198), frame:false,show:false,skipTaskbar:true,alwaysOnTop:true,
      resizable:false,minimizable:false,fullscreenable:false,title:'ARCONTE',
      webPreferences:{session:this.isolated(),sandbox:true,contextIsolation:true,nodeIntegration:false,
        nodeIntegrationInSubFrames:false,nodeIntegrationInWorker:false,webviewTag:false,
        allowRunningInsecureContent:false,webSecurity:true,spellcheck:false,devTools:false},
    });
    this.active={item,win};
    const web=win.webContents;
    const close=()=>{if(!win.isDestroyed()) win.destroy();};
    const live=()=>this.active?.win===win && this.owner()===owner && !owner.isDestroyed() &&
      !win.isDestroyed() && !web.isDestroyed() && web.getURL()===barAddress && this.allowed(item);
    let expire:ReturnType<typeof setTimeout>|undefined;
    const finished=Promise.withResolvers<void>();
    win.once('closed',()=>{
      finished.resolve();
      clearTimeout(expire);
      if(this.active?.win===win) this.active=undefined;
      setImmediate(()=>this.pump());
    });
    try {
      win.setMenu(null);
      win.setContentProtection(true);
      win.once('unresponsive',close);
      web.once('render-process-gone',close);
      web.setWindowOpenHandler(()=>({action:'deny'}));
      web.on('will-navigate',e=>e.preventDefault());
      web.on('will-frame-navigate',e=>e.preventDefault());
      web.on('will-redirect',e=>e.preventDefault());
      web.on('will-attach-webview',e=>e.preventDefault());
      expire=setTimeout(close,10_000);
      const theme=await barTheme(owner);
      if(win.isDestroyed()) return;
      await win.loadURL(barAddress);
      if(!live()) return;
      web.once('did-start-navigation',close);
      const ready=web.executeJavaScript(renderPush(item.content,this.lang,theme??'system'));
      win.showInactive();
      if(item.content.kind==='update') this.lastVersion=this.availableVersion??'';
      const arm=()=>{
        clearTimeout(expire);
        expire=setTimeout(close,item.content.kind==='task'?10_000:20_000);
      };
      arm();
      win.on('focus',()=>clearTimeout(expire));
      win.on('blur',arm);
      const choice=await Promise.race([ready,finished.promise]);
      if(!live()||!win.isVisible()||!win.isFocused()) return;
      if(choice==='open') item.open();
      if(choice==='settings') this.configure();
    } finally {close();}
  }
}
