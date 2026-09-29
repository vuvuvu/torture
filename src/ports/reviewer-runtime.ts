import type {
  CriticJudgment,
  IsolationEvidence,
  RuntimeExecution,
  RuntimeProbe,
  RuntimeUsageSummary
} from "../core/types.ts";

// Port: one fresh critic invocation behind an installed CLI coding agent.
// Adapters never pin a model identifier; they control execution
// with non-editing, ephemeral, and structured-output flags only.
export interface CriticRequest {
  scratchDir: string;
  packetPath: string;
  schemaPath: string;
  // The judgment output schema's JSON text, supplied by the controller so
  // adapters never read files and can fail closed on a missing contract.
  schemaContent: string;
  outputPath: string;
  promptText: string;
  timeoutMs: number;
}

export type RuntimeInvocationResult = RuntimeExecution & {
  stdout: string;
  stderr: string;
};

export interface ExtractedJudgment {
  judgment: CriticJudgment | null;
  outputBounded: string;
  usage: RuntimeUsageSummary | null;
}

export interface RuntimeInvocation {
  command: string;
  args: string[];
  cwd: string;
  promptArgIndex: number;
  // The exact output-contract text this runtime hands the reviewer, after
  // any adapter transformation (written to a file or passed as a flag).
  effectiveSchema: string;
}

export interface ReviewerRuntimePort {
  readonly name: string;
  probe(): RuntimeProbe;
  isolationEvidence(): IsolationEvidence;
  buildInvocation(request: CriticRequest): RuntimeInvocation;
  invoke(request: CriticRequest): RuntimeInvocationResult;
  extractJudgment(result: RuntimeInvocationResult, request: CriticRequest): ExtractedJudgment;
}
