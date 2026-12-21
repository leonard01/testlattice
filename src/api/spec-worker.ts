import {parentPort,workerData} from "node:worker_threads";
import {formatSelector} from "./representation.js";
import {parseDocument} from "yaml";
import {RE2JS} from "re2js";
import {catalogue, confidentialResponseKey, sensitiveKey, type Catalogue, type Operation, type Shape} from "./spec-model.js";

type Dict = Record<string,unknown>;
function fail(message:string):never { throw new Error(message); }
function object(v:unknown): v is Dict { return v !== null && typeof v === "object" && !Array.isArray(v); }
function map(v:unknown):Dict {
  return object(v) ? v : fail("Expected a mapping in the specification.");
}
function entries(v:unknown) { return Object.entries(v === undefined ? {} : map(v)); }
function array(v:unknown):unknown[] {
  return v === undefined ? [] : Array.isArray(v) ? v : fail("Expected a parameter or server list.");
}
function string(v:unknown) {
  return typeof v === "string" && v.trim() ? v : fail("Expected a nonempty name, path or URL.");
}
function parseSource(text:string, json:boolean):Dict {
  if (json || text.trimStart().startsWith("{")) {
    try { JSON.parse(text); } catch { fail("Malformed JSON. Check quotes, braces and commas."); }
  }
  const doc = parseDocument(text,{schema:"core",strict:true,uniqueKeys:true,stringKeys:true});
  if (doc.errors.length || doc.warnings.length) fail("Invalid YAML or JSON. Check duplicate keys, indentation and tags.");
  let root;
  try { root = doc.toJS({maxAliasCount:0}); } catch { fail("YAML aliases are disabled."); }
  let nodes = 0;
  function inspect(v:unknown, depth:number) {
    if (depth > 48 || ++nodes > 50000) fail("Specification nesting or node limit exceeded.");
    if (Array.isArray(v)) for (const item of v) inspect(item,depth+1);
    else if (object(v)) for (const [key,item] of Object.entries(v)) {
      if (["__proto__","constructor","prototype"].includes(key)) fail("Unsupported mapping key.");
      inspect(item,depth+1);
    }
  }
  inspect(root,0);
  return map(root);
}

function extract(root:Dict):Catalogue {
  const v2 = root.swagger === "2.0";
  if (v2 ? root.openapi !== undefined : root.swagger !== undefined ||
      typeof root.openapi !== "string" || !/^3\.0\.\d+$/.test(root.openapi)) {
    fail("Choose a Swagger 2.0 or OpenAPI 3.0.x document.");
  }
  const info = map(root.info);
  const title = string(info.title);
  // HTTPBin publishes Swagger 2.0 with an explicitly blank info.version.
  // Preserve that fact. The content digest still identifies each import.
  const version=v2 && info.version==="" ? "" : string(info.version);
  const warnings = new Set<string>();
  function warn(message:string) {
    // A bare path ending in /bearer or /basic followed by the generated
    // separator otherwise resembles a credential. Delimit only this path.
    const label=message.replace(/^([A-Z]+ \/(?:bearer|basic)) · /i,'"$1" · ');
    warnings.add(label.slice(0,1024));
    if (warnings.size > 1000) fail("Too many unsupported features. Reduce the specification.");
  }
  if (!version) warn("Blank Swagger version · use the document digest for revision identity");
  let expansions = 0;
  function resolve(v:unknown, at:string, depth=0):Dict | undefined {
    if (++expansions > 15000 || depth > 24) fail("Reference expansion limit exceeded.");
    const obj = map(v);
    if (!Object.hasOwn(obj,"$ref")) return obj;
    const ref = string(obj.$ref);
    if (Object.keys(obj).length > 1) warn(at + " · reference siblings ignored");
    if (!ref.startsWith("#/")) { warn(at + " · external reference disabled"); return; }
    let target:unknown = root;
    for (const part of ref.slice(2).split("/")) {
      const key = part.replaceAll("~1","/").replaceAll("~0","~");
      if (!object(target) || !Object.hasOwn(target,key)) { warn(at+" · unresolved reference"); return; }
      target = target[key];
    }
    if (depth === 16) { warn(at+" · cyclic or excessively chained reference"); return; }
    return resolve(target,at,depth+1);
  }
  const annotations = new Set(["description","title","example","default","deprecated","readOnly","writeOnly",
    "xml","externalDocs"]);
  const keywords = new Set(["type","enum","nullable","format","multipleOf","minimum","maximum","exclusiveMinimum",
    "exclusiveMaximum","minLength","maxLength","pattern","minItems","maxItems","additionalProperties"]);
  type Evidence=NonNullable<Operation["review"]>;
  const securityFields=new Set<string>();
  for(const [,raw] of entries(v2?root.securityDefinitions:map(root.components??{}).securitySchemes)){
    const scheme=resolve(raw,"security definition");
    if(scheme?.type==="apiKey" && typeof scheme.name==="string")
      securityFields.add(scheme.in+":"+scheme.name.toLowerCase());
  }
  function protection(name:string,s?:Dict,parameter?:Dict,depth=0):string|undefined {
    if(sensitiveKey(name)) return "name";
    if(parameter && securityFields.has(parameter.in+":"+name.toLowerCase())) return "security scheme";
    if(s?.format==="password" || s?.["x-sensitive"]===true || parameter?.["x-sensitive"]===true) return "annotation";
    const words=[parameter?.description,s?.description,s?.title].filter(x=>typeof x==="string").join(" ");
    if(/\b(?:may|might|possibly|sometimes|not)\b.{0,32}\b(?:secret|password|api[- ]?key|credential)\b/i.test(words)) return "uncertain";
    if(/\b(?:secret|password|passphrase|credentials?|api[- ]?key|private key|access token|refresh token|auth(?:entication)? token|otpauth)\b/i.test(words))
      return "documentation";
    if(s?.writeOnly===true || /\b(?:sensitive|confidential|authentication key|auth key|possibly private)\b/i.test(words))
      return "uncertain";
    if (s?.items && depth<16) return protection("",resolve(s.items,"array item"),undefined,depth+1);
  }
  let privateResponse:Set<string>;
  // Evidence policy is independent of assertion support. Walk all status and
  // media alternatives, even when the schema validator skips a composition.
  // The empty pointer denotes an unlocatable secret or a private root value.
  function responsePrivacy(input:unknown,at:string,key="",depth=0){
    if(!object(input)) return;
    if(depth>16){privateResponse.add("");return;}
    const node=resolve(input,at);
    if(!node){privateResponse.add("");return;}
    const words=[node.description,node.title,node.format].filter(s=>typeof s==="string").join(" ");
    if(confidentialResponseKey(key) || protection(key,node) ||
      /\b(?:(?:totp|hotp|otp)|one[-_ ]?time[-_ ]?(?:(?:auth(?:entication)?[-_ ]?)?code|password|passcode)|(?:backup|recovery)[-_ ]?codes?|(?:access|refresh)[-_ ]?tokens?|credential[-_ ]?secrets?)\b/i.test(words)){
      privateResponse.add(key);
      return;
    }
    if(object(node.properties)) for(const [name,child] of Object.entries(node.properties))
      responsePrivacy(child,at,name,depth+1);
    for(const prop of ["items","additionalProperties","not"]) responsePrivacy(node[prop],at,key,depth+1);
    for(const prop of ["allOf","anyOf","oneOf"]){
      const alternatives=node[prop];
      if(Array.isArray(alternatives)) for(const child of alternatives) responsePrivacy(child,at,key,depth+1);
    }
  }
  // null is an array item, not a literal property name. Never copy a protected
  // property's values, annotations or validation literals into the catalogue.
  function schema(input:unknown, at:string, depth=0, body?:Evidence, path:(string|null)[]=[]):Shape {
    if (input === undefined) { warn(at+" · missing schema"); return {unsupported:["missing schema"]}; }
    if (depth > 16) { warn(at+" · recursive or deeply nested schema"); return {unsupported:["depth"]}; }
    const data = resolve(input,at);
    if (!data) return {unsupported:["unresolved reference"]};
    const result:Shape = {};
    const rootReason=path.length===0 && body && protection("",data);
    if(rootReason){
      body.protectedInput=true;
      (body.omissions??=[]).push({path:[],type:typeof data.type==="string"?data.type:"unknown",required:true,source:rootReason});
      return {unsupported:["sensitive property"]};
    }
    const unsupported = (key:string) => {
      (result.unsupported ??= []).push(key);
      warn(at+" · unsupported "+key);
    };
    for (const [key,value] of Object.entries(data)) {
      if (annotations.has(key)) {
        if (key === "readOnly" || key === "writeOnly") warn(at+" · "+key+" annotation only");
        continue;
      }
      if (key === "properties") {
        result.properties = {};
        for (const [k,s] of entries(value)) {
          const raw=resolve(s,at);
          const reason=protection(k,raw);
          if (reason) {
            if (!body) {
              if(reason!=="name") privateResponse.add(k);
              unsupported("sensitive property"); continue;
            }
            const type=typeof raw?.type==="string" && /^(string|integer|number|object|array|boolean|null)$/.test(raw.type)?raw.type:"unknown";
            const required=array(data.required).includes(k);
            (body.omissions??=[]).push({path:[...path,k],type,required,...(reason!=="name"?{source:reason}:{})});
            if(required || !raw || reason==="uncertain") body.protectedInput=true;
            // Retain the marker for legacy generation and value probing only.
            (result.unsupported??=[]).push("sensitive property");
            warn(at+"/"+k+" · protected "+(required?"required":"optional")+" property excluded from field and constraint coverage");
            continue;
          }
          result.properties[k] = raw ? schema(raw,at+"/"+k,depth+1,body,[...path,k]) : {unsupported:["unresolved reference"]};
        }
      } else if (key === "items") result.items = schema(value,at+"/items",depth+1,body,[...path,null]);
      else if (key === "required") {
        result.required = array(value).map(string);
        if (new Set(result.required).size !== result.required.length) fail("Duplicate required field.");
      } else if (key === "pattern") {
        if (string(value).length > 256) { unsupported(key); continue; }
        try { RE2JS.compile(string(value)); result.pattern = string(value); } catch { unsupported(key); }
      } else if (key === "format") {
        result.format = string(value);
        if (!["int32","int64","float","double","date","date-time","uuid","email"].includes(result.format)) unsupported(key);
      } else if (key === "additionalProperties" && object(value)) unsupported(key);
      else if (key === "enum" && Array.isArray(value) && value.some(x => object(x) || Array.isArray(x))) unsupported(key);
      else if (keywords.has(key)) Object.assign(result,{[key]:value});
      else unsupported(key);
    }
    if (body && result.required?.some(sensitiveKey)) body.protectedInput=true;
    if (result.type === "array" && !result.items) unsupported("array without items");
    if (!result.type && !result.properties && !result.enum) warn(at+" · incomplete schema");
    if ((result.minimum ?? -Infinity) > (result.maximum ?? Infinity) ||
        (result.minLength ?? 0) > (result.maxLength ?? Infinity) ||
        (result.minItems ?? 0) > (result.maxItems ?? Infinity) || result.enum?.length === 0)
      fail("Invalid schema bounds or empty enumeration.");
    return result;
  }

  const bases:string[] = [];
  function addBase(raw:string) {
    if (!/^https?:\/\//i.test(raw)) { warn("Relative or templated server needs an explicit base URL"); return; }
    if (/[{}]/.test(raw)) { warn("Server variables require a base URL override"); return; }
    let url;
    try { url = new URL(raw); } catch { fail("Invalid server URL."); }
    if (url.username || url.password || /[?#\\\s]/.test(raw)) fail("Remove credentials, query strings and fragments from server URLs.");
    bases.push(url.href.replace(/\/$/,""));
  }
  for (const key of ["consumes","produces","externalDocs"]) {
    if (root[key]) warn("Review document-level "+key+" separately");
  }
  if (v2 && root.host) {
    for (const scheme of root.schemes === undefined ? ["https"] : array(root.schemes)) {
      addBase(string(scheme)+"://"+string(root.host)+(root.basePath === undefined ? "" : string(root.basePath)));
    }
    if (root.schemes === undefined) warn("No scheme documented. Confirm the suggested HTTPS base.");
  } else if (!v2) for (const server of array(root.servers)) addBase(string(map(server).url));
  if (!bases.length) warn("Set a base URL before building requests.");
  if (root.security || map(root.components ?? {}).securitySchemes || root.securityDefinitions)
    warn("Security definitions require explicit credential configuration.");
  function content(owner:Dict, at:string, body?:Evidence) {
    if (!owner.content) return;
    const media = map(owner.content);
    const json = media["application/json"] ? "application/json" : "application/json; v=1.0";
    for (const type of Object.keys(media)) if (type !== json) warn(at+" · unsupported media "+type);
    return media[json] ? schema(map(media[json]).schema,at,0,body) : undefined;
  }
  const operations:Operation[] = [];
  for (const [path,raw] of entries(map(root.paths))) {
    if (path.startsWith("x-")) { warn("Path extension ignored"); continue; }
    if (!/^\/(?!\/)[^?#\\\s]*$/.test(path)) fail("Operation paths must start with a single slash.");
    const item = resolve(raw,path);
    if (!item) continue;
    for (const [key,definition] of Object.entries(item)) {
      if (["parameters","summary","description"].includes(key)) continue;
      if (!["get","post","put","patch","head","delete","options","trace"].includes(key)) {
        warn(path+" · unsupported path feature "+key); continue;
      }
      if (operations.length >= 1000) fail("Operation limit exceeded.");
      const op = map(definition), method = key.toUpperCase(), label = method+" "+path;
      privateResponse=new Set();
      const supported = method === "GET" || method === "POST";
      if (!supported) warn(label+" · unsupported method");
      const out:Operation = {key:label,method,path,supported,selected:supported,parameters:[],responses:{}};
      const security=Object.hasOwn(op,"security") ? op.security : root.security;
      const access=security===undefined || (Array.isArray(security) && !security.length) ? "none"
        : Array.isArray(security) && security.some(x=>object(x) && !Object.keys(x).length) ? "optional" : "required";
      const evidence:NonNullable<Operation["review"]>={version:1,access,protectedInput:false,inputIssues:[],resourceFields:[]};
      if (security!==undefined) evidence.securitySource=Object.hasOwn(op,"security")?"operation":"document";
      const inputIssue=(detail:string)=>evidence.inputIssues.push(detail.slice(0,512));
      if (op.operationId !== undefined) out.operationId = string(op.operationId);
      for (const feature of Object.keys(op)) {
        if (["summary","description","parameters","operationId","responses","tags"].includes(feature) ||
            (!v2 && feature === "requestBody")) continue;
        if (op[feature] !== undefined) warn(label+" · review "+feature+" separately");
      }
      const conditions=new Map<string,NonNullable<Operation["responses"][string]["condition"]>>();
      const formats=new Map<string,{values:unknown[];fallback:unknown}>();
      const declared = new Set<string>();
      const inherited = array(item.parameters);
      let unresolved = false;
      for (const [index,rawParameter] of [...inherited,...array(op.parameters)].entries()) {
        if (index === inherited.length) declared.clear();
        const p = resolve(rawParameter,label+" parameter");
        if (!p) { unresolved = true; inputIssue("unresolved parameter reference"); continue; }
        const location = string(p.in), name = string(p.name);
        const identity = location+":"+name;
        if (declared.has(identity)) fail("Duplicate parameter within a path or operation.");
        declared.add(identity);
        if (p.required !== undefined && typeof p.required !== "boolean") fail("Parameter required must be boolean.");
        if (location === "body" && v2) {
          out.body = {required:p.required === true,schema:schema(p.schema,label+" body",0,evidence)}; continue;
        }
        if (location !== "query" && location !== "path" && location !== "header") {
          warn(label+" · unsupported parameter location "+location); inputIssue("unsupported "+location+" parameter"); continue;
        }
        const raw=v2?p:p.schema===undefined?undefined:resolve(p.schema,label+" "+name);
        conditions.delete(identity);
        if(location==="query") formats.delete(name);
        if((location==="query"||location==="header")&&!p.required){
          // A deliberately narrow grammar. Never infer a mapping from the URL or a live result.
          const description=String(p.description??raw?.description??"");
          const absent=/(?:^|[.!?]\s+)(?:when|if) omitted,? (?:it )?returns (?:an? |the )?(HTML|JSON)(?: tool)?(?: page| response)?[.!]?$/i.exec(description.trim());
          const present=/^(?:when|if) (?:present|provided),? (?:it )?returns (?:an? |the )?(HTML|JSON)(?: page| response)?\.\s+/i.exec(description);
          const media=(s:string)=>s.toUpperCase()==="JSON"?"application/json":"text/html";
          if(absent) conditions.set(identity,{name,in:location,absent:media(absent[1]),
            ...(present?{present:media(present[1])}:{})});
        }
        const reason=protection(name,raw,p);
        if(reason){
          out.parameters=out.parameters.filter(x=>x.in!==location||x.name!==name);
          const required=p.required===true||location==="path";
          const block=required||!raw||reason==="uncertain"||reason==="name"||reason==="security scheme";
          if(block){ unresolved=true; evidence.protectedInput=true; }
          // Existing name-based gates deliberately do not echo credential parameter names in the UI.
          if(reason!=="name") (evidence.omissions??=[]).push({location,path:[name],required,source:reason,
            type:typeof raw?.type==="string"?raw.type:"unknown"});
          warn(label+" · protected parameter "+(block?"requires manual review":"omitted from coverage"));
          continue;
        }
        if(evidence.omissions?.some(o=>o.location===location&&o.path[0]===name)){
          evidence.protectedInput=true;continue;
        }
        if (location === "path" && !path.includes("{"+name+"}")) fail("Unexpected path parameter. Check the template.");
        if (location === "path" && p.required !== true) fail("Path parameters must be required.");
        const {name:_n,in:_i,required:_r,description:_d,...rest} = p;
        if (!v2) for (const extra of Object.keys(rest)) {
          if (!["schema","example","examples"].includes(extra)) {
            warn(label+" · unsupported parameter feature "+extra);
            const scalarForm=location==="query" && (!p.style || p.style==="form") &&
              object(p.schema) && ["string","integer","number","boolean"].includes(String(p.schema.type));
            if (extra==="deprecated" || (scalarForm && (extra==="style" || extra==="explode"))) continue;
            inputIssue(location+"/"+name+" · "+extra);
          }
        }
        if(location==="query" && Array.isArray(raw?.enum)) formats.set(name,{values:raw.enum,fallback:raw.default});
        const param = {in:location as "path"|"query"|"header",name,required:p.required === true,
          schema:schema(v2 ? rest : p.schema,label+" "+name)};
        out.parameters = out.parameters.filter(x => x.in !== location || x.name !== name);
        if (param.schema.type === "array" || param.schema.type === "object")
          { inputIssue(location+"/"+name+" · serialisation"); warn(label+" · complex parameter needs manual serialisation"); }
        out.parameters.push(param);
      }
      if (/[{}]/.test(path.replace(/\{[^/{}]+\}/g,""))) fail("Malformed path parameter template.");
      for (const match of path.matchAll(/\{([^/{}]+)\}/g)) {
        if (!unresolved && !out.parameters.some(p => p.in === "path" && p.name === match[1]))
          fail("Declare every path parameter as required.");
      }
      if (!v2 && op.requestBody !== undefined) {
        const body = resolve(op.requestBody,label+" body");
        if (!body) inputIssue("unresolved body reference");
        if (body) {
          if (body.required !== undefined && typeof body.required !== "boolean") fail("Body required must be boolean.");
          const bodyShape = content(body,label+" body",evidence);
          if (bodyShape) out.body = {required:body.required === true,schema:bodyShape};
          else { inputIssue("body · no supported JSON schema"); warn(label+" · no supported JSON body schema"); }
        }
      }
      if (out.body && evidence.omissions) {
        // A conditional or composition may impose a requirement outside
        // properties. Do not infer that omission is safe through such a gap.
        function ambiguous(s:Shape):boolean {
          return !!s.unsupported?.some(k=>/^(if|then|else|allOf|anyOf|oneOf|not|dependencies|dependentRequired|dependentSchemas|minProperties|patternProperties|unresolved reference|depth)$/.test(k))
            || !!(s.items && ambiguous(s.items)) || Object.values(s.properties??{}).some(ambiguous);
        }
        if (ambiguous(out.body.schema) || [...warnings].some(w=>w.startsWith(label+" body") && w.endsWith("reference siblings ignored"))) {
          inputIssue("body · unresolved structural constraints");
          evidence.protectedInput=true;
        }
      }
      if (out.method === "GET" && out.body) { inputIssue("GET body"); warn(label+" · GET bodies are not dispatched"); }
      for (const [code,response] of entries(map(op.responses))) {
        if (!/^(?:[1-5]\d\d|default|[1-5]XX)$/.test(code)) fail("Invalid documented response code.");
        const at = label+" "+code, definition = resolve(response,at);
        if(v2) responsePrivacy(definition?.schema,at);
        else if(object(definition?.content)) for(const entry of Object.values(definition.content))
          if(object(entry)) responsePrivacy(entry.schema,at);
        const body = !definition ? undefined : v2
          ? (definition.schema !== undefined ? schema(definition.schema,at) : undefined) : content(definition,at);
        if (definition && typeof definition.description !== "string") fail("Document each response with a description.");
        if (definition?.headers || definition?.links) warn(at+" · response headers or links require review");
        out.responses[code] = body ? {schema:body} : !definition ? {limitation:"unresolved response reference"} :
          definition.content && entries(definition.content).length ? {limitation:"no supported JSON response media"} : {};
        const responseModel=out.responses[code];
        const declaredMedia=v2?array(op.produces??root.produces).map(string):Object.keys(map(definition?.content??{}));
        const media=[...new Set(declaredMedia.map(x=>x.split(";")[0].trim().toLowerCase()))];
        if(media.length && !["204","205","304"].includes(code)){
          responseModel.media=media;
          if(media.includes("text/html") && media.includes("application/json") && conditions.size===1)
            responseModel.condition=[...conditions.values()][0];
          for(const [name,{values,fallback}] of formats){
            const selector=formatSelector(name,values,fallback,media);
            if(selector){
              if(responseModel.format){
                responseModel.format.options=[];
                delete responseModel.format.fallback;
                warn(at+" · ambiguous response format selectors");
                break;
              }
              responseModel.format=selector;
            }
          }
        }
      }
      if (!Object.keys(out.responses).length) fail("An operation needs documented responses.");
      if (method==="GET" && out.responses["404"]) evidence.resourceFields=out.parameters.filter(p=>p.in==="path").map(p=>p.name);
      // Keep unflagged catalogues byte-compatible when no warning needs disambiguation.
      if(privateResponse.size) evidence.privateResponse=[...privateResponse];
      if (evidence.privateResponse || evidence.omissions || security!==undefined || root.securityDefinitions || map(root.components ?? {}).securitySchemes ||
          evidence.resourceFields.length || evidence.protectedInput || evidence.inputIssues.length ||
          [...warnings].some(w=>w.startsWith(label+" ·"))) out.review=evidence;
      operations.push(out);
    }
  }
  if (!operations.length && !warnings.size) fail("No operations found under paths.");
  const parsed = catalogue.safeParse({version,title,bases,operations,warnings:[...warnings]});
  if (!parsed.success) fail("Invalid or unsupported field at "+parsed.error.issues[0].path.join(".").slice(0,200));
  if (Buffer.byteLength(JSON.stringify(parsed.data)) > 4*1024*1024) fail("Expanded catalogue exceeds 4 MiB.");
  return parsed.data;
}

if (parentPort) {
  try {
    const root = parseSource(workerData.text,workerData.json);
    parentPort.postMessage({catalogue:extract(root),dialect:root.swagger ? "swagger-2.0" : "openapi-3.0"});
  } catch (error) {
    parentPort.postMessage({error:error instanceof Error && error.constructor === Error
      ? error.message.slice(0,256) : "Invalid specification. Check the document structure and size."});
  }
}
