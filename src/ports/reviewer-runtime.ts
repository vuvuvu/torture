import type {
  CriticConfiguration,
  CriticJudgment,
  IsolationEvidence,
  ReportedConfiguration,
  RuntimeExecution,
  RuntimeProbe,
  RuntimeUsageSummary
} from "../core/types.ts";

// Port: one fresh critic invocation behind an installed CLI coding agent.
// Adapters control execution with non-editing, ephemeral, and
// structured-output flags. They never choose or name a model or a reasoning
// effort: they forward exactly what the caller selected, and without a
// selection they pass neither flag and the runtime's own defaults apply.
export interface CriticRequest {
  phase?: { name: "assessment" | "judgment"; sessionId: string; maxBudgetUsd: number };
  scratchDir: string;
  packetPath: string;
  schemaPath: string;
  // The judgment output schema's JSON text, supplied by the controller so
  // adapters never read files and can fail closed on a missing contract.
  schemaContent: string;
  // How many verdicts the packet's obligations need. An adapter whose runtime
  // enforces array lengths should bound obligationVerdicts to it.
  verdictCount?: number;
  outputPath: string;
  promptText: string;
  timeoutMs: number;
  // The caller's selection. Absent settings were not selected.
  configuration?: CriticConfiguration;
}

export type ConfigurationSupport = { supported: true } | { supported: false; detail: string };

export type RuntimeInvocationResult = RuntimeExecution & {
  stdout: string;
  stderr: string;
  // The output as the runtime produced it, for the capture. An adapter that
  // has only text leaves it out, and the capture then says so.
  raw?: { stdout: Uint8Array; stderr: Uint8Array; truncated: boolean };
};

export interface ExtractedJudgment {
  judgment: CriticJudgment | null;
  outputBounded: string;
  usage: RuntimeUsageSummary | null;
  // The model and effort the runtime's own output reported. Never derived
  // from the request; absent means the adapter reads neither.
  reported?: ReportedConfiguration;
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
  // Called only when the caller selected a model or effort, before any check
  // or critic call. Refuses what the runtime is known not to honour, above
  // all what it would replace silently. An adapter without it supports no
  // selection. It makes no model call.
  checkConfiguration?(configuration: CriticConfiguration): ConfigurationSupport;
  checkStagedSupport?(): ConfigurationSupport;
  cleanupSession?(scratchDir: string): string | null;
  isolationEvidence(request?: CriticRequest): IsolationEvidence;
  buildInvocation(request: CriticRequest): RuntimeInvocation;
  // Executes exactly the invocation the kernel built and hashed; an adapter
  // must never rebuild it, or the receipt's policy identity could describe a
  // different prompt or schema than the reviewer received.
  invoke(request: CriticRequest, invocation: RuntimeInvocation): RuntimeInvocationResult;
  extractJudgment(result: RuntimeInvocationResult, request: CriticRequest): ExtractedJudgment;
}
