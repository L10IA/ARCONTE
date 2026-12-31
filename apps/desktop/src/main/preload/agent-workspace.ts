import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { LiveSessionChange } from '../../../../../packages/contracts/src/live-chat.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AgentWorkspaceApi } from '../../desktop-api/agent-workspace.ts';

// A saved permission skips the native prompt, never the explicit send gesture.
// Capture it in the isolated preload before React's asynchronous catalog check.
let manualQuery: { signature:string; deadline:number } | undefined;
window.addEventListener('click', event=>{
  manualQuery=undefined;
  if (!event.isTrusted || document.hidden || !(event.target instanceof Element)) return;
  const send=event.target.closest<HTMLButtonElement>('button[data-remote-id]');
  const input=send?.closest('dialog[open]')?.querySelector<HTMLTextAreaElement>('textarea[data-testid="invocation-input"]');
  if (!send || send.disabled || !input || input.disabled || input.value.length>1500) return;
  const {remoteId,remoteRevision,remoteProject,remoteField}=send.dataset;
  const payload=remoteField ? JSON.stringify({[remoteField]:input.value}) : input.value;
  const signature=JSON.stringify([remoteProject||null,remoteId,remoteRevision,payload]);
  const ticket={signature,deadline:performance.now()+5000};
  manualQuery=ticket;
  setTimeout(()=>{if (manualQuery===ticket) manualQuery=undefined;},5000);
},true);

// Permitir algo a un agente exige que la persona haya pulsado ese botón: ningún texto de la conversación puede hacerlo por ella.
let liveAnswer: { signature: string; deadline: number } | undefined;
window.addEventListener('click', event => {
  liveAnswer = undefined;
  if (!event.isTrusted || document.hidden || !(event.target instanceof Element)) return;
  const button = event.target.closest<HTMLButtonElement>('button[data-live-answer]');
  if (button && !button.disabled) liveAnswer = { signature: button.dataset.liveAnswer!, deadline: performance.now() + 5000 };
}, true);

const live = (method: string, ...args: unknown[]) => ipcRenderer.invoke(desktopChannels.liveChat, method, ...args);

export const agentWorkspaceApi = {
  codexPairing: {
    inspect: () => ipcRenderer.invoke(desktopChannels.codexPairing,'inspect'),
    save: (revision,selection) => ipcRenderer.invoke(desktopChannels.codexPairing,'save',revision,selection),
    login: () => ipcRenderer.invoke(desktopChannels.codexPairing,'login'),
    cancelLogin: () => ipcRenderer.invoke(desktopChannels.codexPairing,'cancelLogin'),
  },
  extensions: {
    commands: project => ipcRenderer.invoke(desktopChannels.extensions,'commands',project),
    invoke: (project,id,revision,input) => {
      if (typeof id!=='string') return Promise.reject(new Error('Comando no válido.'));
      if (id.startsWith('remote:')) {
        const ticket=manualQuery;
        manualQuery=undefined;
        if (!ticket || document.hidden || performance.now()>ticket.deadline ||
            ticket.signature!==JSON.stringify([project,id,revision,input])) {
          return Promise.reject(new Error('Confirma la consulta desde el chat.'));
        }
      }
      return ipcRenderer.invoke(desktopChannels.extensions,'invoke',project,id,revision,input);
    },
    discover: url => ipcRenderer.invoke(desktopChannels.extensions,'discover',url),
    install: (revision,names) => ipcRenderer.invoke(desktopChannels.extensions,'install',revision,names),
    remote: () => ipcRenderer.invoke(desktopChannels.extensions,'remote'),
    removeRemote: (id,revision) => ipcRenderer.invoke(desktopChannels.extensions,'removeRemote',id,revision),
    revokeRemote: (id,revision) => ipcRenderer.invoke(desktopChannels.extensions,'revokeRemote',id,revision),
  },
  localMcp: {
    list: () => ipcRenderer.invoke(desktopChannels.localMcp, 'list'),
    install: input => ipcRenderer.invoke(desktopChannels.localMcp, 'install', input),
    enable: (id,revision,enabled) => ipcRenderer.invoke(desktopChannels.localMcp, 'enable', id,revision,enabled),
    remove: (id,revision) => ipcRenderer.invoke(desktopChannels.localMcp, 'remove', id,revision),
    call: (id,revision,text) => ipcRenderer.invoke(desktopChannels.localMcp, 'call', id,revision,text),
    exportServer: (id,revision) => ipcRenderer.invoke(desktopChannels.localMcp, 'exportServer', id,revision),
  },
  chatInbox: {
    favorite: (id,enabled) => ipcRenderer.invoke(desktopChannels.chatInbox, 'favorite', id, enabled),
    list: () => ipcRenderer.invoke(desktopChannels.chatInbox, 'list'),
    send: input => ipcRenderer.invoke(desktopChannels.chatInbox, 'send', input),
    move: (id, projectId) => ipcRenderer.invoke(desktopChannels.chatInbox, 'move', id, projectId),
    importThread: (id, projectId, turns) => ipcRenderer.invoke(desktopChannels.chatInbox, 'importThread', id, projectId, turns),
    cancel: id => ipcRenderer.invoke(desktopChannels.chatInbox, 'cancel', id),
  },
  liveChat: {
    setup: projectId => live('setup', projectId),
    client: provider => live('client', provider),
    signIn: provider => live('signIn', provider),
    cancelSignIn: () => live('cancelSignIn'),
    recent: () => live('recent'),
    remembered: projectId => live('remembered', projectId),
    forget: id => live('forget', id),
    skills: projectId => live('skills', projectId),
    list: projectId => live('list', projectId),
    start: input => live('start', input),
    open: id => live('open', id),
    remove: id => live('remove', id),
    send: (id, text, to, design) => live('send', id, text, to, design),
    stop: (id, agent) => live('stop', id, agent),
    answer: (id, item, answer) => {
      const ticket = liveAnswer;
      liveAnswer = undefined;
      if (answer !== 'deny' && (!ticket || document.hidden || performance.now() > ticket.deadline || ticket.signature !== [id, item, answer].join(':'))) {
        return Promise.reject(new Error('Responde desde la conversación.'));
      }
      return live('answer', id, item, answer);
    },
    addAgent: (id, agent) => live('addAgent', id, agent),
    configure: (id, agent, model, effort) => live('configure', id, agent, model, effort),
    removeAgent: (id, agent) => live('removeAgent', id, agent),
    setCheck: (id, command) => live('setCheck', id, command),
    join: (id, agent, skipCheck) => live('join', id, agent, skipCheck),
    retry: (id, agent) => live('retry', id, agent),
    discard: (id, agent) => live('discard', id, agent),
    clash: (id, agent) => live('clash', id, agent),
    settle: (id, agent, path, side) => live('settle', id, agent, path, side),
    undo: (id, joinIds) => live('undo', id, joinIds),
    undoDesign: (id, item) => live('undoDesign', id, item),
    joinPatch: (id, joinId, path) => live('joinPatch', id, joinId, path),
    pendingPatch: (id, agent, path) => live('pendingPatch', id, agent, path),
    onChange: listener => {
      const wrapped = (_event: IpcRendererEvent, change: LiveSessionChange) => listener(change);
      ipcRenderer.on(desktopChannels.liveChatChanged, wrapped);
      return () => { ipcRenderer.removeListener(desktopChannels.liveChatChanged, wrapped); };
    },
  },
  drafts: {
    load: () => ipcRenderer.invoke(desktopChannels.drafts, 'load'),
    save: changes => ipcRenderer.invoke(desktopChannels.drafts, 'save', changes),
  },
  chatContext: projectId => ipcRenderer.invoke(desktopChannels.chatContext, projectId),
  chatWork: {
    snapshot: projectId => ipcRenderer.invoke(desktopChannels.chatWork, 'snapshot', projectId),
    prepare: input => ipcRenderer.invoke(desktopChannels.chatWork, 'prepare', input),
    launch: (projectId, id, jobs) => ipcRenderer.invoke(desktopChannels.chatWork, 'launch', projectId, id, jobs),
    decide: (projectId, id, actionId, allow) => ipcRenderer.invoke(desktopChannels.chatWork, 'decide', projectId, id, actionId, allow),
    cancel: (projectId, id) => ipcRenderer.invoke(desktopChannels.chatWork, 'cancel', projectId, id),
  },
  screenControl: {
    sources: () => ipcRenderer.invoke(desktopChannels.screenControl, 'sources'),
    snapshot: () => ipcRenderer.invoke(desktopChannels.screenControl, 'snapshot'),
    open: (taskId, relativePath, theme) => ipcRenderer.invoke(desktopChannels.screenControl, 'open', taskId, relativePath, theme),
    act: action => ipcRenderer.invoke(desktopChannels.screenControl, 'act', action),
    moveBar: (dx, dy) => ipcRenderer.invoke(desktopChannels.screenControl, 'moveBar', dx, dy),
  },
  codex: {
    snapshot: (projectId, limit) => ipcRenderer.invoke(desktopChannels.codex, 'snapshot', projectId, limit),
    listModels: () => ipcRenderer.invoke(desktopChannels.codex, 'listModels'),
    chooseFile: projectId => ipcRenderer.invoke(desktopChannels.codex, 'chooseFile', projectId),
    run: input => ipcRenderer.invoke(desktopChannels.codex, 'run', input),
    cancel: (projectId, runId) => ipcRenderer.invoke(desktopChannels.codex, 'cancel', projectId, runId),
  },
  cliAgent: {
    snapshot: (projectId, provider, limit) => ipcRenderer.invoke(desktopChannels.cliAgent, 'snapshot', projectId, provider, limit),
    chooseFile: projectId => ipcRenderer.invoke(desktopChannels.cliAgent, 'chooseFile', projectId),
    run: input => ipcRenderer.invoke(desktopChannels.cliAgent, 'run', input),
    cancel: (projectId, runId) => ipcRenderer.invoke(desktopChannels.cliAgent, 'cancel', projectId, runId),
  },
} satisfies Partial<AgentWorkspaceApi>;

export const acpApi = {
  acp: {
    directory: () => ipcRenderer.invoke(desktopChannels.acp, 'snapshot', 'directory'),
    snapshot: () => ipcRenderer.invoke(desktopChannels.acp, 'snapshot'),
    chooseFolder: () => ipcRenderer.invoke(desktopChannels.acp, 'chooseFolder'),
    createProject: (name, root) => ipcRenderer.invoke(desktopChannels.acp, 'createProject', name, root),
    removeProject: projectId => ipcRenderer.invoke(desktopChannels.acp, 'removeProject', projectId),
    records: () => ipcRenderer.invoke(desktopChannels.acp, 'records'),
    restoreProject: projectId => ipcRenderer.invoke(desktopChannels.acp, 'restoreProject', projectId),
    renameProject: (projectId, name) => ipcRenderer.invoke(desktopChannels.acp, 'renameProject', projectId, name),
    connect: projectId => ipcRenderer.invoke(desktopChannels.acp, 'connect', projectId),
    configure: (projectId, configId, value) => ipcRenderer.invoke(desktopChannels.acp, 'configure', projectId, configId, value),
    createTask: (projectId, title) => ipcRenderer.invoke(desktopChannels.acp, 'createTask', projectId, title),
    send: (taskId, prompt, dispatchId) => ipcRenderer.invoke(desktopChannels.acp, 'send', taskId, prompt, dispatchId),
    respondToForm: (taskId, entryId, formId, answers, dispatchId) => ipcRenderer.invoke(desktopChannels.acp, 'respondToForm', taskId, entryId, formId, answers, dispatchId),
    cancel: taskId => ipcRenderer.invoke(desktopChannels.acp, 'cancel', taskId),
    respondPermission: (id, optionId) => ipcRenderer.invoke(desktopChannels.acp, 'respondPermission', id, optionId),
    recover: taskId => ipcRenderer.invoke(desktopChannels.acp, 'recover', taskId),
    listOutputs: taskId => ipcRenderer.invoke(desktopChannels.acp, 'listOutputs', taskId),
    openOutput: (projectId, path) => ipcRenderer.invoke(desktopChannels.acp, 'openOutput', projectId, path),
  },
} satisfies Partial<AgentWorkspaceApi>;
