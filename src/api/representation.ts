import type {ApiRequest} from "./contracts.js";
import type {Operation} from "./spec-model.js";

type Response=Operation["responses"][string];
export const jsonMedia=(type:string)=>type==="application/json"||type.endsWith("+json");

// The response branch is selected by the documented status before applying a condition.
// Old catalogues carry no media metadata and keep their original assertion semantics.
export function representation(response:Response,request?:ApiRequest) {
  const {media,condition}=response;
  if(!media?.length) return undefined;
  if(media.length===1) return media[0];
  if(condition && request){
    const supplied=request.parameters.some(p=>p.in===condition.in && p.name===condition.name);
    const expected=supplied?condition.present:condition.absent;
    if(expected && media.includes(expected)) return expected;
  }
  // A single explicitly supplied Accept value can narrow the documented alternatives.
  const accept=request?.parameters.filter(p=>p.in==="header" && p.name.toLowerCase()==="accept");
  if(accept?.length===1 && typeof accept[0].value==="string"){
    const type=accept[0].value.trim().toLowerCase();
    if(media.includes(type)) return type;
  }
  return undefined;
}

export function ambiguous(response:Response,request?:ApiRequest){
  return !!response.media?.includes("text/html") && response.media.length>1 && !representation(response,request);
}

export function bodyCheck(response:Response,request?:ApiRequest) {
  const expected=representation(response,request);
  if(expected && !jsonMedia(expected) || ambiguous(response,request)) return "representation";
  if(response.schema) return "schema";
  return response.media?.length?"representation":undefined;
}
