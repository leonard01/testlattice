import {createServer} from "node:http";
import {pathToFileURL} from "node:url";

const choices = ["stock","enabled","eligible","member","delivery","collection","duplicate"] as const;
export type ShopState = Partial<Record<typeof choices[number],boolean>>;

// Only the setup form changes the starting state. Each fresh GET has a new,
// unauthenticated cart. The effect log is for independent fixture assertions.
export function createConditionalFixture() {
  let state:ShopState={stock:true,enabled:true,eligible:true,delivery:true};
  const effects:string[]=[];
  const server=createServer((req,res)=>{
    const url=new URL(req.url || "/","http://127.0.0.1");
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Type","text/html; charset=utf-8");
    if (url.pathname==="/setup" && req.method==="POST") {
      if (req.headers.origin!=="http://"+req.headers.host) {res.writeHead(403).end();return;}
      let body="";
      req.on("data",chunk=>{if(body.length<256) body+=String(chunk).slice(0,256);});
      req.on("end",()=>{
        const values=new URLSearchParams(body);
        state=Object.fromEntries(choices.map(k=>[k,values.has(k)]));
        effects.length=0;
        res.writeHead(303,{Location:"/setup"}).end();
      });
      return;
    }
    const header=`<!doctype html><meta charset="utf-8"><title>Practice store</title>
      <style>body{font:18px system-ui;max-width:46rem;margin:5vh auto;padding:1rem;color:#20334c}
      label,button{display:block;font:inherit;padding:.5rem;margin:.3rem}button{border:1px solid;border-radius:.5rem}</style>`;
    if(url.pathname==="/setup") {
      res.end(header+'<h1>Practice store settings</h1><form method="post">'+choices.map(k=>
        '<label><input type="checkbox" name="'+k+'" '+(state[k]?"checked":"")+'>'+k+'</label>').join("")+
        '<button>Apply and reset log</button></form><a href="/">Open shop</a><p>Effects · '+effects.join(", ")+'</p>');
      return;
    }
    if(url.pathname==="/effect") {
      const action=url.searchParams.get("action");
      if(action && ["reserve","notify","continue"].includes(action)) effects.push(action);
      res.writeHead(204).end();
      return;
    }
    if(url.pathname!=="/") {res.writeHead(404).end();return;}
    const check=(key:keyof ShopState,label:string)=>'<label><input type="checkbox" id="'+key+'" '+(state[key]?"checked":"")+'>'+label+'</label>';
    res.end(header+`<h1>Practice store</h1>
      ${check("stock","In stock")}${state.duplicate?check("stock","In stock"):""}
      ${check("eligible","Eligible")}${check("member","Member")}
      ${check("delivery","Delivery")}${check("collection","Collection")}
      <label>Quantity<input id="quantity" type="text" value="0"></label>
      <button type="button" id="buy" ${state.enabled?"":"disabled"}>Buy now</button>
      <button type="button" id="reserve">Reserve item</button>
      <button type="button" id="notify">Notify me</button>
      <button type="button" id="continue">Finish visit</button>
      <p id="result" role="status">Ready</p>
      <script>
        for (const id of ["reserve","notify","continue"]) {
          document.getElementById(id).onclick=()=>{
            document.getElementById("result").textContent={reserve:"Reserved",notify:"Waitlisted",continue:"Visit complete"}[id];
            fetch("/effect?action="+id);
          };
        }
      </script>`);
  });
  return Object.assign(server,{effects,configure(next:ShopState){ state=next; effects.length=0; }});
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  createConditionalFixture().listen(3204,"127.0.0.1",()=>console.log("Practice store http://127.0.0.1:3204/setup"));
