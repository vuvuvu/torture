import { isPlainObject, violation } from "./helpers.ts";
import type {
  CriticConfiguration,
  CriticConfigurationRecord,
  CriticSetting,
  ReportedConfiguration,
  ReportedSetting,
  RequestedSetting,
  Violation
} from "./types.ts";

// The critic's model and reasoning effort: what the caller asked for, what the
// runtime said it used, and how the two compare. TORTURE never chooses either
// one. A requested value is recorded as a request only; nothing here derives a
// reported value from it, from a CLI flag or from a caller's wrapper.
// Reference: docs/governance.md GOV-04; docs/reviewer-setup.md "Model and
// effort"; pinned by tests/critic-configuration.ts.

export const CRITIC_SETTINGS = ["model", "effort"] as const satisfies readonly CriticSetting[];

const VALUE_LIMIT = 256;
const REPORTED_VALUES_LIMIT = 16;
// A value starts with a letter or digit, so it can never be read as an option,
// and holds no whitespace, quote or control character, so it cannot break out
// of a configuration value or a terminal line.
const MODEL_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/;
const EFFORT_VALUE = /^[a-z][a-z0-9-]*$/;
const REPORTED_VALUE = /^[\x21-\x7e]+$/;

export function isSettingValue(setting: CriticSetting, value: unknown): value is string {
  return typeof value === "string" && value.length <= VALUE_LIMIT && (setting === "model" ? MODEL_VALUE : EFFORT_VALUE).test(value);
}

/** The form of a caller's selection. Whether a runtime supports it is the adapter's question. */
export function configurationViolations(configuration: CriticConfiguration): Violation[] {
  return CRITIC_SETTINGS
    .filter((setting) => configuration[setting] !== undefined && !isSettingValue(setting, configuration[setting]))
    .map((setting) => violation(
      `runtime.configuration.${setting}`,
      setting === "model"
        ? `must be a model name of at most ${VALUE_LIMIT} letters, digits and . _ : / @ [ ] - characters, starting with a letter or digit`
        : "must be a lowercase reasoning effort name such as high"
    ));
}

/** Only the settings the caller supplied, or undefined when there are none. */
export function suppliedConfiguration(configuration: CriticConfiguration): CriticConfiguration | undefined {
  const supplied: CriticConfiguration = {};
  for (const setting of CRITIC_SETTINGS) {
    if (configuration[setting] !== undefined) supplied[setting] = configuration[setting];
  }
  return Object.keys(supplied).length === 0 ? undefined : supplied;
}

export function unknownSetting(reason: string): ReportedSetting {
  return { state: "unknown", reason };
}

/** Values read from runtime output, or unknown when any of them is unusable. */
export function observedSetting(values: readonly unknown[], source: string): ReportedSetting {
  const unique = [...new Set(values)];
  if (unique.length === 0) return unknownSetting(`${source} named none`);
  if (unique.length > REPORTED_VALUES_LIMIT || !unique.every(isReportedValue)) return unknownSetting(`${source} held values that could not be read`);
  return { state: "observed", values: unique.sort(), source };
}

function isReportedValue(value: unknown): value is string {
  return typeof value === "string" && value.length <= VALUE_LIMIT && REPORTED_VALUE.test(value);
}

export function recordConfiguration(requested: CriticConfiguration, reported: ReportedConfiguration | undefined): CriticConfigurationRecord {
  const request = (setting: CriticSetting): RequestedSetting => {
    const value = requested[setting];
    return value === undefined ? { state: "omitted" } : { state: "requested", value };
  };
  const report = (setting: CriticSetting): ReportedSetting =>
    reported?.[setting] ?? unknownSetting("no reviewer result reported it");
  return {
    requested: { model: request("model"), effort: request("effort") },
    reported: { model: report("model"), effort: report("effort") }
  };
}

// The comparison is a literal one. An alias such as a family name is not
// resolved, so it reads as not-identical beside the full name the runtime
// reported: TORTURE shows both and never decides that they mean the same.
export type SettingComparison = "not-requested" | "unknown" | "identical" | "not-identical" | "additional-values";

export function compareSetting(requested: RequestedSetting, reported: ReportedSetting): SettingComparison {
  if (requested.state === "omitted") return "not-requested";
  if (reported.state === "unknown") return "unknown";
  if (!reported.values.includes(requested.value)) return "not-identical";
  return reported.values.length === 1 ? "identical" : "additional-values";
}

export interface CriticConfigurationView extends CriticConfigurationRecord {
  comparison: Record<CriticSetting, SettingComparison>;
}

/** The record with its comparison, for callers. The receipt holds the facts only. */
export function viewConfiguration(record: CriticConfigurationRecord): CriticConfigurationView {
  return {
    requested: record.requested,
    reported: record.reported,
    comparison: {
      model: compareSetting(record.requested.model, record.reported.model),
      effort: compareSetting(record.requested.effort, record.reported.effort)
    }
  };
}

/** Shape of reviewerBoundary.configuration in receipt 1.6. */
export function validateConfigurationRecord(value: unknown, violations: Violation[]): void {
  const rule = "verify.reviewerBoundary.configuration";
  if (!isPlainObject(value) || !isPlainObject(value.requested) || !isPlainObject(value.reported)) {
    violations.push(violation(rule, "must record requested and reported configuration"));
    return;
  }
  for (const setting of CRITIC_SETTINGS) {
    const requested = value.requested[setting];
    const requestedValid = isPlainObject(requested) && (
      (requested.state === "omitted" && !("value" in requested)) ||
      (requested.state === "requested" && isSettingValue(setting, requested.value))
    );
    if (!requestedValid) {
      violations.push(violation(`${rule}.requested.${setting}`, "must be omitted without a value, or requested with a valid one"));
    }
    const reported = value.reported[setting];
    const reportedValid = isPlainObject(reported) && (
      (reported.state === "unknown" && typeof reported.reason === "string" && reported.reason.length > 0 && !("values" in reported)) ||
      (reported.state === "observed" && typeof reported.source === "string" && reported.source.length > 0 &&
        Array.isArray(reported.values) && reported.values.length > 0 && reported.values.length <= REPORTED_VALUES_LIMIT &&
        new Set(reported.values).size === reported.values.length && reported.values.every(isReportedValue))
    );
    if (!reportedValid) {
      violations.push(violation(`${rule}.reported.${setting}`, "must be unknown with a reason, or observed with distinct values and their source"));
    }
  }
}

/**
 * Options of the two-process experiment that was removed. They are named so that
 * a stale command is refused with the reason, never run as an ordinary review.
 */
export function removedOption(arg: string): string | null {
  return arg === "--staged-judgment" || arg === "--reviewer-max-budget-usd"
    ? `${arg} was removed. The critic assesses the evidence and gives its overall verdict in one call; run the command without it.`
    : null;
}
