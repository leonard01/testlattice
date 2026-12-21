import type {ApiRequest} from "./contracts.js";
import type {Operation} from "./spec-model.js";

type Response=Operation["responses"][string];
export const jsonMedia=(type:string)=>type==="application/json"||type.endsWith("+json");
export const mediaWarning="Media type only. Response body contents remain unverified.";
const token="[A-Za-z0-9!#$%&'+.^_|~"+String.fromCharCode(96)+"-]+";
const concrete=new RegExp("^"+token+"/"+token+"$");
const parameter=new RegExp('^\\s*'+token+'\\s*=\\s*(?:'+token+'|"[^"\\r\\n]*")\\s*$');

// A response must give one concrete type, never a list or a wildcard.
// Parameters are checked for syntax only. Version matching remains unsupported.
export function contentType(headers:ReadonlyArray<readonly [string,string]>){
  const values=headers.filter(([k])=>k.toLowerCase()==="content-type");
  if(values.length!==1 || /[\r\n]/.test(values[0][1])) return;
  const [base,...params]=values[0][1].split(";");
  const type=base.trim().toLowerCase();
  return concrete.test(type)&&params.every(p=>parameter.test(p))?type:undefined;
}
export function allows(types:string[],actual:string){
  return types.some(m=>m===actual || m.endsWith("/*") && actual.startsWith(m.slice(0,-1)));
}

// Bind only a single enum selector whose complete vocabulary maps uniquely
// to documented media. Do not turn arbitrary parameter defaults into metadata.
export function formatSelector(name:string,values:unknown[],fallback:unknown,media:string[]){
  if(!/^(type|format)$/i.test(name) || !values.length || media.length<2) return;
  const options:{value:string;type:string}[]=[];
  for(const value of values){
    if(typeof value!=="string" || !/^[a-z0-9-]{1,32}$/i.test(value)) return;
    const format=value.toLowerCase().replace(/^jpg$/,"jpeg");
    const matches=media.filter(m=>m.split("/")[1]?.split("+")[0]===format);
    if(matches.length!==1) return;
    options.push({value,type:matches[0]});
  }
  return {name,options,fallback:options.find(o=>o.value===fallback)?.type};
}

// An empty intersection is a material contradiction, never a licence to
// substitute all alternatives. Legacy contracts have no media selection.
export function applicableMedia(response:Response,request?:ApiRequest){
  const {media,condition,format}=response;
  if(!media?.length) return;
  let types=media.filter(m=>concrete.test(m)||/^[a-z0-9-]+\/\*$/.test(m));
  if(!request) return types;
  if(condition){
    const supplied=request.parameters.some(p=>p.in===condition.in && p.name===condition.name);
    const expected=supplied?condition.present:condition.absent;
    if(expected) types=types.filter(m=>m===expected);
  }
  if(format){
    const values=request.parameters.filter(p=>p.in==="query" && p.name===format.name);
    if(!format.options.length || values.length>1) return [];
    const value=values[0];
    const type=value?format.options.find(o=>o.value===value.value)?.type:format.fallback;
    if(value || type) types=types.filter(m=>m===type);
  }
  const accept=request.parameters.filter(p=>p.in==="header" && p.name.toLowerCase()==="accept");
  if(accept.length){
    const type=String(accept[0].value).trim().toLowerCase();
    if(accept.length!==1) return [];
    if(type==="*/*") return types;
    if(/^[a-z0-9-]+\/\*$/.test(type)) return types.filter(m=>m.startsWith(type.slice(0,-1)));
    return concrete.test(type)&&allows(types,type)?[type]:[];
  }
  return types;
}

export function ambiguous(response:Response,request?:ApiRequest,partial=false){
  const types=applicableMedia(response,request);
  if(!types) return false;
  return !types.length || types.length>1 &&
    (types.includes("text/html") || (!partial && !response.schema));
}

export function bodyCheck(response:Response,request?:ApiRequest,partial=false) {
  const types=applicableMedia(response,request);
  if(types && (!types.some(jsonMedia) || ambiguous(response,request,true) || (partial && types.some(m=>!jsonMedia(m))))) return "representation";
  if(response.schema) return "schema";
  return response.media?.length?"representation":undefined;
}

export function mediaOnly(response:Response,request?:ApiRequest,partial=false){
  return bodyCheck(response,request,partial)==="representation" &&
    !!applicableMedia(response,request)?.some(type=>!jsonMedia(type));
}
