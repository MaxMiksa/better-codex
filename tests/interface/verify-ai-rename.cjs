const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {chromium}=require(process.env.HUD_PLAYWRIGHT||path.resolve(__dirname,'../../scripts/node/node_modules/playwright'));
const rename=require('../../src/features/ai-rename/host/ai-rename.cjs');
const {createRenameQueue}=require('../../src/features/ai-rename/host/rename-queue.cjs');
const transcript=require('../../src/features/ai-rename/host/session-transcript.cjs');
const commandMenu=require('../../src/generated/host/command-catalog.cjs');
const i18nSource=require('../../src/platform/i18n/i18n.js').pageSource('zh-CN');
const browserPath=process.env.HUD_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const aiRenameSource=fs.readFileSync(path.join(__dirname,'../../src/generated/ui/ai-rename.js'),'utf8');
const {listDesktopRenameTargets,setDesktopThreadTitle,setThreadTitle}=require('../../src/features/ai-rename/host/thread-title-api.cjs');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {spawn}=require('node:child_process');
const id='00000000-0000-4000-8000-000000000001',otherId='00000000-0000-4000-8000-000000000002';
const results=[];
function check(name,condition){assert.ok(condition,name);results.push(name);}
async function waitFor(predicate,timeout=3000){
  const started=Date.now();
  while(Date.now()-started<timeout){
    if(await predicate())return;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw new Error('wait-timeout');
}
function installProgressFixture(){
  window.reportRename=(request,changes={})=>window.__codexAiRename.state({
    runId:request.runId,revision:1,phase:'success',total:1,finished:1,renamed:1,skipped:0,failed:0,
    project:false,projectErrors:0,unresolved:0,acknowledged:[request.requestId],...changes
  });
}

(async()=>{
  check('catalog-has-ai-rename',commandMenu.commands.some(item=>item.id==='ai-rename'));
  check('new-chat-order',commandMenu.normalizeItemOrder().chat.join('|')==='new|rename|ai-rename|archive');
  check('saved-order-migrates-after-native-rename',commandMenu.normalizeItemOrder({chat:['archive','new','rename']}).chat.join('|')==='archive|new|rename|ai-rename');
  check('ai-rename-default-visible',commandMenu.normalize()['ai-rename']===true);

  check('title-separator-is-fullwidth-and-unspaced',rename.normalizeTitle('feat: AI 重命名')==='feat：AI 重命名'&&
    rename.normalizeTitle('bug ： 小怪倒计时消失')==='bug：小怪倒计时消失'&&
    rename.normalizeTitle('feat：命令行界面 prompt')==='feat：命令行界面 prompt');
  check('fix-normalizes-to-bug',rename.normalizeTitle('fix: 地图标记消失')==='bug：地图标记消失');
  check('scope-is-removed',rename.normalizeTitle('feat(ui): 命令栏图标')==='feat：命令栏图标');
  check('quotes-and-periods-are-removed',rename.normalizeTitle('"`bug: 小怪倒计时消失。`"')==='bug：小怪倒计时消失');
  assert.throws(()=>rename.normalizeTitle('feat: 这是一个超过二十四个字符的非常非常长的标题内容'),error=>error.code==='too-long');
  check('overlong-title-is-rejected',true);
  check('fenced-json-title',rename.parseTitleResponse('```json\n{"title":"feat：AI 重命名"}\n```')==='feat：AI 重命名');
  assert.throws(()=>rename.parseTitleResponse(JSON.stringify({title:'bug: '+'字'.repeat(21)})),{code:'too-long'});
  check('structured-title-keeps-its-validation-error',true);
  check('configured-title-length-includes-only-one-separator',Array.from(rename.normalizeTitle('feat: '+'字'.repeat(19))).length===24);
  const prompt=rename.titlePrompt('测试正文');
  check('prompt-and-examples-use-chinese-separator',prompt.includes('{"title":"类型：描述"}')&&
    prompt.includes('冒号前后不加空格')&&rename.EXAMPLES.every(example=>/^[a-z]+：\S/u.test(example)));
  check('prompt-centers-the-whole-session-on-core-subjects',prompt.includes('围绕哪个核心关键词或核心对象展开工作')&&
    prompt.includes('默认选一个核心关键词或核心对象，通常不超过两个')&&
    prompt.includes('核心关键词或核心对象的名称')&&!prompt.includes('以新目标为准'));

  const injected=transcript.contentText([
    {type:'input_text',text:'# AGENTS.md instructions for fixture'},
    {type:'input_text',text:'<environment_context>fixture</environment_context>'},
    {type:'input_text',text:'真实用户内容'},
    {type:'input_image',image_url:'fixture'}
  ]);
  check('injected-user-context-is-removed',injected==='真实用户内容\n[图片]');

  const root=fs.mkdtempSync(path.join(os.tmpdir(),'better-codex-ai-rename-'));
  try{
    const rollout=path.join(root,'rollout.jsonl');
    const retired=path.join(root,'rollout-retired.jsonl');
    const wrong=path.join(root,'rollout-other.jsonl');
    const assistantOnly=path.join(root,'rollout-assistant-only.jsonl');
    const meta=threadId=>({type:'session_meta',payload:{id:threadId}});
    const message=(role,text)=>({type:'response_item',payload:{type:'message',role,
      phase:role==='assistant'?'final_answer':undefined,content:[{type:role==='assistant'?'output_text':'input_text',text}]}});
    const write=(file,items)=>fs.writeFileSync(file,items.map(value=>JSON.stringify(value)).join('\n'),'utf8');
    write(retired,[meta(id),message('user','旧任务'),message('assistant','旧结果')]);
    write(wrong,[meta(otherId),message('user','另一个聊天')]);
    write(assistantOnly,[meta(id),message('assistant','没有用户消息')]);
    write(rollout,[meta(id),
      {type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:'developer'}]}},
      {type:'event_msg',payload:{type:'task_started',turn_id:'r1'}},
      {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'未答复的用户消息'}]}},
      {type:'event_msg',payload:{type:'turn_aborted',turn_id:'r1'}},
      {type:'turn_context',payload:{turn_id:'r2'}},
      {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'# AGENTS.md instructions for x'},{type:'input_text',text:'用户目标'}]}},
      {type:'response_item',payload:{type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'commentary'}]}},
      message('user','补充消息'),message('assistant','最终回复')
    ]);
    const state=new DatabaseSync(path.join(root,'state_5.sqlite'));
    state.exec('CREATE TABLE threads (id TEXT,rollout_path TEXT)');
    state.prepare('INSERT INTO threads VALUES (?,?)').run(id,rollout);
    state.prepare('INSERT INTO threads VALUES (?,?)').run(otherId,path.join(root,'no-history.jsonl'));
    state.close();
    const history=new DatabaseSync(path.join(root,'thread_history_1.sqlite'));
    history.exec('CREATE TABLE thread_items (thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,item_json TEXT,item_type TEXT)');
    const insert=history.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?)');
    const add=(threadId,turn,itemId,ordinal,item)=>insert.run(threadId,turn,itemId,ordinal,JSON.stringify(item),item.type);
    add(id,'t2','u2',4,{type:'userMessage',content:[{type:'text',text:'跟进'}]});
    add(id,'t1','a1',3,{type:'agentMessage',phase:'final_answer',text:'旧结果。后续正文。'});
    add(id,'t1','other',2,{type:'agentMessage',phase:'commentary',text:'过程消息'});
    add(id,'t1','u1',1,{type:'userMessage',content:[
      {type:'text',text:'# AGENTS.md instructions for x'},{type:'text',text:'旧任务。完整请求。'},
      {type:'localImage',path:'image-path-not-sent'},{type:'skill',path:'skill-path-not-sent'}
    ]});
    insert.run(id,'t2','tool',5,'not valid JSON','commandExecution');
    add(otherId,'t1','a1',1,{type:'agentMessage',phase:'final_answer',text:'另一条聊天的结果'});
    history.close();
    const active=await transcript.readThreadTranscript(root,id);
    check('current-rollout-wins-over-populated-stale-history',active.source==='rollout'&&active.messages.map(item=>item.text).join('|')===
      '未答复的用户消息|用户目标|补充消息|最终回复');
    check('current-rollout-preserves-turns-and-role-numbering',transcript.formatTranscript(active.messages)===
      '【第 1 轮】\n【用户消息 1】\n未答复的用户消息\n\n【第 2 轮】\n【用户消息 1】\n用户目标\n\n【用户消息 2】\n补充消息\n\n【模型回复 1】\n最终回复');

    let reads=0;
    const readAt=file=>({rollout_path:file});
    const moved=await transcript.readThreadTranscript(root,id,{readRow:()=>readAt(reads++===0?retired:rollout)});
    check('path-change-reads-new-rollout-once',reads===3&&transcript.formatTranscript(moved.messages)===transcript.formatTranscript(active.messages));
    reads=0;
    await assert.rejects(transcript.readThreadTranscript(root,id,{readRow:()=>readAt(reads++%2?rollout:retired)}),/^Error: transcript-changed$/);
    check('repeated-path-change-refuses-to-name',reads===3);
    await assert.rejects(transcript.readThreadTranscript(root,id,{readRow:()=>readAt(wrong)}),/^Error: transcript-unavailable$/);
    await assert.rejects(transcript.readThreadTranscript(root,id,{readRow:()=>readAt(assistantOnly)}),/^Error: empty$/);
    check('mismatched-and-assistant-only-rollouts-do-not-fall-back',true);

    const appearing=path.join(root,'appearing.jsonl');
    reads=0;
    const appeared=await transcript.readThreadTranscript(root,id,{readRow:()=>{
      if(++reads===2)write(appearing,[meta(id),message('user','刚恢复的聊天')]);
      return readAt(appearing);
    }});
    check('a-rollout-restored-during-fallback-wins',appeared.source==='rollout'&&appeared.messages[0].text==='刚恢复的聊天');

    fs.unlinkSync(rollout);
    const old=await transcript.readThreadTranscript(root,id);
    const excerpt='【第 1 轮】\n【用户消息 1】\n旧任务。完整请求。\n[图片]\n\n【模型回复 1】\n旧结果。\n\n【第 2 轮】\n【用户消息 1】\n跟进';
    check('missing-rollout-uses-ordered-history-with-the-same-privacy-rules',old.source==='history'&&
      transcript.formatTranscript(old.messages)===excerpt);
    await assert.rejects(transcript.readThreadTranscript(root,otherId),/^Error: transcript-unavailable$/);
    await assert.rejects(transcript.readThreadTranscript(root,id,{readRow:()=>null}),/^Error: transcript-unavailable$/);
    check('history-without-a-user-or-current-thread-row-cannot-be-used',true);

    const prompts=[],saves=[],notices=[];
    const cold=createRenameQueue(rename.createAiRenameManager({settings:{codexHome:root},resolveExecutable:async()=>'fixture',
      callFactory:()=>({run:async prompt=>{prompts.push(prompt);return '{"title":"bug：旧聊天重命名"}';}}),
      applyTitle:async({threadId})=>saves.push(threadId)
    }));
    try{
      const report=(_status,notice)=>notices.push(notice);
      cold.submit({runId:'cold-single',requestId:'cold-single',threadId:id},report);
      await waitFor(()=>notices.at(-1)?.phase==='success');
      await cold.submit({runId:'cold-batch',requestId:'cold-batch',kind:'project',projectId:id},report,{
        resolveTargets:async()=>({threadIds:[id,otherId]}),
        listTargets:async ids=>ids.map(id=>({id,name:'old'})),
        saveTitle:async({threadId})=>saves.push(threadId)
      });
      await waitFor(()=>notices.at(-1)?.phase==='success');
      check('single-and-batch-rename-unopened-chats-using-history',saves.join()===String([id,id])&&prompts.length===2&&
        prompts.every(prompt=>prompt.endsWith(`<session>\n${excerpt}\n</session>`))&&
        notices.some(notice=>notice.runId==='cold-single'&&notice.phase==='success')&&
        notices.at(-1).renamed===1&&notices.at(-1).failed===1);
    }finally{await cold.close();}
  }finally{
    fs.rmSync(root,{recursive:true,force:true});
  }

  const calls=[];
  const title=await rename.generateTitle([
    {role:'user',text:'做一个 AI 重命名命令。保留完整需求。'},
    {role:'assistant',text:'命令已接入！这段不发送。'},
    {role:'user',text:'验证两个轮次。也保留这句话。'},
    {role:'assistant',text:'Version 0.5.8 is ready. This sentence is omitted.'}
  ],{call:async prompt=>{
    calls.push(prompt);
    return '{"title":"feat: AI 重命名"}';
  }});
  check('generate-title-uses-model-output',title==='feat：AI 重命名'&&calls.length===1&&calls[0].includes('风格示例'));
  check('model-receives-full-user-text-and-only-first-final-sentences',calls[0].endsWith(
    '<session>\n【第 1 轮】\n【用户消息 1】\n做一个 AI 重命名命令。保留完整需求。\n\n【模型回复 1】\n命令已接入！\n\n'+
    '【第 2 轮】\n【用户消息 1】\n验证两个轮次。也保留这句话。\n\n【模型回复 1】\nVersion 0.5.8 is ready.\n</session>'));
  check('older-untagged-messages-can-start-another-round',transcript.formatTranscript([
    {role:'user',text:'第一条'},{role:'assistant',text:'答复'},{role:'user',text:'下一条'}
  ]).endsWith('【第 2 轮】\n【用户消息 1】\n下一条'));
  const retryPrompts=[];
  const retryTitle=await rename.generateTitle([{role:'user',text:'修复测试程序启动'}],{call:async prompt=>{
    retryPrompts.push(prompt);
    return retryPrompts.length===1?'未采用标题格式的回答':'{"title":"bug：测试程序启动"}';
  }});
  check('invalid-title-is-retried-without-echoing-model-output',retryTitle==='bug：测试程序启动'&&retryPrompts.length===2&&
    retryPrompts[1].includes('上次返回的标题未通过校验')&&!retryPrompts[1].includes('未采用标题格式的回答')&&
    retryPrompts[0].split('<session>')[1]===retryPrompts[1].split('<session>')[1]);
  let invalidAttempts=0;
  await assert.rejects(rename.generateTitle([{role:'user',text:'修复测试程序启动'}],{call:async()=>{
    invalidAttempts++;
    return '{"title":"bug: English only"}';
  }}),{code:'language'});
  check('invalid-title-retries-only-once',invalidAttempts===2);

  const longText=Array.from({length:9000},(_,index)=>`section-${index} 会话内容`).join('\n');
  const longMessages=[{role:'user',text:longText},{role:'assistant',text:'结果已确认。无需发送的后续正文。'}];
  const longCalls=[];
  const longTitle=await rename.generateTitle(longMessages,{call:async prompt=>{
    longCalls.push(prompt);
    return '{"title":"feat: 超长会话"}';
  }});
  check('long-session-uses-one-model-request',longTitle==='feat：超长会话'&&longCalls.length===1);
  check('long-session-retains-all-user-text-and-only-first-reply-sentence',longText.length>70000&&
    longCalls[0].endsWith(`<session>\n【第 1 轮】\n【用户消息 1】\n${longText}\n\n【模型回复 1】\n结果已确认。\n</session>`));

  const transcriptMessages=[{role:'user',text:'做一个 AI 重命名命令'}];
  let applied=[],readIds=[],states=[];
  const onState=(status,notice)=>states.push({status,notice});
  const makeManager=(options={})=>rename.createAiRenameManager({
    settings:{codexHome:'fixture'},
    readTranscript:async(home,threadId)=>{readIds.push(threadId);return {messages:transcriptMessages};},
    resolveExecutable:async()=>'codex.exe',
    callFactory:()=>({run:async()=>'{"title":"feat: AI 重命名"}',cancel(){}}),
    applyTitle:async({threadId,title})=>applied.push({threadId,title}),
    ...options
  });
  let finishModel,started=false;
  const manager=makeManager({callFactory:()=>({
    run:()=>{started=true;return new Promise(resolve=>{finishModel=resolve;});},cancel(){}
  })});
  const trigger={requestId:'bound',threadId:id};
  const job=manager.start(trigger,onState);
  trigger.threadId=otherId;
  manager.start({requestId:'duplicate',threadId:id.toUpperCase()},onState);
  await waitFor(()=>started);
  finishModel('{"title":"feat: AI 重命名"}');
  await job;
  check('manager-sticks-to-bound-session-and-deduplicates',readIds.length===1&&readIds[0]===id&&
    applied.length===1&&applied[0].threadId===id&&applied[0].title==='feat：AI 重命名'&&
    states.some(({status})=>status.reason==='busy'));
  check('manager-reports-model-and-save-times-without-title',states.at(-1).status.phase==='success'&&
    Number.isInteger(states.at(-1).status.modelMs)&&Number.isInteger(states.at(-1).status.saveMs)&&
    !Object.hasOwn(states.at(-1).status,'title'));
  manager.close();

  applied=[];states=[];
  const parallel=makeManager();
  await Promise.all([parallel.start({requestId:'a',threadId:id},onState),
    parallel.start({requestId:'b',threadId:otherId},onState)]);
  check('parallel-renames-use-their-own-session-id',applied.length===2&&applied.some(item=>item.threadId===id)&&
    applied.some(item=>item.threadId===otherId));
  parallel.close();

  const [third,fourth,coloned,inactive,outside,extra]=[3,4,5,6,7,8].map(n=>id.slice(0,-1)+n);
  const names=new Map([[id,'half: width'],[otherId,null],[third,'original'],[fourth,'queued'],[coloned,'有：旧名'],[outside,'outside'],[extra,'extra']]);
  const modelFinishers=[],projectSaves=[];
  let activeModels=0,peakModels=0;
  applied=[];readIds=[];states=[];
  const queue=createRenameQueue(makeManager({callFactory:()=>({
    run:()=>new Promise(resolve=>{
      peakModels=Math.max(peakModels,++activeModels);
      modelFinishers.push(()=>{activeModels--;resolve('{"title":"feat: AI 重命名"}');});
    }),cancel(){}
  })}));
  const projectOptions=(threadIds,unresolved=0)=>({
    resolveTargets:async()=>({threadIds,unresolved}),
    listTargets:async ids=>(ids.length>1?[...ids,extra]:ids).filter(id=>names.has(id)).map(id=>({id,name:names.get(id)})),
    saveTitle:async({threadId,expected})=>{
      if(threadId===third)throw Error('not-eligible');
      projectSaves.push({threadId,expected});
    }
  });
  const projectRequest={runId:'unified',kind:'project',requestId:'batch-a',projectId:id};
  try{
    await queue.submit(projectRequest,onState,projectOptions([id,otherId,third,fourth,coloned,inactive],1));
    await waitFor(()=>modelFinishers.length===3);
    check('queue-starts-only-three-eligible-chats',String(readIds)===String([id,otherId,third])&&
      states.at(-1).notice.total===4);
    names.set(fourth,'renamed while queued');
    modelFinishers[0]();
    await waitFor(()=>states.at(-1).notice.finished===2);
    check('renamed-chat-is-skipped-before-queued-model-call',states.at(-1).notice.skipped===1&&!readIds.includes(fourth));

    queue.submit({runId:'unified',requestId:'appended-single',threadId:outside},onState);
    const resolving=queue.submit({...projectRequest,requestId:'batch-b',projectId:otherId},onState,
      projectOptions([id.toUpperCase(),otherId,outside,extra]));
    queue.submit({runId:'unified',requestId:'duplicate-completed',threadId:id},onState);
    await resolving;
    await queue.submit({...projectRequest,requestId:'batch-c'},onState,{resolveTargets:async()=>{throw Error('catalog');}});
    await waitFor(()=>modelFinishers.length===4);
    check('appending-single-and-overlapping-batch-grows-only-the-unique-total',states.at(-1).notice.total===6&&
      states.at(-1).notice.finished===2&&states.at(-1).notice.phase==='running'&&
      states.every(({notice})=>notice.phase==='running'));
    for(const finish of modelFinishers.slice(1,4))finish();
    await waitFor(()=>modelFinishers.length===5);
    modelFinishers[4]();
    await waitFor(()=>states.at(-1).notice.phase==='success');
    const final=states.at(-1).notice;
    check('one-summary-counts-all-outcomes-and-keeps-concurrency-bounded',peakModels===3&&final.finished===6&&
      final.renamed===4&&final.skipped===2&&final.failed===0&&final.projectErrors===1&&final.unresolved===1&&
      applied.length===1&&applied[0].threadId===outside&&new Set(readIds).size===5&&readIds.length===5&&
      projectSaves.find(save=>save.threadId===id)?.expected.name==='half: width');
    assert.deepEqual(states.at(-1).status.skipReasons,{'catalog-changed':1,'not-eligible':1});
    check('unified-progress-persists-only-aggregate-status',!Object.hasOwn(states.at(-1).status,'title')&&
      !Object.hasOwn(states.at(-1).status,'acknowledged')&&!Object.hasOwn(final,'skipReasons'));
  }finally{
    for(const finish of modelFinishers)finish();
    await queue.close();
  }

  applied=[];states=[];
  let modelCalls=0;
  const failed=makeManager({callFactory:()=>({run:async()=>{modelCalls++;throw new Error('model');},cancel(){}})});
  await failed.start({requestId:'failed',threadId:id},onState);
  check('manager-keeps-original-title-on-model-failure-without-retrying',applied.length===0&&modelCalls===1&&states.at(-1).status.reason==='model');
  failed.close();

  let modelStarted=false;
  const stale=makeManager({readTranscript:async()=>{throw new Error('transcript-changed');},
    callFactory:()=>{modelStarted=true;throw new Error('unexpected-model-call');}});
  await stale.start({requestId:'stale',threadId:id},onState);
  check('unstable-transcript-never-calls-model-or-applies-title',!modelStarted&&applied.length===0&&
    states.at(-1).status.reason==='transcript-changed');
  stale.close();

  let cancelled=0,finishClosing;started=false;
  const closing=makeManager({callFactory:()=>({
    run:()=>{started=true;return new Promise((resolve,reject)=>{finishClosing=reject;});},
    cancel(){cancelled+=1;finishClosing(new Error('cancelled'));}
  })});
  closing.start({requestId:'closing',threadId:id},onState);
  await waitFor(()=>started);
  await closing.close();
  check('manager-close-cancels-active-model-call',cancelled===1);

  function childFixture(code){
    const fixture={closed:false};
    fixture.launch=(_executable,args,options)=>{
      fixture.args=args;
      fixture.child=spawn(process.execPath,['-e',code],options);
      fixture.child.once('close',()=>{fixture.closed=true;});
      return fixture.child;
    };
    return fixture;
  }
  const keepAlive='setInterval(()=>{},60000)';
  const modelReply=childFixture(`console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'fixture title'}}))`);
  const luna=options=>rename.createLunaClient({executable:'codex.exe',codexHome:'fixture',...options});
  check('model-child-exits-before-returning-the-title',await luna(modelReply).run('fixture')==='fixture title'&&modelReply.closed);
  const schemaArg=modelReply.args.indexOf('--output-schema');
  check('model-child-uses-a-static-title-schema',schemaArg>=0&&
    JSON.parse(fs.readFileSync(modelReply.args[schemaArg+1],'utf8')).required.join()==='title');
  for(const [reason,signalChild] of [
    ['timeout',()=>{}],
    ['cancelled',client=>client.cancel()],
    ['model',(_client,fixture)=>fixture.child.stdin.emit('error',new Error('fixture pipe failure'))]
  ]){
    const fixture=childFixture(keepAlive);
    const client=luna({...fixture,timeoutMs:reason==='timeout'?40:3000});
    const run=client.run('fixture');
    signalChild(client,fixture);
    await assert.rejects(run,{message:reason});
    check('model-child-is-reaped-after-'+reason,fixture.closed);
  }

  const rpcLog=[];
  function appServer(reply){
    return (executable,args)=>{
      assert.deepEqual(args,['app-server','--listen','stdio://']);
      const child=new EventEmitter();
      child.stdin=new PassThrough();child.stdout=new PassThrough();child.exitCode=null;child.signalCode=null;
      child.kill=()=>child.emit('close');
      child.stdin.on('data',chunk=>{
        const request=JSON.parse(String(chunk));
        rpcLog.push(request);
        if(request.id!==undefined){
          const answer=reply(request);
          if(answer)child.stdout.write(JSON.stringify({id:request.id,...answer})+'\n');
        }
      });
      child.stdin.on('end',()=>{child.exitCode=0;child.emit('close');});
      return child;
    };
  }
  const rpcOptions={threadId:id,title:'feat：AI 重命名',executable:'codex.exe',codexHome:'fixture'};
  const answer=request=>({result:request.method==='thread/read'?{thread:{id,name:rpcOptions.title}}:{}});
  await setThreadTitle({...rpcOptions,launch:appServer(answer)});
  check('direct-rename-rpc-saves-and-verifies-the-same-id',rpcLog.map(e=>e.method).join('|')===
    'initialize|initialized|thread/name/set|thread/read'&&rpcLog[2].params.threadId===id&&rpcLog[3].params.threadId===id);
  await assert.rejects(setThreadTitle({...rpcOptions,launch:appServer(request=>
    request.method==='thread/read'?{result:{thread:{id:otherId,name:rpcOptions.title}}}:answer(request))}),/title-not-confirmed/);
  check('direct-rename-never-confirms-a-different-thread',true);
  await assert.rejects(setThreadTitle({...rpcOptions,launch:appServer(request=>
    request.method==='thread/name/set'?{error:{code:-32602}}:answer(request))}),/title-api-rejected/);
  check('direct-rename-reports-app-server-rejection',true);
  const stubbornServer=childFixture(`
    ${keepAlive};
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const request=JSON.parse(line);
      if(request.id===undefined)return;
      const result=request.method==='thread/read'?{thread:${JSON.stringify({id,name:rpcOptions.title})}}:{};
      console.log(JSON.stringify({id:request.id,result}));
    });
  `);
  await setThreadTitle({...rpcOptions,launch:stubbornServer.launch});
  check('direct-rename-reaps-its-own-server-even-if-it-ignores-eof',stubbornServer.closed);

  const desktopCalls=[];
  let failDesktop=null;
  let listReply=()=>({data:[{id,name:'old',preview:'not returned'}]});
  const desktop=new EventTarget();
  desktop.electronBridge={sendMessageFromView:async({type,hostId,request})=>{
    assert.equal(type,'mcp-request');assert.equal(hostId,'local');
    desktopCalls.push(request);
    const event=new Event('message');
    Object.assign(event,{source:desktop,origin:location.origin,data:{type:'mcp-response',hostId,
      message:{id:request.id,...(request.method===failDesktop?{error:{code:-32000}}:
        request.method==='thread/list'?{result:listReply(request.params)}:answer(request))}}});
    desktop.dispatchEvent(event);
  }};
  globalThis.window=desktop;
  globalThis.location={protocol:'app:',host:'-',pathname:'/index.html',origin:'app://-'};
  const desktopPage={evaluate:(fn,arg)=>fn(arg)};
  try{
    check('desktop-rpc-routes-directly-to-the-local-id',await setDesktopThreadTitle(desktopPage,rpcOptions)&&
      desktopCalls.map(call=>call.method).join('|')==='thread/read|thread/name/set|thread/read'&&
      desktopCalls.every(call=>call.params.threadId===id));
    failDesktop='thread/read';desktopCalls.length=0;
    check('desktop-rpc-is-fallback-safe-only-before-writing',!await setDesktopThreadTitle(desktopPage,rpcOptions)&&
      desktopCalls.length===1);
    failDesktop='thread/name/set';desktopCalls.length=0;
    await assert.rejects(setDesktopThreadTitle(desktopPage,rpcOptions),/title-api-rejected/);
    check('desktop-rpc-does-not-replay-a-rejected-write',desktopCalls.length===2);
    failDesktop=null;desktopCalls.length=0;
    listReply=({cursor})=>cursor?{data:[{id:otherId,name:null}]}:{data:[{id,name:'old',preview:'not returned'}],nextCursor:'next'};
    assert.deepEqual(await listDesktopRenameTargets(desktopPage,[id,otherId]),[{id,name:'old'},{id:otherId,name:null}]);
    check('desktop-project-catalog-requests-only-active-included-ids-and-follows-cursor',desktopCalls.length===2&&
      desktopCalls.every(({method,params})=>method==='thread/list'&&String(params.includedThreadIds)===String([id,otherId])&&
        params.archived===false&&params.useStateDbOnly===true)&&desktopCalls[1].params.cursor==='next');
    listReply=()=>({data:[{id:otherId,name:'outside'}]});
    await assert.rejects(listDesktopRenameTargets(desktopPage,[id]),/catalog/);
    check('desktop-project-catalog-rejects-outside-ids',true);
    const guarded={...rpcOptions,expected:{name:'old'}};
    listReply=()=>({data:[{id,name:'old'}]});desktopCalls.length=0;
    check('desktop-project-save-rechecks-active-title-before-writing',await setDesktopThreadTitle(desktopPage,guarded)&&
      desktopCalls.map(call=>call.method).join('|')==='thread/list|thread/name/set|thread/read');
    for(const data of [[],[{id,name:'manual change'}],[{id,name:'AI：title'}]]){
      listReply=()=>({data});desktopCalls.length=0;
      await assert.rejects(setDesktopThreadTitle(desktopPage,guarded),/not-eligible/);
      assert.deepEqual(desktopCalls.map(call=>call.method),['thread/list']);
    }
    check('desktop-project-save-never-writes-if-chat-disappeared-or-title-changed',true);
  }finally{
    delete globalThis.window;delete globalThis.location;
  }

  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'better-codex-ai-rename-page-'));
  const context=await chromium.launchPersistentContext(scratch,{headless:true,executablePath:browserPath,viewport:{width:900,height:600}});
  try{
    const page=context.pages()[0];
    await page.setContent('<div data-codex-composer-root style="position:fixed;left:100px;right:100px;top:360px;height:120px"></div>');
    await page.evaluate(i18nSource);
    await page.evaluate(value=>{
      window.activeThreadId=value;
      window.__codexComposerHud={snapshot:()=>({id:window.activeThreadId,generation:7,visible:true})};
    },id);
    await page.evaluate(aiRenameSource);
    await page.evaluate(installProgressFixture);
    const requested=await page.evaluate(()=>window.__codexAiRename.request());
    const pending=await page.evaluate(()=>window.__codexAiRename.pull());
    check('page-request-binds-thread-and-generation',requested&&pending.threadId==='00000000-0000-4000-8000-000000000001'&&pending.generation===7);
    check('running-status-is-visible',await page.evaluate(()=>window.__codexAiRename.snapshot().visible&&window.__codexAiRename.snapshot().text.includes('整理会话')));
    await page.evaluate(request=>window.reportRename(request,{title:'feat：AI 重命名'}),pending);
    check('success-status-shows-applied-title',await page.evaluate(()=>window.__codexAiRename.snapshot().text==='已重命名为 feat：AI 重命名'&&!window.__codexAiRename.snapshot().busy));
    check('failure-status-explains-unavailable-chat-record',await page.evaluate(()=>{
      const bridge=window.__codexAiRename;
      bridge.request();
      window.reportRename(bridge.pull(),{phase:'failed',renamed:0,failed:1,reason:'transcript-unavailable'});
      return bridge.snapshot().text==='无法读取聊天记录，已保留原名'&&!bridge.snapshot().busy;
    }));
    await page.evaluate(({id,otherId})=>{
      window.fastRequests=[];
      window.__betterCodexRequestAiRename=requestId=>window.fastRequests.push(requestId);
      const sidebar=document.createElement('aside');
      sidebar.innerHTML=[id,otherId].map(value=>`<div data-app-action-sidebar-thread-id="local:${value}"
        data-app-action-sidebar-thread-kind="local" data-app-action-sidebar-thread-host-id="local">
        <span>聊天</span><button aria-label="聊天菜单">…</button></div>`).join('');
      document.body.append(sidebar);
      for(const row of sidebar.children){
        function open(event){
          event.preventDefault();
          document.querySelector('[role="menu"]')?.remove();
          const menu=document.createElement('div');
          menu.setAttribute('role','menu');menu.dataset.state='open';
          menu.innerHTML='<div tabindex="-1" role="menuitem" aria-keyshortcuts="R">重命名</div><div role="menuitem">置顶</div>';
          window.bindNativeMenu(row,menu,event.type==='click');
          menu.addEventListener('keydown',event=>{if(event.key==='Escape')menu.remove();});
          document.body.append(menu);
        }
        row.addEventListener('contextmenu',open);
        row.querySelector('button').addEventListener('click',open);
      }
      window.bindNativeMenu=(row,menu,click=false)=>{
        const portal={tag:4};
        if(click){
          const trigger=row.querySelector('button');
          menu.id='fixture-dropdown';
          portal.return={memoizedProps:{contentId:menu.id,triggerRef:{current:trigger}}};
        }else{
          portal.return={memoizedProps:{menuShortcuts:true,getItems:()=>[]},child:{stateNode:row,sibling:portal}};
        }
        // The real Radix menu reaches its owner through the focus, popper,
        // and desktop portal wrappers, putting the owner beyond 48 ancestors.
        let branch=portal;
        for(let i=0;i<65;i++)branch={return:branch};
        menu.__reactFiber$fixture={stateNode:menu,return:branch};
      };
    },{id,otherId});
    const otherRow=page.locator(`[data-app-action-sidebar-thread-id="local:${otherId}"]`);
    await otherRow.locator('span').click({button:'right'});
    let top=page.locator('[role="menu"] [role="menuitem"]').first();
    check('sidebar-context-menu-puts-ai-rename-with-icon-first',await top.textContent()==='AI 重命名'&&
      await top.locator('svg').count()===1);
    await page.getByRole('menuitem',{name:'重命名',exact:true}).focus();
    await page.keyboard.press('ArrowUp');
    check('sidebar-rename-can-be-reached-by-keyboard',await top.evaluate(element=>document.activeElement===element));
    await page.keyboard.press('Enter');
    const sidebarRequest=await page.evaluate(()=>{
      const requestId=window.fastRequests.pop();
      return window.__codexAiRename.pull(requestId);
    });
    check('sidebar-context-menu-binds-target-not-active-chat-and-dispatches-immediately',
      sidebarRequest.threadId===otherId&&await page.locator('[role="menu"]').count()===0);
    await page.locator(`[data-app-action-sidebar-thread-id="local:${id}"] button`).click();
    top=page.locator('[role="menu"] [role="menuitem"]').first();
    check('sidebar-ellipsis-adds-same-top-item',await top.textContent()==='AI 重命名');
    await top.click();
    const secondRequest=await page.evaluate(()=>window.__codexAiRename.pull(window.fastRequests.pop()));
    check('sidebar-ellipsis-accepts-a-second-chat-before-the-first-finishes',secondRequest?.threadId===id&&
      secondRequest.requestId!==sidebarRequest.requestId);
    check('one-failure-advances-progress-without-replacing-it-or-ending-the-other-rename',await page.evaluate(({first,second,otherId,id})=>{
      const bridge=window.__codexAiRename;
      const acknowledged=[first.requestId,second.requestId];
      // The unacknowledged sidebar job cannot be submitted twice.
      window.activeThreadId=otherId;
      const duplicate=bridge.request();
      window.reportRename(first,{phase:'running',total:2,finished:1,renamed:0,failed:1,acknowledged});
      const afterFailure=bridge.snapshot();
      window.activeThreadId=id;
      window.reportRename(first,{revision:2,total:2,finished:2,failed:1,acknowledged});
      return afterFailure.busy&&afterFailure.text==='AI 重命名：1/2'&&!duplicate&&window.fastRequests.length===0&&
        !bridge.snapshot().busy&&bridge.snapshot().text==='已重命名 1 个，跳过 0 个，失败 1 个';
    },{first:sidebarRequest,second:secondRequest,otherId,id}));
    check('fallback-polls-unclaimed-requests-in-order-without-replaying-the-fast-path',await page.evaluate(({id,otherId})=>{
      const bridge=window.__codexAiRename,thirdId='00000000-0000-4000-8000-000000000003';
      const accepted=[id,otherId,thirdId].every(threadId=>{window.activeThreadId=threadId;return bridge.request();});
      window.activeThreadId=id;
      const [first,second,third]=window.fastRequests.splice(0);
      const fast=bridge.pull(second);
      const polled=[bridge.pull()?.threadId,bridge.pull()?.threadId];
      const noMore=!bridge.pull(first)&&!bridge.pull(second)&&!bridge.pull();
      window.reportRename(fast,{total:3,finished:3,renamed:3,acknowledged:[first,second,third]});
      return accepted&&fast?.threadId===otherId&&polled.join('|')===[id,thirdId].join('|')&&noMore&&!bridge.snapshot().busy;
    },{id,otherId}));
    await page.evaluate(({id,otherId})=>{
      const row=document.querySelector('[data-app-action-sidebar-thread-id="local:'+otherId+'"]');
      const wrongRow=document.querySelector('[data-app-action-sidebar-thread-id="local:'+id+'"]');
      row.dataset.appActionSidebarThreadId='local:client-new-thread:'+id;
      const owner=conversationId=>({memoizedProps:{hostId:'local',rowRef:{current:row},conversationId}});
      row.__reactFiber$fixture={memoizedProps:{hostId:'local',rowRef:{current:wrongRow},
        conversationId:'00000000-0000-4000-8000-000000000004'},
        return:{...owner(otherId),return:owner(otherId)}};
    },{id,otherId});
    const aliasedRow=page.locator('[data-app-action-sidebar-thread-id^="local:client-new-thread:"]');
    await aliasedRow.locator('span').click({button:'right'});
    check('temporary-sidebar-key-still-displays-the-action-first',await top.textContent()==='AI 重命名');
    await top.click();
    const aliasedRequest=await page.evaluate(()=>{
      const bridge=window.__codexAiRename,request=bridge.pull();
      window.reportRename(request,{title:'feat：AI 重命名'});
      return request;
    });
    check('temporary-sidebar-key-binds-only-the-owning-component-session',aliasedRequest.threadId===otherId);
    await aliasedRow.evaluate(row=>{
      row.__reactFiber$fixture.return.return.memoizedProps.conversationId='00000000-0000-4000-8000-000000000003';
    });
    await aliasedRow.locator('button').click();
    check('ambiguous-sidebar-alias-keeps-the-native-menu-unchanged',await top.textContent()==='重命名');

    // An unrelated menu with the same shortcut cannot consume the sidebar
    // action, and genuine menus need no fresh DOM event to be decorated.
    await page.evaluate(value=>{
      document.querySelector('[role="menu"]')?.remove();
      const make=()=>{
        const node=document.createElement('div');node.setAttribute('role','menu');node.dataset.state='open';
        node.innerHTML='<div role="menuitem" aria-keyshortcuts="R">重命名</div>';
        return node;
      };
      const other=make();other.id='unrelated-menu';document.body.append(other);
      const sidebar=make();sidebar.id='sidebar-menu';
      window.bindNativeMenu(document.querySelector('[data-app-action-sidebar-thread-id="local:'+value+'"]'),sidebar);
      document.body.append(sidebar);
    },id);
    const owned=page.locator('#sidebar-menu');
    check('menu-owned-by-a-sidebar-row-is-decorated-without-an-opening-event',
      await owned.locator('[role="menuitem"]').first().textContent()==='AI 重命名');
    check('same-shortcut-outside-the-sidebar-is-not-decorated',
      await page.locator('#unrelated-menu [data-bc-sidebar-ai-rename]').count()===0);
    await page.evaluate(value=>{
      const trigger=document.querySelector(`[data-app-action-sidebar-thread-id="local:${value}"] button`);
      trigger.id='native-popover-trigger';
      trigger.setAttribute('aria-haspopup','menu');
      trigger.setAttribute('aria-controls','native-popover');
      const menu=document.createElement('div');menu.id='native-popover';
      menu.setAttribute('role','menu');menu.dataset.state='open';
      menu.setAttribute('aria-labelledby',trigger.id);
      menu.innerHTML='<div role="menuitem" aria-keyshortcuts="R">重命名</div>';
      document.body.append(menu);
      const unrelated=menu.cloneNode(true);
      unrelated.id='another-popover';
      document.body.append(unrelated);
    },id);
    check('native-popover-uses-reciprocal-trigger-relationship-without-react-fiber',
      await page.locator('#native-popover [role="menuitem"]').first().textContent()==='AI 重命名'&&
      await page.locator('#another-popover [data-bc-sidebar-ai-rename]').count()===0);
    await owned.evaluate(menu=>{menu.dataset.state='closed';});
    check('closed-menu-drops-its-old-binding',await owned.locator('[data-bc-sidebar-ai-rename]').count()===0);
    await owned.evaluate(menu=>{menu.dataset.state='open';});
    check('reused-menu-node-gets-its-binding-on-reopen',await owned.locator('[data-bc-sidebar-ai-rename]').count()===1);
    await owned.evaluate(menu=>{
      const native=menu.querySelector('[aria-keyshortcuts="R"]').cloneNode(true);
      menu.replaceChildren(native);
    });
    check('native-menu-rerender-restores-the-action-once-at-the-top',
      await owned.locator('[role="menuitem"]').first().textContent()==='AI 重命名'&&
      await owned.locator('[data-bc-sidebar-ai-rename]').count()===1);
    const projectPage=await context.newPage();
    await projectPage.route('https://fixture.invalid/**',route=>route.fulfill(route.request().url().endsWith('.js')?
      {contentType:'text/javascript',body:`export const __webpack_require__={c:{module:{exports:{
        A2(){}, Nj(){}, Uz(){}, Iy(){}, TB(key){return key==='client-thread-bindings-v1'?{'client-new-thread:${third}':'${otherId}'}:null;}
      }}}};`}:{contentType:'text/html',body:'<script type="module" src="/assets/fixture.js"></script>'}));
    await projectPage.goto('https://fixture.invalid/');
    await projectPage.evaluate(i18nSource);
    await projectPage.evaluate(aiRenameSource);
    await projectPage.evaluate(installProgressFixture);
    const linkedId='g-p-'+fourth.replaceAll('-','');
    await projectPage.evaluate(({id,third,fourth,inactive,linkedId})=>{
      for(const [heading,projectId,group] of [
        ['local',id,{group:{projectId:id,threadKeys:[`local:${fourth}`]}}],
        ['linked',linkedId,{project:{gizmo:{id:linkedId}},linkedLocalProjectId:id,
          localThreadKeys:[`local:${id}`,`local:client-new-thread:${third}`,`local:${id}`,`remote:${inactive}`]}],
        ['remote',fourth,{group:{projectId:fourth,threadKeys:[`local:${inactive}`]}}],
      ]){
        const outer=document.createElement('div');
        outer.dataset.sidebarProjectKind=heading==='remote'?'remote':'local';
        outer.innerHTML=`<div data-app-action-sidebar-project-row data-app-action-sidebar-project-id="${projectId}">
          <button>${heading}</button></div>`;
        const row=outer.firstElementChild;
        row.__reactFiber$fixture={stateNode:row,return:{memoizedProps:group}};
        row.querySelector('button').onclick=()=>{
          document.querySelector('[role="menu"]')?.remove();
          const menu=document.createElement('div');
          menu.setAttribute('role','menu');menu.dataset.state='open';
          menu.innerHTML='<div role="menuitem" tabindex="-1">置顶</div><div role="menuitem">编辑</div>';
          menu.__reactFiber$fixture={stateNode:menu,return:{tag:4,return:{
            memoizedProps:{trigger:'click',preserveBrowserContextMenu:true,getItems:()=>[]},return:{stateNode:row}
          }}};
          menu.onkeydown=event=>{if(event.key==='Escape')menu.remove();};
          document.body.append(menu);
        };
        document.body.append(outer);
      }
    },{id,third,fourth,inactive,linkedId});
    const projectTop=projectPage.locator('[role="menu"] [role="menuitem"]').first();
    await projectPage.getByRole('button',{name:'remote'}).click();
    check('project-menu-does-not-decorate-unproven-nonlocal-groups',await projectTop.textContent()==='置顶');
    await projectPage.getByRole('button',{name:'local'}).click();
    check('local-project-menu-adds-batch-action-without-native-rename-item',await projectTop.textContent()==='批量 AI 重命名');
    await projectTop.click();
    const getProject=async()=>{
      const bridge=window.__codexAiRename,request=bridge.pull();
      return {...request,...await bridge.projectTargets(request.requestId)};
    };
    const localRequest=await projectPage.evaluate(getProject);
    check('local-project-menu-enqueues-unmounted-member-without-expanding',localRequest.kind==='project'&&
      localRequest.projectId===id&&String(localRequest.threadIds)===fourth&&await projectPage.locator('[role="menu"]').count()===0);
    await projectPage.evaluate(request=>window.reportRename(request,{phase:'running',project:true,total:10,finished:3,renamed:3}),localRequest);
    await projectPage.getByRole('button',{name:'linked'}).click();
    await projectTop.click();
    await projectPage.waitForFunction(()=>window.__codexAiRename.snapshot().busy);
    const linkedRequest=await projectPage.evaluate(getProject);
    check('linked-project-menu-resolves-hidden-alias-and-deduplicates-native-group',linkedRequest.projectId===linkedId&&
      String(linkedRequest.threadIds)===String([id,otherId])&&linkedRequest.unresolved===0);
    check('progress-grows-with-appended-batch-and-single-and-ignores-late-messages',
      await projectPage.evaluate(({first,second,id})=>{
        const bridge=window.__codexAiRename;
        window.__codexComposerHud={snapshot:()=>({id})};
        bridge.request();
        const third=bridge.pull();
        const adding=bridge.snapshot().text;
        const send=(revision,changes)=>window.reportRename(first,{revision,project:true,...changes});
        send(2,{phase:'running',total:12,finished:3,renamed:3,acknowledged:[first.requestId,second.requestId]});
        const grew=bridge.snapshot().text;
        // An earlier terminal snapshot cannot close a run with another admission pending.
        send(3,{total:12,finished:12,renamed:12,acknowledged:[first.requestId,second.requestId]});
        const waiting=bridge.snapshot();
        const acknowledged=[first.requestId,second.requestId,third.requestId];
        send(4,{phase:'running',total:13,finished:12,renamed:12,acknowledged});
        send(2,{phase:'running',total:12,finished:3,renamed:3});
        const latest=bridge.snapshot().text;
        send(5,{total:13,finished:13,renamed:12,failed:1,acknowledged});
        return [second,third].every(request=>request.runId===first.runId)&&adding.startsWith('AI 重命名：3/10')&&
          grew.startsWith('AI 重命名：3/12')&&waiting.busy&&waiting.text.includes('正在添加')&&
          latest==='AI 重命名：12/13'&&!bridge.snapshot().busy&&bridge.snapshot().text==='已重命名 12 个，跳过 0 个，失败 1 个';
      },{first:localRequest,second:linkedRequest,id}));
    await projectPage.close();
    await page.evaluate(()=>window.__codexAiRename.remove());
    check('page-module-cleans-up',await page.locator('[data-bc-ai-rename-root],[id="better-codex-ai-rename-style"],[data-bc-sidebar-ai-rename]').count()===0);
  }finally{
    await context.close();
    fs.rmSync(scratch,{recursive:true,force:true});
  }
  console.log(JSON.stringify({passed:results.length}));
})().catch(error=>{console.error(error);process.exitCode=1;});
