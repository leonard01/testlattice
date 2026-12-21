// Six independent dimensions with 5^6 valid states. No running service.
export function capacityFile() {
  const properties = Object.fromEntries(["zone","delivery","priority","package","window","channel"]
    .map(name => [name,{type:"string",enum:["A","B","C","D","E"]}]));
  const body = {type:"object",required:Object.keys(properties),properties};
  const spec = {swagger:"2.0",host:"capacity.example.invalid",info:{title:"Capacity fixture",version:"1"},
    paths:{"/options":{post:{parameters:[{in:"body",name:"input",required:true,schema:body}],
      responses:{"204":{description:"Accepted"}}}}}};
  return {kind:"file",name:"capacity.json",bytes:Buffer.from(JSON.stringify(spec))};
}
