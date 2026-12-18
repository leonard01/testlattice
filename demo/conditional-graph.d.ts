export type Arm = "TRUE" | "FALSE";
export type Scope = Array<{id:string;arm:Arm}>;
type Edge = {from:string;to:string;arm?:Arm};
export function branchPlan(blocks:{key:string;kind:string;join?:string}[],links:Edge[]):{
  order:string[]; ancestors:Map<string,Scope>; joins:Map<string,string>;
  incoming:Map<string,string[]>; outgoing:Map<string,Edge[]>;
  next:Map<string,string>; prior:Map<string,string>; fragments:string[][];
  complete:boolean; error?:string;
};
export function conditionProblem(block:unknown,catalogue:unknown):string;
export function conditionSummary(node:unknown):string;
