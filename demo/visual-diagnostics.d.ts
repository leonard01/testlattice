export type VisualDiagnostic = {
  severity:"error"|"warning"|"info"; code:string; message:string; node?:string; edge?:{from:string;to:string};
};
export type DiagnosticRow = {
  key:string; entry?:string; exit?:string; problem?:string; code?:string; stale?:boolean;
  steps?:number; assertions?:number; pages?:string[]; xpath?:boolean;
};
export function diagnoseVisual(rows:DiagnosticRow[], path:{error?:string;complete:boolean;prior:Map<string,string>;
  next:Map<string,string>}, start:string | undefined, pages:Set<string>):VisualDiagnostic[];
export function problemCode(block:unknown,issue:string):string;
