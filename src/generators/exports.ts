import { exactString } from "./contracts.js";
import { containsSensitiveDatasetValue } from "./value-eligibility.js";

export function textExport(values: readonly string[], format: "json" | "csv" | "txt") {
  values.forEach(value => exactString.parse(value));
  if (containsSensitiveDatasetValue(values)) {
    throw new Error("Remove possible credential data from the selected rows before exporting.");
  }
  switch (format) {
    case "json":
      return { contents: JSON.stringify(values, null, 2), type: "application/json", formulaWarning: false };
    case "csv":
      return {
        contents: ["value", ...values.map(value => `"${value.replaceAll('"', '""')}"`)].join("\r\n"),
        type: "text/csv",
        formulaWarning: values.some(value => /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(value)),
      };
    case "txt":
      if (!values.length || values[0].startsWith("\ufeff") || values.some(value => !value || /[\r\n\u0085\u2028\u2029]/.test(value))) {
        throw new Error("Plain text would lose information. Export these values as JSON.");
      }
      return { contents: values.join("\n"), type: "text/plain", formulaWarning: false };
  }
}
