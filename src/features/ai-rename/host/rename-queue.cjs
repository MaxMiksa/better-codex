const {addAbortListener}=require('node:events');
const {validThreadId}=require('./session-transcript.cjs');

const CONCURRENCY=3;
const idPattern=/^[a-z\d:-]{1,80}$/i;

function bounded(signal,read){
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(Error('cancelled'));return;}
    const listener=addAbortListener(signal,()=>reject(Error('cancelled')));
    Promise.resolve().then(()=>{signal.throwIfAborted();return read(signal);})
      .then(resolve,reject).finally(()=>listener[Symbol.dispose]());
  });
}

function createRenameQueue(worker){
  const runs=new Map(),waiting=[],admissions=new Set(),abort=new AbortController();
  let running=0;

  function publish(run){
    if(abort.signal.aborted||runs.get(run.onState)!==run)return;
    const {total,finished,renamed,skipped,failed,project,projectErrors,unresolved}=run;
    const phase=run.checking||finished<total?'running':(failed||projectErrors)&&!renamed?'failed':'success';
    const single=!project&&total===1?run.result:null;
    const counts={phase,total,finished,renamed,skipped,failed,projectErrors,unresolved};
    try{
      run.onState({...counts,reason:single?.reason??null,updatedAt:Date.now(),skipReasons:{...run.skipReasons}},
        {...counts,runId:run.id,revision:++run.revision,project,acknowledged:[...run.acknowledged],
          reason:single?.reason,title:single?.title});
    }catch{}
  }
  function enqueue(run,threadId,options={}){
    if(run.seen.has(threadId))return;
    run.seen.add(threadId);
    run.total++;
    waiting.push({run,threadId,...options});
  }
  async function execute({run,threadId,requestId,check,save}){
    let result;
    try{
      if(check&&!await check())result={phase:'failed',reason:'catalog-changed'};
      else await worker.start({requestId,threadId},(_status,notice)=>{
        if(notice.phase!=='running')result=notice;
      },save);
    }catch{}
    if(abort.signal.aborted)return;
    result??={phase:'failed',reason:'failed'};
    run.result={reason:result.reason,title:result.title};
    run.finished++;
    if(result.phase==='success')run.renamed++;
    else if(['busy','not-eligible','empty','catalog-changed'].includes(result.reason)){
      run.skipped++;
      run.skipReasons[result.reason]=(run.skipReasons[result.reason]??0)+1;
    }else run.failed++;
    publish(run);
  }
  function drain(){
    while(!abort.signal.aborted&&running<CONCURRENCY&&waiting.length){
      running++;
      void execute(waiting.shift()).finally(()=>{running--;drain();});
    }
  }
  async function addProject(run,{requestId,projectId},options){
    run.project=true;
    run.checking++;
    publish(run);
    const list=ids=>bounded(AbortSignal.any([abort.signal,AbortSignal.timeout(30_000)]),
      signal=>options.listTargets(ids,signal));
    try{
      if(!(validThreadId(projectId)||typeof projectId==='string'&&/^g-p-[\da-f]{32}$/i.test(projectId)))
        throw Error('project-catalog');
      const {threadIds,unresolved}=await bounded(AbortSignal.any([abort.signal,AbortSignal.timeout(15_000)]),
        signal=>options.resolveTargets(requestId,signal));
      if(!Array.isArray(threadIds)||!threadIds.every(validThreadId))throw Error('project-catalog');
      const ids=[...new Set(threadIds.map(id=>id.toLowerCase()))].filter(id=>!run.seen.has(id));
      const allowed=new Set(ids),targets=ids.length?await list(ids):[];
      if(abort.signal.aborted||runs.get(run.onState)!==run)return;
      if(Number.isSafeInteger(unresolved)&&unresolved>0){
        const previous=run.unresolvedByProject.get(projectId)??0;
        if(unresolved>previous){
          run.unresolvedByProject.set(projectId,unresolved);
          run.unresolved+=unresolved-previous;
        }
      }
      for(const {id,name} of targets){
        if(!allowed.has(id)||name!==null&&typeof name!=='string'||name?.includes('：'))continue;
        enqueue(run,id,{requestId,
          check:async()=>{const rows=await list([id]);return rows.length===1&&rows[0].id===id&&rows[0].name===name;},
          save:input=>options.saveTitle({...input,expected:{name}})
        });
      }
    }catch{
      if(!abort.signal.aborted)run.projectErrors++;
    }finally{
      run.checking--;
      run.acknowledged.add(requestId);
      publish(run);
      drain();
    }
  }
  function submit(request,onState,options){
    const {runId,requestId,threadId}=request;
    if(abort.signal.aborted||typeof runId!=='string'||!idPattern.test(runId)||
      typeof requestId!=='string'||!idPattern.test(requestId))return;
    let run=runs.get(onState);
    if(run?.id!==runId){
      run={id:runId,onState,revision:0,seen:new Set(),submitted:new Set(),acknowledged:new Set(),
        unresolvedByProject:new Map(),total:0,finished:0,renamed:0,skipped:0,failed:0,
        project:false,projectErrors:0,unresolved:0,checking:0,skipReasons:{}};
      runs.set(onState,run);
    }
    if(run.submitted.has(requestId))return;
    run.submitted.add(requestId);
    if(request.kind==='project'){
      const pending=addProject(run,request,options);
      admissions.add(pending);
      void pending.finally(()=>admissions.delete(pending));
      return pending;
    }
    if(validThreadId(threadId))enqueue(run,threadId.toLowerCase(),{requestId});
    run.acknowledged.add(requestId);
    publish(run);
    drain();
  }
  function release(onState){runs.delete(onState);}
  async function close(){
    abort.abort();
    waiting.length=0;
    runs.clear();
    await Promise.allSettled([worker.close(),...admissions]);
  }
  return {submit,release,close};
}
module.exports={createRenameQueue};
