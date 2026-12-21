import { createHash } from "node:crypto";
import {
  TEXT_CATEGORIES, canonicalJSON, contentHash, textConfigSchema, textFacts, textRelations,
  type GeneratedText, type TextCase, type TextConfigV1,
} from "./contracts.js";

type Category = typeof TEXT_CATEGORIES[number];
const presetCategories: Record<TextConfigV1["preset"], readonly Category[]> = {
  Standard: TEXT_CATEGORIES,
  Boundary: ["boundary", "seeded"],
  "Character diversity": ["characters", "seeded"],
  Whitespace: ["whitespace"],
  Pattern: ["pattern"],
  Custom: ["custom", "seeded"],
  Comprehensive: TEXT_CATEGORIES,
};
const defaultAlphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const maxCandidates = 20_000;
const maxCandidateBytes = 32 * 1024 * 1024;
const maxDraws = 3_000_000;

export function generateText(input: unknown): GeneratedText {
  const config = textConfigSchema.parse(input);
  const categories = new Set(
    config.preset !== "Comprehensive" && config.categories.length ? config.categories : presetCategories[config.preset],
  );
  const candidates = new Map<string, TextCase>();
  const omitted = new Map<string, string>();
  const omit = (rule: string, reason: string) => { if (!omitted.has(rule)) omitted.set(rule, reason); };
  let slots = 0;
  let candidateBytes = 0;
  let draws = 0;
  let exhausted = false;

  function add(rule: string, slot: string, units: number, build: () => string) {
    if (units < 0) {
      omit(rule, "Negative length.");
      return;
    }
    if (units > config.maxUnits) {
      omit(rule, "Exceeds the configured UTF-16 length limit.");
      return;
    }
    if (exhausted || ++slots > maxCandidates || candidateBytes + units * 3 > maxCandidateBytes) {
      exhausted = true;
      omit(rule, "Candidate budget exhausted.");
      return;
    }
    const value = build();
    const facts = textFacts(value);
    candidateBytes += facts.bytes;
    const previous = candidates.get(value);
    if (previous) {
      if (!previous.tags.includes(rule)) previous.tags.push(rule);
      previous.sourceRuleIds.push(slot);
      return;
    }
    candidates.set(value, {
      caseId: contentHash([config.version, config.seed, slot]),
      value, facts, tags: [rule], sourceRuleIds: [slot], relations: textRelations(config, value),
    });
  }

  const literal = (rule: string, value: string, slot = rule) => add(rule, slot, value.length, () => value);
  const repeat = (rule: string, units: number) => add(rule, rule, units, () => "a".repeat(units));
  if (categories.has("boundary")) {
    literal("empty", "");
    for (const bound of ["min", "max"] as const) {
      const length = config[bound];
      if (length === undefined) continue;
      repeat(`at-${bound}`, length);
      repeat(`below-${bound}`, length - 1);
      repeat(`above-${bound}`, length + 1);
    }
    repeat("one-unit", 1);
  }
  if (categories.has("pattern")) {
    if (!config.pattern || config.pattern.support === "review") {
      if (config.pattern || config.preset === "Pattern") omit("pattern", "Review the pattern before generating. Version 1 supports ASCII alphanumeric literals.");
    } else {
      const source = config.pattern.source;
      literal("pattern-match", source);
      literal("pattern-difference", `${source}!`);
    }
  }
  if (categories.has("whitespace")) {
    literal("empty", "");
    literal("space", " ");
    literal("spaces", "   ");
    literal("tab", "\t");
    literal("padded", "  padded  ");
    if (config.control === "textarea" || (config.control === "generic" && config.multiline)) {
      literal("multiline", "first\nsecond");
      literal("crlf", "first\r\nsecond");
    }
  }
  if (categories.has("characters")) {
    literal("punctuation", "!?,.:-_");
    literal("markup-like", "<note>Text</note>");
    literal("json-like", '{"name":"text"}');
    literal("multilingual", "漢字 العربية");
    literal("accent", "é");
    literal("combining", "e\u0301");
    literal("emoji", "é🌍");
  }
  if (categories.has("long")) repeat("repeated", config.maxUnits);
  if (categories.has("custom")) {
    config.literals.forEach((value, index) => literal("custom", value, `custom/${index}`));
  }

  if (categories.has("seeded")) {
    const alphabets = (config.alphabets.length ? config.alphabets : [defaultAlphabet])
      .map(alphabet => [...new Set(alphabet)]);
    const target = Math.min(maxCandidates, config.count + Math.min(50, config.count));
    const width = Math.min(config.maxUnits, 12);
    for (let slot = 0; slot < target && candidates.size < config.count && !exhausted; slot++) {
      const alphabet = alphabets[slot % alphabets.length];
      const id = `seeded/${slot}`;
      if (draws + width * 16 > maxDraws) {
        omit("seeded", "Alphabet draw budget exhausted.");
        break;
      }
      let value = "";
      let digest: Buffer = Buffer.alloc(0);
      let offset = 0;
      let counter = 0;
      const threshold = 0x10000 - (0x10000 % alphabet.length);
      for (let attempt = 0; value.length < width && attempt < width * 16; attempt++) {
        if (offset === digest.length) {
          digest = createHash("sha256").update(canonicalJSON([config.seed, config.version, id, counter++])).digest();
          offset = 0;
        }
        const draw = digest.readUInt16BE(offset);
        offset += 2;
        draws++;
        if (draw >= threshold) continue;
        const point = alphabet[draw % alphabet.length];
        if (value.length + point.length <= width) value += point;
      }
      literal("seeded", value, id);
    }
  }

  const cases: TextCase[] = [];
  let bytes = 0;
  for (const candidate of candidates.values()) {
    if (cases.length >= config.count) {
      for (const rule of candidate.tags) omit(rule, "Configured case count reached.");
      continue;
    }
    if (bytes + candidate.facts.bytes > config.maxBytes) {
      for (const rule of candidate.tags) omit(rule, "Configured value byte budget reached.");
      continue;
    }
    cases.push(candidate);
    bytes += candidate.facts.bytes;
  }
  if (cases.length < config.count) omit("count", "Fewer distinct values fit the selected rules and limits.");
  const payload = { config, cases, omitted: [...omitted].map(([rule, reason]) => ({ rule, reason })) };
  return { ...payload, hash: contentHash(payload) };
}
