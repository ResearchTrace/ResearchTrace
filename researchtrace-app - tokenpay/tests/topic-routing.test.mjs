import test from 'node:test';
import assert from 'node:assert/strict';
import { withModules } from './harness.mjs';
await withModules(async ({load})=>{
  const {resolveTaskIntent,TOPIC_PROMPT}=await load('lib/task-router');
  const route=async(text,awaitingTopic=false)=>(await resolveTaskIntent(text,{allowLlm:false,awaitingTopic})).intent;
  await test('research topics route without a model or a domain dictionary', async t=>{
    const net=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected')});
    for(const [text,query] of [
      ['想找找有关煤矿机电的课题','煤矿机电'],['我想研究乡村养老相关的','乡村养老'],
      ['我想研究一下关于老龄化的相关课题','老龄化'],['想研究 LLM Agent 相关','LLM Agent'],
      ['能推荐几个与医疗影像相关的研究方向吗？','医疗影像'],['煤矿安全有哪些研究方向？','煤矿安全'],
      ['我想研究大语言模型在教育中的应用','大语言模型在教育中的应用'],['我想找找有关于养老的课题','养老'],
      ['想找找关于AI的课题，然后生成大纲','AI'],['我想研究无人机相关的，有什么好的课题吗','无人机'],
      ['我想研究的是储能','储能'],['我想做关于碳排放的研究','碳排放']]) {
      const r=await resolveTaskIntent(text,{allowLlm:true});assert.deepEqual(r.intent,{v:1,action:'search',scope:'external',query},text);
    }
    assert.equal(net.mock.callCount(),0);
  });
  await test('an empty topic invites a follow-up, without taking over later commands',async()=>{
    for(const input of ['想找个课题','我想研究','我想研究什么好','帮我推荐几个课题']) assert.equal((await route(input)).message,TOPIC_PROMPT,input);
    assert.equal((await route('社区养老',true)).query,'社区养老');
    assert.equal((await route('打开设置',true)).action,'navigate');
    assert.equal((await route('运行全流程',true)).action,'run_stage');
    assert.equal((await route('我想在文献库里找找有关机器人的课题')).scope,'library');
  });
  await test('questions, refusals and URLs do not launch searches',async()=>{
    for (const input of ['我想研究煤矿安全，可行吗？','我不想研究无人机','我想研究无人机但不要搜索','什么是大语言模型？','我想研究 https://example.com','你好']) assert.equal((await route(input)).action,'clarify',input);
  });
});
