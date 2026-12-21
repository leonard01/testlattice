import {createServer} from "node:http";
import {once} from "node:events";
import {channel} from "node:diagnostics_channel";

// One local, synthetic record. Only the create and matching read routes are granted.
export const specification={openapi:"3.0.3",info:{title:"Item verification",version:"1.0"},paths:{
  "/items":{post:{requestBody:{required:true,content:{"application/json":{schema:{type:"object",required:["name"],
    properties:{name:{type:"string",enum:["sample","alternate"]}}}}}},responses:{"201":{description:"Created"},"400":{description:"Rejected"}}}},
  "/items/{id}":{get:{parameters:[{name:"id",in:"path",required:true,schema:{type:"integer",enum:[17]}}],
    responses:{"200":{description:"Saved item"},"404":{description:"No saved item"}}}}
}};
export async function startItems(port) {
  let saved;
  const server=createServer(async (req,res)=>{
    const path=req.method+" "+req.url;
    if(req.headers.origin) {res.writeHead(403);res.end();return;}
    function send(status,body) {
      channel("testlattice.items").publish({path,status,stored:!!saved});
      res.writeHead(status,{"content-type":"application/json"});
      res.end(JSON.stringify(body));
    }
    if(path==="POST /items") {
      let data="";
      try {
        for await(const chunk of req) {
          data+=chunk;
          if(data.length>65536) throw Error();
        }
        const {name}=JSON.parse(data);
        if(!["sample","alternate"].includes(name)) throw Error();
        saved={id:17,name};
        return send(name==="alternate"?200:201,saved);
      } catch {return send(400,{error:"Use a sample item"});}
    }
    if(path==="GET /items/17" && saved) return send(200,saved);
    if(path==="GET /items/500") return send(500,{error:"Synthetic failure"});
    if(path==="GET /items/408") return setTimeout(()=>send(404,{}),1500);
    send(404,{});
  });
  server.listen(port,"127.0.0.1");
  await once(server,"listening");
  return {server,operations:["POST /items","GET /items/{id}"],faults:new Set(),
    close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
