export function inspectGraph(keys: string[], links: {from:string; to:string}[]): {
  error?:string; complete:boolean; order:string[];
};
export function transitionProblem(block: unknown, previous?:unknown): string;
