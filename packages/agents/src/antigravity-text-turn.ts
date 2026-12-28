import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import type { AgentTokenUsage } from '../../contracts/src/cli-agent-project.ts';
import { isModelEffort, type ModelEffort } from '../../contracts/src/model-effort.ts';
import type { AuthorizeProjectDispatch, ProjectDispatchRequest } from '../../core/src/project-dispatch-broker.ts';
import { checkAntigravityBinary, createAntigravityProfile, hashAntigravityExecutable } from './antigravity-text-profile.ts';
import { AGY_AUTH_ERROR, AGY_QUOTA_ERROR, AntigravityTextStream, rejectedTurn } from './antigravity-text-stream.ts';
import { terminateCliProcessTree } from './process-tree.ts';
import type { DispatchPermit } from './provider-account.ts';

export { hashAntigravityExecutable };

const MAX_INPUT_BYTES = 512 * 1024;
const ALLOWED_MODEL_SLUG = /^gemini-(?:helium|[0-9])[a-z0-9.-]{0,70}$/;
const AGY_TOOL_DENIED_STDERR = /\btool\b.*\b(?:denied|blocked|approval|permission)\b|\bpermission\b.*\btool\b|--dangerously-skip-permissions|permissions\.allow/i;

// Only the verified, isolated process can present this exact request, once.
// No boolean, serialized snapshot or copy of the request can carry this proof.
const preparedRequests = new WeakSet<ProjectDispatchRequest>();
export function claimAntigravityTextRequest(request: ProjectDispatchRequest): boolean {
  return preparedRequests.delete(request) && !request.signal.aborted;
}

export interface AntigravityTextRequest {
  executablePath: string;
  executableSha256: string;
  model: string;
  effort?: ModelEffort;
  label?: string;
  operation?: 'team-step' | 'egm-stage';
  text: string;
  projectId: string;
  projectRoot: string;
  verifySource: () => void;
  authorize: AuthorizeProjectDispatch;
  signal: AbortSignal;
}

export interface AntigravityTextTurn {
  readonly agent: string;
  readonly model: string;
  readonly conversationId: string;
  readonly partialOutput: string;
  readonly tokenUsage: AgentTokenUsage | null;
  readonly ready: boolean;
  run(): Promise<string>;
  dispose(): Promise<void>;
}

function classifyStderr(stderr: string): ReturnType<typeof rejectedTurn> | null {
  if (AGY_AUTH_ERROR.test(stderr)) return rejectedTurn('login');
  if (AGY_QUOTA_ERROR.test(stderr)) return rejectedTurn('quota');
  if (AGY_TOOL_DENIED_STDERR.test(stderr)) return rejectedTurn('tools');
  return null;
}

// Intentionally independent of the normal interactive ACP path. A client that
// cannot attest strict mode and isolated profile BEFORE any material is written cannot run.
export async function prepareAntigravityText(input: AntigravityTextRequest): Promise<AntigravityTextTurn> {
  const {
    executablePath, executableSha256, model, effort, label = 'Ficha de lectura', operation = 'team-step',
    text, projectId, projectRoot, verifySource, authorize, signal,
  } = input;
  if (signal.aborted) throw rejectedTurn('cancelled');
  if (typeof model !== 'string' || typeof text !== 'string' ||
      !ALLOWED_MODEL_SLUG.test(model) || model.includes('orchestrator') ||
      (effort !== undefined && !isModelEffort(effort)) ||
      (operation !== 'team-step' && operation !== 'egm-stage') ||
      typeof label !== 'string' || !label.trim() || label.length > 256 || /[\x00-\x1f]/.test(label) ||
      !text.trim() || !text.isWellFormed() || text.includes('\0') || Buffer.byteLength(text) > MAX_INPUT_BYTES ||
      !projectId || !projectRoot || typeof verifySource !== 'function' || typeof authorize !== 'function') {
    throw rejectedTurn('permission');
  }
  const bundle = { sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text), label };
  const binary = await checkAntigravityBinary(executablePath, executableSha256, signal)
    .catch(() => { throw rejectedTurn(signal.aborted ? 'cancelled' : 'profile'); });
  // A deferred check cannot protect the synchronous write to stdin.
  function verifyNow(check: () => void) {
    const value: unknown = check();
    if (value !== undefined) {
      if (value instanceof Promise) void value.catch(() => undefined);
      throw rejectedTurn('permission');
    }
  }
  verifyNow(verifySource);
  const profile = createAntigravityProfile();
  const protocol = new AntigravityTextStream({ agent: profile.agent, model, cwd: profile.cwd });
  const controller = new AbortController();
  const init = Promise.withResolvers<void>();
  const exit = Promise.withResolvers<void>();
  const failure = Promise.withResolvers<Error>();
  let child: childProcess.ChildProcessWithoutNullStreams;
  let permit: DispatchPermit | null = null;
  let failureReason: Error | undefined;
  let result: string | undefined;
  let submitted = false;
  let prepared = false;
  let closed = false;
  let lastError = '';
  let closing: Promise<void> | undefined;
  let deadline: ReturnType<typeof setTimeout>;
  let watch: ReturnType<typeof setInterval> | undefined;
  const abort = () => fail(rejectedTurn('cancelled'));
  function fail(error: Error) {
    if (failureReason) return;
    failureReason = error;
    failure.resolve(error);
    controller.abort();
    if (!closed) terminateCliProcessTree(child);
    // A peer can fail before the group ever reaches run(). Reclaim the lease
    // even if the caller abandons the prepared handle. dispose() remains awaitable.
    if (prepared) queueMicrotask(() => { void dispose().catch(() => undefined); });
  }
  function confirm() {
    if (failureReason) throw failureReason;
    if (signal.aborted) throw rejectedTurn('cancelled');
    verifyNow(verifySource);
    if (typeof permit !== 'function') throw rejectedTurn('permission');
    verifyNow(permit);
    binary.verify();
    profile.verify();
  }
  function arm(ms: number, stage: 'init' | 'timeout') {
    clearTimeout(deadline);
    deadline = setTimeout(() => fail(rejectedTurn(stage)), ms);
  }
  async function wait<T>(job: Promise<T>): Promise<T> {
    return Promise.race([job, failure.promise.then(error => { throw error; })]);
  }
  function dispose() {
    return closing ??= (async () => {
      clearTimeout(deadline);
      clearInterval(watch);
      signal.removeEventListener('abort', abort);
      if (!closed) abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([exit.promise, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(rejectedTurn('process')), 7000);
        })]);
        profile.dispose();
      } finally {
        clearTimeout(timer);
        controller.abort();
        if (!closed) void exit.promise.then(() => profile.dispose()).catch(() => undefined);
      }
    })();
  }
  try {
    binary.verify();
    profile.verify();
    child = childProcess.spawn(binary.executable, profile.argv(model, effort), {
      cwd: profile.cwd, env: profile.env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    profile.dispose();
    throw rejectedTurn('profile');
  }

  const processError = () => fail(rejectedTurn('process'));
  child.on('error', processError);
  child.stdin.on('error', processError);
  child.stdout.on('error', processError);
  child.stderr.on('error', processError);
  child.stderr.on('data', (chunk: Buffer) => {
    lastError = (lastError + chunk.toString('utf8')).slice(-4096);
    const classified = classifyStderr(lastError);
    if (classified) fail(classified);
  });
  child.stdout.on('data', (chunk: Buffer) => {
    if (failureReason) return;
    try {
      protocol.push(chunk);
      if (protocol.ready) init.resolve();
    } catch (error) {
      if (error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('AGY_')) {
        fail(error);
      } else {
        fail(rejectedTurn(submitted ? 'event' : 'init'));
      }
    }
  });
  child.once('close', code => {
    closed = true;
    if (!failureReason) {
      const classified = classifyStderr(lastError);
      if (classified) {
        fail(classified);
      } else {
        try {
          if (!submitted) throw rejectedTurn(lastError ? 'process' : 'init');
          if (code !== 0) throw rejectedTurn('process');
          result = protocol.finish();
        } catch (error) {
          if (error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('AGY_')) {
            fail(error);
          } else {
            fail(rejectedTurn(submitted ? (!code ? 'event' : 'process') : (lastError ? 'process' : 'init')));
          }
        }
      }
    }
    exit.resolve();
  });
  signal.addEventListener('abort', abort, { once: true });
  arm(20000, 'init');
  try {
    if (signal.aborted) abort();
    await wait(init.promise);
    arm(240000, 'timeout');
    profile.verify();
    binary.verify();
    verifyNow(verifySource);
    if (!protocol.ready || closed) throw rejectedTurn('init');
    const request: ProjectDispatchRequest = Object.freeze({
      agentId: 'antigravity', operation, projectId, projectRoot,
      model, ...(effort && { effort }), bundle: Object.freeze(bundle), file: '', account: null, signal: controller.signal,
    });
    preparedRequests.add(request);
    try { permit = await wait(authorize(request)); }
    finally { preparedRequests.delete(request); }
    confirm();
    if (!protocol.ready || closed) throw rejectedTurn('init');
    watch = setInterval(() => {
      try { confirm(); } catch { fail(rejectedTurn('permission')); }
    }, 500);
    prepared = true;
    return Object.freeze({
      agent: profile.agent,
      model,
      get conversationId() { return protocol.conversationId; },
      get partialOutput() { return protocol.partialOutput; },
      get tokenUsage() { return protocol.tokenUsage; },
      get ready() { return !failureReason && !submitted && !closed && protocol.ready; },
      async run() {
        if (submitted || closing) throw rejectedTurn('permission');
        submitted = true;
        try {
          confirm();
          if (closed || !child.stdin.writable || !('bytesWritten' in child.stdin) || child.stdin.bytesWritten !== 0) throw rejectedTurn('init');
          const frame = protocol.submit(text);
          arm(240000, 'timeout');
          child.stdin.end(frame, 'utf8');
          await wait(exit.promise);
          confirm();
          if (!result) throw rejectedTurn('event');
          return result;
        } finally { await dispose(); }
      },
      dispose,
    });
  } catch (error) {
    await dispose();
    throw error;
  }
}
