import { sensitiveDraft } from "../../demo/visual-model.js";

export function containsSensitiveDatasetValue(values: readonly string[]) {
  return values.some(value => sensitiveDraft({blocks:[],value}));
}
