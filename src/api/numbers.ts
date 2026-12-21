import type {Shape} from "./spec-model.js";

// Common decimal scale uses the JSON representation, avoiding floating-point
// remainder errors for values such as 0.3 with a 0.1 increment.
function decimal(n:number) {
  const [mantissa,exponent="0"] = n.toString().split("e");
  return {digits:BigInt(mantissa.replace(".","")), places:(mantissa.split(".")[1]?.length ?? 0)-Number(exponent)};
}
function scaled(n:number,places:number) {
  const d = decimal(n);
  return d.digits * 10n ** BigInt(places-d.places);
}
export function validNumber(n:number,s:Shape) {
  if (!Number.isFinite(n) || (s.type === "integer" && !Number.isSafeInteger(n))) return false;
  if (s.format === "int32" && (!Number.isInteger(n) || n < -2147483648 || n > 2147483647)) return false;
  if (s.format === "int64" && !Number.isSafeInteger(n)) return false;
  if (s.minimum !== undefined && (s.exclusiveMinimum ? n <= s.minimum : n < s.minimum)) return false;
  if (s.maximum !== undefined && (s.exclusiveMaximum ? n >= s.maximum : n > s.maximum)) return false;
  if (s.enum && !s.enum.some(item => item === n)) return false;
  if (s.multipleOf === undefined) return true;
  if (!Number.isFinite(s.multipleOf) || s.multipleOf <= 0) return false;
  const places = Math.max(decimal(n).places,decimal(s.multipleOf).places);
  return scaled(n,places) % scaled(s.multipleOf,places) === 0n;
}

function floor(n:bigint,d:bigint) { return n/d-(n%d < 0n ? 1n : 0n); }
function gcd(a:bigint,b:bigint):bigint { return b === 0n ? a : gcd(b,a%b); }

export function sampleNumber(s:Shape) {
  const impossible = () => new Error("Unsatisfiable numeric constraints. Review bounds, enumeration and multipleOf.");
  const uncertain = () => new Error("Cannot reliably populate this numeric field. Review it manually.");
  if (s.unsupported?.length || (s.multipleOf !== undefined && !(s.multipleOf > 0))) throw uncertain();
  if (s.enum) {
    for (const n of s.enum) if (typeof n === "number" && validNumber(n,s)) return n;
    throw impossible();
  }
  const integer = s.type === "integer" || s.format === "int32" || s.format === "int64";
  const min = s.minimum, max = s.maximum;
  const places = Math.max(0,...[min,max,s.multipleOf].map(n => decimal(n ?? 0).places))+1;
  const unit = 10n ** BigInt(places);
  let step = s.multipleOf ? scaled(s.multipleOf,places) : 1n;
  if (integer) step = step / gcd(step,unit) * unit;
  const lo = min === undefined ? undefined : -floor(-scaled(min,places)-(s.exclusiveMinimum ? 1n : 0n),step);
  const hi = max === undefined ? undefined : floor(scaled(max,places)-(s.exclusiveMaximum ? 1n : 0n),step);
  if (lo !== undefined && hi !== undefined && lo > hi) throw impossible();
  const candidates = [unit/step,lo,hi,lo !== undefined && hi !== undefined ? (lo+hi)/2n : undefined,0n,lo === undefined ? undefined : lo+unit,hi === undefined ? undefined : hi-unit];
  for (const index of candidates) {
    if (index === undefined) continue;
    const n = Number(String(index*step)+"e-"+places);
    if (validNumber(n,s)) return n;
  }
  throw uncertain();
}
