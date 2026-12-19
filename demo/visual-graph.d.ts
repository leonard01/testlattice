export function inspectGraph(keys: string[], links: {from:string; to:string}[]): {
  error?:string; complete:boolean; order:string[]; fragments:string[][]; prior:Map<string,string>; next:Map<string,string>;
};
export function transitionProblem(block: unknown, previous?:unknown): string;
