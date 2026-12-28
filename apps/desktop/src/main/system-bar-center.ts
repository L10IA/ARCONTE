import { randomUUID } from 'node:crypto';
import { BrowserWindow, screen, session, type Session } from 'electron';
import type { LanguageCode } from '../../../../packages/contracts/src/language.ts';
import { barActivity, type BarActivity } from './governance/bar-activity.ts';
import { barAddress, installPanel, toRow, type BarUpdate, type PanelCommand } from './bar-page.ts';
import { barBounds, barTheme, surfaces, type SurfacePermission } from './bar-surface.ts';
import { markSessionHardened } from './web-security-policy.ts';
import type { BarSignal } from './system-bar-session.ts';
import type { DesktopPush } from './desktop-push.ts';

let cachedSession: Session | undefined;
export function panelSession() {
  if (cachedSession) return cachedSession;
  const isolated = session.fromPartition('arconte-bar-' + randomUUID(), {cache:false});
  isolated.setPermissionRequestHandler((_s,_p,cb)=>cb(false));
  isolated.setPermissionCheckHandler(()=>false);
  isolated.setDevicePermissionHandler(()=>false);
  isolated.on('will-download',event=>event.preventDefault());
  isolated.webRequest.onBeforeRequest((request,done)=>{
    done({cancel:request.resourceType!=='mainFrame' || request.url!==barAddress});
  });
  markSessionHardened(isolated);
  return cachedSession=isolated;
}

const actionable = (row:BarActivity)=>row.status==='question'||row.status==='review';

export class BarCenter {
  private owner?: BrowserWindow;
  private panel?: BrowserWindow;
  private attached=false;
  private ready=false;
  private unsubscribe?:()=>void;
  private permissionSlot?: { agent:string; ref:string; passive:boolean; reveal():void; cancel():void };
  private busy=false;
  private notice: BarUpdate['notice']='';
  private theme: BarUpdate['theme']='system';
  private generation=0;
  private lastSignal='';
  private linked=false;
  private pushes?:DesktopPush;
  canAnchor(){return this.linked || !!this.pushes?.permissions;}
  configure(pushes:DesktopPush) {
    this.pushes=pushes;
    if(!pushes.permissions && (!this.linked || this.permissionSlot?.passive)) this.cancelPermission();
    if(!this.linked && !pushes.enabled) this.disconnect();
    else this.start();
  }
  cancelPermission(){this.permissionSlot?.cancel();}
  lock(){this.cancelPermission();this.closeWindow();}

  constructor(
    private readonly getOwner:()=>BrowserWindow|null,
    private readonly send:(signal:BarSignal)=>void,
    private readonly onChange:()=>void,
    private readonly openDesktop:(row?:BarActivity)=>void,
    private readonly language:LanguageCode,
  ) {}

  private reset=()=>{
    this.pushes?.clear();
    this.generation++;
    this.busy=false;
    this.notice='';
    this.permissionSlot?.cancel();
    this.closeWindow();
    barActivity.clear();
  };
  private detach=()=>{this.linked=false;this.disconnect();};

  connect() {
    this.linked=true;
    this.lastSignal='';
    this.start();
    this.notify(null);
  }
  unlink() {
    this.linked=false;
    this.lock();
    this.lastSignal='';
    if(!this.pushes?.enabled) this.disconnect();
  }
  private start() {
    const owner=this.getOwner();
    if (this.attached || !owner || owner.isDestroyed() || owner.webContents.isDestroyed()) return;
    this.owner=owner;
    this.attached=true;
    surfaces.set(owner,this);
    owner.once('closed',this.detach);
    owner.webContents.on('did-start-navigation',this.reset);
    owner.webContents.on('render-process-gone',this.reset);
    this.unsubscribe=barActivity.subscribe(event=>{
      if (event && this.busy) this.onChange();
      this.notify(event);
      this.pushes?.activity(event);
      this.refresh();
    });
    this.notify(null);
  }

  disconnect() {
    if (!this.attached) return;
    this.attached=false;
    this.unsubscribe?.();
    this.unsubscribe=undefined;
    const owner=this.owner!;
    owner.removeListener('closed',this.detach);
    if (!owner.isDestroyed() && !owner.webContents.isDestroyed()) {
      owner.webContents.removeListener('did-start-navigation',this.reset);
      owner.webContents.removeListener('render-process-gone',this.reset);
    }
    if(surfaces.get(owner)===this) surfaces.delete(owner);
    this.reset();
    this.owner=undefined;
    this.lastSignal='';
  }

  syncTheme(theme: BarUpdate['theme']) {
    this.theme=theme;
    this.refresh();
  }

  private notify(event:BarActivity|null) {
    if (!this.attached || !this.linked) return;
    const rows=barActivity.list();
    const waiting=rows.filter(actionable);
    const slot=this.permissionSlot;
    const item=event ?? waiting[0] ?? rows.find(r=>r.status==='running') ?? rows[0];
    const pending=waiting.length + Number(!!slot);
    const key=[slot?.ref,item?.id,pending].join('|');
    if (!event && this.lastSignal===key) return;
    this.lastSignal=key;
    // Also announce completions while a permission is pending, but keep the
    // primary affordance on the decision that will actually open.
    if (!slot || (event && event.status!=='running'))
      this.send({status:item?.status??'idle',agent:item?.agent??'other',pending,ref:item?.id});
    if (slot) this.send({status:'permission',agent:slot.agent,pending,ref:slot.ref});
  }

  // The signal on the native pipe has no permission ID, text or decision.
  // Only a genuine click inside the original protected review window grants it.
  permission(agent:string,signal:AbortSignal):SurfacePermission {
    const owner=this.owner!;
    const gate=Promise.withResolvers<boolean>();
    let revoked=false;
    let review:BrowserWindow|undefined;
    const reveal=()=>{
      if(revoked || signal.aborted || !this.attached || this.permissionSlot!==slot) return;
      if(review && !review.isDestroyed() && review.isVisible()) review.focus();
      gate.resolve(true);
    };
    const cancel=()=>{
      revoked=true;
      gate.resolve(false);
      if(review && !review.isDestroyed()) review.destroy();
    };
    const wasOpen=!!this.panel?.isVisible();
    const passive=!!this.pushes?.permissions && !owner.isFocused() && !this.panel?.isFocused();
    let requested=false;
    const slot={agent,reveal:()=>{requested=true;reveal();},cancel,ref:randomUUID(),passive};
    const timer=setTimeout(cancel,300_000);
    this.pushes?.suspend(true);
    let decided=false;
    this.permissionSlot=slot;
    owner.once('focus',reveal);
    signal.addEventListener('abort',cancel,{once:true});
    this.notify(null);
    if (signal.aborted || !this.attached) cancel();
    else if (passive || owner.isFocused() || this.panel?.isFocused()) reveal();
    return {
      ...(passive && {previewLanguage:this.language}),
      beforeShow:async()=>await gate.promise && !revoked && this.attached && !signal.aborted && this.permissionSlot===slot,
      beforeDetail:()=>{
        if(revoked || !this.attached || signal.aborted || this.permissionSlot!==slot) return false;
        const panel=this.panel;
        if(!passive && !requested && !owner.isFocused() && !panel?.isFocused()) return false;
        if(panel && !panel.isDestroyed()) panel.hide();
        return true;
      },
      decided:()=>{decided=true;},
      shown:win=>{
        if(revoked || signal.aborted || this.permissionSlot!==slot) {win.destroy();return;}
        review=win;
      },
      end:()=>{
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        owner.removeListener('focus',reveal);
        if (this.permissionSlot===slot) {
          this.permissionSlot=undefined;
          this.pushes?.suspend(false);
          this.notify(null);
          if (wasOpen && !revoked && this.panel && !this.panel.isDestroyed() && this.attached && !this.panel.isVisible()) {
            if(decided && !signal.aborted) {
              this.panel.show();
              this.panel.focus();
            } else this.panel.showInactive();
          }
        }
      },
    };
  }

  private state():BarUpdate {
    return { rows:barActivity.list().map(toRow), locked:this.busy, notice:this.notice,
      theme:this.theme, lang:this.language };
  }

  private live(win:BrowserWindow) {
    const owner=this.owner;
    return this.attached && !!owner && this.getOwner()===owner && !owner.isDestroyed() && !owner.webContents.isDestroyed()
      && win===this.panel && !win.isDestroyed() && !win.webContents.isDestroyed() && win.webContents.getURL()===barAddress;
  }

  private refresh(follow?:string) {
    const win=this.panel;
    if(!win || !this.ready || !this.live(win)) return;
    void win.webContents.executeJavaScript('window.updateBar('+JSON.stringify(this.state())+','+JSON.stringify(follow)+')')
      .catch(()=>this.closeWindow(win));
  }

  private closeWindow(win=this.panel) {
    if(win && this.panel===win) {
      this.ready=false;
      this.panel=undefined;
      if(!win.isDestroyed()) win.destroy();
    }
  }

  private async decide(row:BarActivity,command:PanelCommand) {
    const version=this.generation;
    const send=command.kind==='send';
    this.busy=true;
    this.notice=send?'sending':'deciding';
    this.refresh();
    let next:BarUpdate['notice']='stale';
    try {
      if(send) {
        const result=await barActivity.reply(row.id,command.text!);
        next=result==='completed'?'sent':result;
      } else if(await barActivity.review(row.id)) next='reviewed';
    } catch { next=send?'uncertain':'stale'; }
    finally {
      if(version===this.generation) {
        this.busy=false;
        this.notice=next;
        const follow = barActivity.list().find(entry=>entry.projectId===row.projectId && entry.source===row.source &&
          (row.threadId ? entry.threadId===row.threadId && entry.agent===row.agent :
            row.workId ? entry.workId===row.workId : entry.agent===row.agent && entry.model===row.model && entry.updatedAt>row.updatedAt));
        this.refresh(next==='sent'||next==='reviewed'?follow?.id:undefined);
        this.onChange();
      }
    }
  }

  open(ref?:string) {
    if(!this.attached || this.owner?.isDestroyed() || !this.owner || this.getOwner()!==this.owner) return;
    if(this.permissionSlot) {
      // A historical alert must never move the user to a different approval.
      if(!ref || ref===this.permissionSlot.ref) this.permissionSlot.reveal();
      return;
    }
    if(this.panel && !this.panel.isDestroyed()) {
      const win=this.panel;
      if(this.ready && this.live(win)) {
        win.focus();
        if(ref) void win.webContents.executeJavaScript('window.selectBar('+JSON.stringify(ref)+')')
          .catch(()=>this.closeWindow(win));
      }
      return;
    }
    if(!this.busy) this.notice='';
    void this.present(ref).catch(()=>{ /* present closes its own window on error. */ });
  }

  private async present(ref?:string) {
    const area=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const win=new BrowserWindow({
      ...barBounds(area), show:false, frame:false, skipTaskbar:true, alwaysOnTop:true,
      minimizable:false, fullscreenable:false, resizable:false, title:'ARCONTE',
      webPreferences:{session:panelSession(),sandbox:true,contextIsolation:true,nodeIntegration:false,
        nodeIntegrationInSubFrames:false,nodeIntegrationInWorker:false,webviewTag:false,
        allowRunningInsecureContent:false,webSecurity:true,spellcheck:false,devTools:false},
    });
    this.panel=win;
    const web=win.webContents;
    const close=()=>this.closeWindow(win);
    win.setMenu(null);
    win.setContentProtection(true);
    win.once('closed',close);
    win.once('unresponsive',close);
    web.once('render-process-gone',close);
    web.setWindowOpenHandler(()=>({action:'deny'}));
    web.on('will-navigate',e=>e.preventDefault());
    web.on('will-frame-navigate',e=>e.preventDefault());
    web.on('will-redirect',e=>e.preventDefault());
    web.on('will-attach-webview',e=>e.preventDefault());
    web.on('before-input-event',(event,key)=>{
      if(key.type==='keyDown' && key.key==='Escape' && !key.isComposing) { event.preventDefault(); close(); }
    });
    try {
      const theme=this.owner && await barTheme(this.owner);
      if(theme==='light'||theme==='dark') this.theme=theme;
      if(win.isDestroyed()) return;
      await win.loadURL(barAddress);
      if(!this.live(win) || this.permissionSlot) return;
      web.once('did-start-navigation',close);
      this.ready=true;
      let next=web.executeJavaScript(installPanel(this.state(),ref));
      win.show();
      win.focus();
      while(this.live(win)) {
        const command=await next as PanelCommand;
        if(!this.live(win) || !command || command.kind==='close') break;
        next=web.executeJavaScript('window.waitForBar()');
        void next.catch(()=>{});
        if(!win.isVisible() || !win.isFocused() || this.busy || this.permissionSlot) { this.refresh(); continue; }
        const row=barActivity.list().find(r=>r.id===command.id);
        if(command.kind==='open' && (row || !command.id)) { this.openDesktop(row); break; }
        if(row && ((command.kind==='review' && row.canReview) ||
          (command.kind==='send' && row.canReply && typeof command.text==='string' && command.text.length<=(row.source==='project'?4000:8000)))) {
          void this.decide(row,command);
        } else { this.notice='stale'; this.refresh(); }
      }
    } finally { close(); }
  }
}
