import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/** Explicit operator-only local task. Not a ModelProfile or Chat Completions
 * provider: Codex owns an agent loop and uses the user's included allowance.
 * No HTTP route, no arbitrary prompts or user-selected commands. */
const CODEX_BINARY = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const SYNTHETIC_PROMPT = 'Return exactly the JSON object {"ok":true}. Do not invoke any tools, read files, consult external sources, or make changes. This is a synthetic connectivity check.';
const DISABLED = ['shell_tool', 'apps', 'plugins', 'remote_plugin', 'computer_use', 'browser_use', 'browser_use_external', 'in_app_browser', 'hooks', 'multi_agent', 'multi_agent_v2', 'image_generation', 'goals', 'memories', 'host_skills_read', 'code_mode'];
const OUTPUT_SCHEMA = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean', enum: [true] } } };
const MAX_BYTES = 128 * 1024;
export type LocalCodexResult = { ok: true; usage?: { input: number; output: number } } | { ok: false; error: string };

export function codexTaskPolicyValid(raw: string | undefined, now = Date.now()): boolean {
  try {
    const p = JSON.parse(raw ?? '') as Record<string, unknown>;
    if (!p || p.allowSyntheticCheck !== true || p.includedAllowanceVerified !== true || p.additionalCreditsDisabled !== true || typeof p.verifiedUntil !== 'string') return false;
    const end = Date.parse(p.verifiedUntil);
    return Number.isFinite(end) && end > now && end - now <= 24 * 3600000;
  } catch { return false; }
}

export function codexTaskArguments(workdir: string, schemaFile: string): string[] {
  return ['--no-daemon', '-a', 'never', 'exec', '--ignore-user-config', '--ephemeral', '--no-subagents', '--sandbox', 'read-only', '--skip-git-repo-check', '--cd', workdir, '--color', 'never', '--json', '--output-schema', schemaFile, '-c', 'forced_login_method="chatgpt"', '-c', 'web_search="disabled"', ...DISABLED.flatMap(f => ['--disable', f]), '-'];
}

function restrictiveEnv(home: string, workdir: string): NodeJS.ProcessEnv {
  // Never inherit API keys, CODEX_HOME overrides, proxy settings, arbitrary PATH,
  // provider config or service tokens. CLI alone resolves its existing login.
  return { HOME: home, USER: os.userInfo().username, LOGNAME: os.userInfo().username, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: workdir, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
}

const READ_EVENT_NAMES = new Set(['thread.started', 'turn.started', 'turn.completed', 'item.started', 'item.updated', 'item.completed']);
const READ_ITEM_TYPES = new Set(['agent_message', 'reasoning']);
export class CodexTaskOutput {
  private buffer = '';
  private bytes = 0;
  private completed = false;
  private messages: string[] = [];
  private usage?: { input: number; output: number };
  error: string | null = null;

  push(chunk: string): void {
    if (this.error) return;
    this.bytes += Buffer.byteLength(chunk);
    if (this.bytes > MAX_BYTES) { this.error = 'codex_output_limit'; return; }
    this.buffer += chunk;
    let next: number;
    while ((next = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, next); this.buffer = this.buffer.slice(next + 1);
      if (line.trim()) this.line(line);
      if (this.error) return;
    }
  }
  private line(line: string): void {
    try {
      const event = JSON.parse(line) as { type?: string; item?: { type?: string; text?: string }; usage?: { input_tokens?: number; output_tokens?: number } };
      if (!event || !event.type || !READ_EVENT_NAMES.has(event.type)) { this.error = 'codex_unexpected_event'; return; }
      if (event.type.startsWith('item.')) {
        if (!event.item?.type || !READ_ITEM_TYPES.has(event.item.type)) { this.error = 'codex_forbidden_activity'; return; }
        if (event.type === 'item.completed' && event.item.type === 'agent_message' && typeof event.item.text === 'string') this.messages.push(event.item.text);
      }
      if (event.type === 'turn.completed') {
        if (this.completed) { this.error = 'codex_multiple_turns'; return; }
        this.completed = true;
        const u = event.usage;
        if (Number.isSafeInteger(u?.input_tokens) && Number.isSafeInteger(u?.output_tokens) && u!.input_tokens! >= 0 && u!.output_tokens! >= 0) this.usage = { input: u!.input_tokens!, output: u!.output_tokens! };
      }
    } catch { this.error = 'codex_output_invalid'; }
  }
  finish(code: number | null): LocalCodexResult {
    if (!this.error && this.buffer.trim()) this.line(this.buffer);
    if (this.error) return { ok:false, error:this.error };
    if (code !== 0 || !this.completed || this.messages.length !== 1) return { ok:false, error:'codex_task_incomplete' };
    try {
      const value = JSON.parse(this.messages[0]) as Record<string, unknown>;
      if (!value || value.ok !== true || Object.keys(value).length !== 1) return { ok:false,error:'codex_schema_mismatch' };
    } catch { return { ok:false,error:'codex_schema_mismatch' }; }
    return { ok:true, ...(this.usage ? {usage:this.usage} : {}) };
  }
}

/** Bounded subprocess, never shell, signal process group. Exported for local
 * fixtures; production wrapper below fixes executable, arguments and input. */
export async function runCodexTaskProcess(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, input: string, timeoutMs: number, signal?: AbortSignal): Promise<LocalCodexResult> {
  if (signal?.aborted) return {ok:false,error:'codex_cancelled'};
  return new Promise(resolve => {
    const output = new CodexTaskOutput();
    let stopCause: string | null = null;
    let child: ReturnType<typeof spawn>;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const done = (r: LocalCodexResult) => { if (settled) return; settled = true; if(deadline) clearTimeout(deadline); if(killTimer) clearTimeout(killTimer); if(watchdog) clearTimeout(watchdog); signal?.removeEventListener('abort',cancel); resolve(r); };
    const kill = (sig: NodeJS.Signals) => { if (!child.pid) return; try { process.kill(-child.pid,sig); } catch { try { child.kill(sig); } catch { /* already stopped */ } } };
    const stop = (why: string) => { if (stopCause) return; stopCause = why; kill('SIGTERM'); killTimer = setTimeout(()=>kill('SIGKILL'),250); watchdog = setTimeout(()=>done({ok:false,error:why}),2000); };
    const cancel = () => stop('codex_cancelled');
    try { child = spawn(command,args,{cwd,env,shell:false,detached:true,stdio:['pipe','pipe','pipe']}); }
    catch { done({ok:false,error:'codex_spawn_failed'}); return; }
    deadline = setTimeout(()=>stop('codex_timeout'),timeoutMs);
    signal?.addEventListener('abort',cancel,{once:true});
    if (signal?.aborted) cancel();
    child.stdout?.setEncoding('utf8'); child.stdout?.on('data',(s:string)=>{output.push(s);if(output.error)stop(output.error);});
    let stderrBytes=0;
    child.stderr?.on('data',(s:Buffer)=>{stderrBytes+=s.length;if(stderrBytes>MAX_BYTES)stop('codex_output_limit');});
    child.on('error',()=>done({ok:false,error:'codex_spawn_failed'}));
    child.on('close',(code)=>done(stopCause ? {ok:false,error:stopCause}:output.finish(code)));
    child.stdin?.on('error',()=>stop('codex_stdin_failed')); child.stdin?.end(input);
  });
}

let active = false;
export async function runLocalCodexSyntheticCheck(signal?: AbortSignal): Promise<LocalCodexResult> {
  if (!codexTaskPolicyValid(process.env.UIEP_CODEX_TASK_POLICY_JSON)) return {ok:false,error:'codex_policy_not_attested'};
  if (process.platform !== 'darwin') return {ok:false,error:'codex_local_mac_only'};
  if (active) return {ok:false,error:'codex_task_busy'};
  if (signal?.aborted) return {ok:false,error:'codex_cancelled'};
  active = true;
  let workdir: string | undefined;
  try {
    if ((await realpath(CODEX_BINARY)) !== CODEX_BINARY || !(await stat(CODEX_BINARY)).isFile()) return {ok:false,error:'codex_binary_unavailable'};
    workdir = await mkdtemp(path.join(os.tmpdir(),'uiep-codex-task-'));
    const schema = path.join(workdir,'response.schema.json');
    await writeFile(schema,JSON.stringify(OUTPUT_SCHEMA),{mode:0o600,flag:'wx'});
    return await runCodexTaskProcess(CODEX_BINARY,codexTaskArguments(workdir,schema),workdir,restrictiveEnv(os.homedir(),workdir),SYNTHETIC_PROMPT,30000,signal);
  } catch { return {ok:false,error:'codex_task_preflight_failed'}; }
  finally { if(workdir) await rm(workdir,{recursive:true,force:true}).catch(()=>undefined);active=false; }
}
