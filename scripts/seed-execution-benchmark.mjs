import {createReviewServer} from "../dist/review-server.js";
import {setTimeout as delay} from "node:timers/promises";

// Independently authored training tests, not the benchmark cases or oracle.
// These tests only exercise the fixed local synthetic application.
const click=name=>({kind:"click",target:{by:"role",role:"button",name}});
const heading=name=>({kind:"assert-visible",target:{by:"role",role:"heading",name},provenance:"requirements"});
const training=[
 {entry:"/orders",actions:[{kind:"click",target:{by:"intent",value:"Open order"}},click("Review delivery"),heading("Delivery details")]},
 {entry:"/account",actions:[click("Open settings"),heading("Account settings")]},
 {entry:"/catalogue",actions:[heading("Product catalogue"),click("Open filters"),heading("Filter options")]}
];
async function post(url,path,body,expected){
 const response=await fetch(url+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const data=await response.json();
 if(response.status!==expected)throw Error("Synthetic training API rejected "+path+" ("+response.status+"): "+JSON.stringify(data).slice(0,1500));
 return data;
}
export async function seedExecutionBenchmark(workspace,origin,browser){
 const server=await createReviewServer(workspace,browser,undefined,undefined,false,{experimentalMemory:true});
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
 const url="http://127.0.0.1:"+server.address().port;
 let controls=0,transitions=0,approvedSteps=0;
 try{
  for(const [i,flow] of training.entries()){
   const baseURL=origin+flow.entry;
   const definition={schemaVersion:1,id:"training-"+i,title:"Independent training "+i,version:1,steps:[
    {id:"open",description:"Open training page",action:{kind:"navigate",url:baseURL}},
    ...flow.actions.map((action,j)=>({id:"training-"+j,description:action.kind+" "+(action.target.name??action.target.value),action}))
   ]};
   const saved=await post(url,"/api/save",{baseURL,testName:definition.title,definition},200);
   const job=await post(url,"/api/run",{id:saved.id,baseURL,timeoutMs:5000},202);
   let result;
   const deadline=Date.now()+30000;
   while(Date.now()<deadline){
    const response=await fetch(url+"/api/runs/"+job.id,{signal:AbortSignal.timeout(5000)});
    result=await response.json();
    if(result.state!=="running")break;
    await delay(100);
   }
   if(result?.state!=="finished"||result.report?.status!=="passed")throw Error("Independent synthetic training execution failed: "+JSON.stringify({state:result?.state,status:result?.report?.status,steps:result?.report?.steps?.map(s=>({id:s.id,status:s.status,error:s.error}))}).slice(0,2000));
   const candidates=(result.learningCandidates??[]).filter(c=>c.status==="new"||c.status==="stale");
   if(!candidates.length)throw Error("Training produced no eligible evidence");
   controls+=candidates.filter(c=>c.control&&c.controlStatus!=="known").length;
   transitions+=candidates.filter(c=>c.transition&&c.transitionStatus!=="known").length;
   // Explicit fixture-authored approval via the actual production API.
   const ids=candidates.map(c=>c.stepId);
   const receipt=await post(url,"/api/learning/approve",{runId:job.id,stepIds:ids},200);
   if(receipt.retainedStepIds?.length!==ids.length)throw Error("Training approval incomplete");
   approvedSteps+=ids.length;
  }
  return {source:"independently authored synthetic execution with explicit fixture approval",runs:training.length,approvedSteps,controls,transitions};
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
