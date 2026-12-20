import type {ApiRequest, GenerationConfiguration, JsonValue} from "../contracts.js";
import type {Technique} from "./config.js";
import type {Axis, Change, Field} from "./values.js";

export type Edit = {field:Field; change:Change};
export type StrategyInput = {axes:Axis[]; mode:GenerationConfiguration["combinations"]};
type Strategy = (input:StrategyInput)=>Generator<Edit[]>;

function overlaps(a:Field,b:Field) {
  return a.label === b.label || (a.location === "body" && b.location === "body" &&
    (a.label.startsWith(b.label+"/") || b.label.startsWith(a.label+"/")));
}

// Representative varies one field. Pairwise adds every compatible pair of
// non-base levels. The unchanged base supplies the base/base pair.
export function* combinations(axes:Axis[],mode:StrategyInput["mode"],fixed:Edit[]=[]):Generator<Edit[]> {
  const max = mode === "representative" ? 1 : mode === "pairwise" ? 2 : axes.length;
  function* extend(start:number,left:number,edits:Edit[]):Generator<Edit[]> {
    if (!left) { yield edits; return; }
    for (let i=start;i<=axes.length-left;i++) {
      const {field,valid} = axes[i];
      if (edits.some(e => overlaps(field,e.field))) continue;
      for (const change of valid) yield* extend(i+1,left-1,[...edits,{field,change}]);
    }
  }
  // Depth-first traversal for the Cartesian product avoids walking all
  // subsets of fields that have no compatible variations.
  function* product(start:number,edits:Edit[]):Generator<Edit[]> {
    for (let i=start;i<axes.length;i++) {
      const {field,valid} = axes[i];
      if (edits.some(e => overlaps(field,e.field))) continue;
      for (const change of valid) {
        const next = [...edits,{field,change}];
        yield next;
        yield* product(i+1,next);
      }
    }
  }
  if (mode === "exhaustive") yield* product(0,fixed);
  else for (let size=1;size<=max;size++) yield* extend(0,size,fixed);
}

function* positive() { yield []; }
function* negative({axes}:StrategyInput) {
  for (const {field,invalid} of axes) if (invalid.length) yield [{field,change:invalid[0]}];
}
function* focused({axes}:StrategyInput) {
  for (const {field,invalid} of axes) for (const change of invalid) yield [{field,change}];
}
function* positiveVariance({axes,mode}:StrategyInput) {
  // Standalone combination modes need the all-base row as well. In
  // complete mode it merges with the representative request.
  if (mode !== "representative" && axes.some(axis => axis.valid.length)) yield [];
  yield* combinations(axes,mode);
}
function* negativeVariance({axes,mode}:StrategyInput) {
  for (const fault of focused({axes,mode})) {
    yield fault;
    yield* combinations(axes,mode,fault);
  }
}
function* boundaries({axes}:StrategyInput) {
  for (const {field,bounds} of axes) for (const change of bounds) yield [{field,change}];
}
function* statuses(input:StrategyInput) {
  yield [];
  yield* negative(input);
}

// Strategies describe data only. They cannot approve, resolve credentials,
// send traffic or attach an executable hook to a stored definition.
export const strategies:Readonly<Record<Technique,Strategy>> = Object.freeze({
  happy:positive,negative,"happy-variance":positiveVariance,"negative-variance":negativeVariance,
  boundary:boundaries,status:statuses,"focused-negative":focused,
});

export function applyEdits(base:ApiRequest,edits:Edit[]):ApiRequest {
  const request = structuredClone(base);
  for (const {field,change:{value}} of edits) {
    if (field.location !== "body") {
      const index = request.parameters.findIndex(p => p.in === field.location && p.name === field.name);
      if (value === undefined) request.parameters.splice(index,1);
      else request.parameters[index].value = value as string|number|boolean|null;
    } else if (!field.trail.length) {
      if (value === undefined) delete request.body;
      else request.body = structuredClone(value);
    } else {
      let parent = request.body as Record<string,JsonValue>;
      for (const key of field.trail.slice(0,-1)) parent = parent[key] as Record<string,JsonValue>;
      const last = field.trail.at(-1)!;
      if (value === undefined) delete parent[last];
      else parent[last] = structuredClone(value);
    }
  }
  return request;
}
