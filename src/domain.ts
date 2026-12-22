import type { z } from "zod";
import type { testDefinitionSchema } from "./schema.js";

import type { AmbiguousResolution, DiscoveryEvidence, MissingLocatorChoices, MissingAssertionChoices } from "./discovery.js";

export type TestDefinition = z.infer<typeof testDefinitionSchema>;
export type TestStep = TestDefinition["steps"][number];
export type TestAction = TestStep["action"];
export type ExpectationProvenance =
  | "requirements"
  | "human-confirmed"
  | "inferred";
export type RunStatus = "passed" | "assertion-failed" | "execution-error" | "cancelled";
export interface StepResult {
  reach?:"not taken"|"unknown"|"skipped";
  timeoutMs?: number;
  id: string;
  description: string;
  /** Action that produced this run step; enables reliable repair UI fallbacks. */
  actionKind?: TestAction["kind"];
  /** Advisory: this DOM assertion uses a page-root locator, not a named container. */
  domWideAssertion?: boolean;
  status: RunStatus | "skipped";
  durationMs: number;
  pageUrl?: string;
  componentPath?: string[];
  transition?: { expectedUrl: string; actualUrl?: string; attemptedUrl?: string; timeoutMs?: number };
  expected?: string;
  observed?: string;
  textMatch?: "exact" | "contains";
  /** Quick comparison repair must preserve explicit equality requirements. */
  exactTextRequired?: boolean;
  assertionScope?: "search-results";
  flowText?: { scope?: string; evidence?: { count: number; partial: boolean } };
  /** Diagnostic explanation, not observed application text. */
  observedIsDiagnostic?: boolean;
  error?: string;
  resolution?: DiscoveryEvidence;
  ambiguity?: AmbiguousResolution;
  locatorAlternatives?: MissingLocatorChoices;
  /** A unique submit button was found but an overlay blocked the click. */
  blockedClick?: {
    reason: "pointer-interception";
    /** Human approval is required before converting click to Enter. */
    submitWithEnter?: {
      sourceStepId: string;
      target: Extract<TestAction, { kind: "press" }>["target"];
    };
  };
  assertionAlternatives?: MissingAssertionChoices;
  assertionSearchAvailable?: boolean;
  /** Transient failure-time element evidence is available to the current caller. */
  elementSearchAvailable?: boolean;
}
export interface FlowWindowEvent {
  sourceUrl?: string;
  stepId?: string;
  reachedUrl?: string;
  closedByRunner: boolean;
}
export interface RunReport {
  iterationGroup?: import("./iteration-run.js").IterationGroup;
  decisions?:import("./conditional-evaluation.js").Decision[];
  windowEvents?: FlowWindowEvent[];
  schemaVersion: 1;
  testId: string | null;
  title: string | null;
  executionKind?: "saved-flow" | "graphical";
  cancelled?: boolean;
  discoveryFlow?: { url: string; flowId: string; flowRevision: number; elementRevision: number };
  status: RunStatus;
  startedAt: string;
  durationMs: number;
  steps: StepResult[];
  error?: string;
  artifacts: { screenshot?: string; trace?: string };
  evidenceErrors: string[];
  /** Snapshot of unresolved requirement coverage at execution time, independent of verdict. */
  coverageWarnings?: Array<{id: string; text: string; issue: string}>;
}

export type BrowserController = "human" | "ai";

export interface SessionState {
  sessionId: string;
  owner: BrowserController;
  status: "running" | "paused" | "stopped";
  activeStepId?: string;
}
