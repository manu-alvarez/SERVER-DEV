import { runLocalCodexSyntheticCheck } from '../services/local-codex-task.service';
// Deliberate local opt-in only, no HTTP nor fallback; non-secret status only.
if (process.argv.length !== 3 || process.argv[2] !== '--synthetic-check') {
  console.error(JSON.stringify({ok:false,error:'codex_explicit_check_required'})); process.exitCode=2;
} else {
  const controller = new AbortController();
  process.once('SIGINT',()=>controller.abort());
  process.once('SIGTERM',()=>controller.abort());
  void runLocalCodexSyntheticCheck(controller.signal).then(result=>{console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1;});
}
