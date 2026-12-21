import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {writeFile,mkdir,readFile} from "node:fs/promises";
import {join} from "node:path";
import {publicSpecifications} from "../dist/api/transport.js";
export const entries=[
  {
    "name": "petstore",
    "source": "https://petstore3.swagger.io/api/v3/openapi.json",
    "base": "https://petstore3.swagger.io/api/v3",
    "sha": "00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82"
  },
  {
    "name": "fake",
    "source": "https://fakerestapi.azurewebsites.net/swagger/v1/swagger.json",
    "base": "https://fakerestapi.azurewebsites.net",
    "sha": "c0367244f8cee7dd83856af17c4aa2027112cf77bc282047d613914804c32aa4"
  },
  {
    "name": "dummy",
    "source": "https://dummyjson.com/openapi.json",
    "base": "https://dummyjson.com",
    "sha": "5e704f33a5591f161d3d3db67cac407ab63bb0847382614a8be3206f816a80ce"
  },
  {
    "name": "bin",
    "source": "https://httpbin.org/spec.json",
    "base": "https://httpbin.org",
    "sha": "f31c8befba8bf58b24782b66c4aefacd889014cb4f00a822380d6ebfafdbedab"
  },
  {
    "name": "expand",
    "source": "https://practice.expandtesting.com/api/api-docs/swagger-ui-init.js",
    "base": "https://practice.expandtesting.com/api",
    "sha": "9ec1fba13d5a83d3da95a1a7f12421973729fa9705c18a3043310429d7284f65"
  }
];
export const candidate="20a2481ffe509fa7251e608fadb0dbf4f3dd39d0";
export const temp=join(process.env.RUNNER_TEMP,"isolated-external");
export const out="validation";
export const hash=b=>createHash("sha256").update(b).digest("hex");
export const save=(key,d)=>writeFile(out+"/"+key+".json",JSON.stringify(d,null,2));
export const bytesFor=async e=>{
  const bytes=await readFile(join(temp,e.name+".json"));
  assert.equal(hash(bytes),e.sha);
  return bytes;
};
if(process.argv[2]==="--documents"){
  await mkdir(out,{recursive:true});await mkdir(temp,{recursive:true});
  const read=publicSpecifications(entries.map(e=>e.source));
  const receipts=[];
  for(const e of entries){
    // Licensed, byte-identical local Petstore file reduces external traffic.
    const bytes=e.name==="petstore"?await readFile("examples/api-specifications/public/petstore-v3.json"):await read(e.source);
    const digest=hash(bytes);
    receipts.push({...e,digest,time:new Date().toISOString(),localSnapshot:e.name==="petstore"});
    await save("receipts",receipts);
    assert.equal(digest,e.sha,"Specification changed");
    await writeFile(join(temp,e.name+".json"),bytes);
    console.log("Confirmed",e.name,digest);
  }
}
