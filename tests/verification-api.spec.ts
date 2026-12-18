import {test,expect} from "@playwright/test";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {randomUUID} from "node:crypto";
import {createServer} from "node:http";
import {createReviewServer} from "../src/review-server.js";
import {createVerificationSessions} from "../src/verification-session.js";
import {listen} from "./visual-fixture.js";

// These tests own only transient application contexts. Playwright Test's
// automatic on-close capture waits for rendering on the intentionally
// stalled document and would retain application evidence outside Verify.
test.use({screenshot:"off",trace:"off"});

const sample=async()=>JSON.parse(await readFile("examples/add-task.json","utf8"));

test("G6-T15,18–20,27–28,31 real browser cancellation, concurrency and namespace boundaries",async({browser,request})=>{
  const root=await mkdtemp(join(tmpdir(),"g6-"));
  const server=await createReviewServer(root,browser);
  const contacts:string[]=[];
  const site=createServer((req,res)=>{
    contacts.push(req.url!);
    res.setHeader("Content-Type","text/html");
    res.end('<p role="status">Ready</p>');
  });
  try {
    const app=await listen(server),baseURL=await listen(site)+"/";
    const definition=await sample();
    const session=randomUUID(),source={baseURL,definition},scope={kind:"entire"};
    const post=(path:string,data:unknown)=>request.post(app+"/api/"+path,{data,headers:{Origin:app}});
    const send=(op:string,data={})=>post("verification/"+op,{session,...data});
    const list=async()=>(await (await send("list")).json()).attempts;
    const approval=async()=>{
      const review=await send("plan",{source,scope});
      expect(review.headers()["cache-control"]).toBe("no-store");
      return {source,scope,confirm:true,receipt:(await review.json()).receipt};
    };
    const first=await approval();
    expect((await send("start",{...first,confirm:false})).ok()).toBeFalsy();
    const bad=structuredClone(source);
    bad.definition.steps[2].action.target.value="Password";
    bad.definition.steps[2].action.value="synthetic-private-only";
    const rejected=await send("plan",{source:bad,scope});
    expect(rejected.ok()).toBeFalsy();
    expect(await rejected.text()).not.toContain("synthetic-private-only");
    expect(contacts).toEqual([]);
    const count=browser.contexts().length;
    const approved=await approval();
    const start=await send("start",approved);
    expect(start.status()).toBe(202);
    const {id}=await start.json();
    definition.steps[1].action.expected="Ready";
    await expect.poll(async()=> (await list())[0].results[1].state).toBe("running");
    expect((await list())[0].plan.rows[1].expected).toBe("0 tasks, 0 completed");
    expect((await send("start",await approval())).ok()).toBeFalsy();
    expect((await send("clear")).ok()).toBeFalsy();
    expect((await send("cancel",{id:randomUUID()})).ok()).toBeFalsy();
    expect((await send("cancel",{id})).ok()).toBeTruthy();
    await expect.poll(async()=> (await list())[0].verdict).toBe("cancelled");
    const [cancelled]=await list();
    expect(browser.contexts()).toHaveLength(count);
    for (const token of [id,approved.receipt]) {
      expect((await post("run",{id:token,baseURL})).ok()).toBeFalsy();
      expect((await post("visual-drafts/approve",{receipt:token})).ok()).toBeFalsy();
      expect((await post("save",{id:token,baseURL})).ok()).toBeFalsy();
      expect((await request.get(app+"/api/runs/"+token+"/graph")).ok()).toBeFalsy();
    }
    expect((await list())[0]).toEqual(cancelled);
    expect((await (await request.get(app+"/api/history")).json()).overallTotal).toBe(0);
    await send("clear");
    expect(await list()).toEqual([]);
    expect(contacts.filter(s=>s==="/")).toHaveLength(1);
  } finally {
    server.close();site.close();
    await rm(root,{recursive:true,force:true});
  }
});

test("G6-T25,31 inspection expiry, late events, lost browser and restart cleanup",async({browser})=>{
  let now=1,locked=false;
  const sources={graphical:async()=>{throw Error();},flow:async()=>{throw Error();}};
  const lock=()=>{locked=true;return ()=>{locked=false;};};
  // Expire the actual in-flight document request. A context can appear in
  // browser.contexts() before Playwright has finished opening its first page.
  const site=createServer();
  const arrival=new Promise<void>(done=>site.once("request",()=>done()));
  const baseURL=await listen(site)+"/";
  const session=randomUUID(),scope={kind:"entire"},source={definition:await sample(),baseURL};
  const workspace=createVerificationSessions(sources,browser,lock,()=>now);
  const {handle}=workspace;
  const count=browser.contexts().length;
  try {
    const review=await handle("plan",{session,source,scope});
    await handle("start",{session,source,scope,receipt:review.receipt,confirm:true});
    await arrival;
    expect(browser.contexts()).toHaveLength(count+1);
    now+=3600001;
    expect((await handle("list",{session,source})).expired).toBeTruthy();
    await expect.poll(()=>locked).toBe(false);
    expect(browser.contexts()).toHaveLength(count);
    expect((await handle("list",{session})).attempts).toEqual([]);
    const fail=createVerificationSessions(sources,browser,lock,()=>now);
    try {
      expect((await fail.handle("list",{session})).attempts).toEqual([]);
      const dead={...source,baseURL};
      const plan=await fail.handle("plan",{session,source:dead,scope});
      await new Promise<void>(done=>site.close(()=>done()));
      await fail.handle("start",{session,source:dead,scope,receipt:plan.receipt,confirm:true});
      await expect.poll(()=>locked).toBe(false);
      const result=(await fail.handle("list",{session})).attempts![0];
      expect(result.verdict).toBe("execution error");
      expect(result.results[0].state).toBe("execution-error");
      expect(JSON.stringify(result)).not.toContain("page.goto");
      now+=3600001;
      expect((await fail.handle("list",{session,source})).attempts).toEqual([]);
    } finally {fail.close();}
  } finally {
    workspace.close();site.closeAllConnections();site.close();
  }
});
