#!/usr/bin/env node
// Manual concurrency stress for the artifact-store writePacket critical
// section: two real child processes race the real createFsArtifactStore
// .writePacket against one shared run directory. This is the current manual
// ACC-09 check. Standalone: NOT part of npm run check.
//
//   node tests/artifact-store-concurrency.ts
//
// Strengthened vs ACC-09: degraded synchronization (a racer that never became
// ready), readiness timeout, child spawn error, nonzero child exit, malformed
// child output, a double win, a zero win, or a loser whose problem is not
// exactly "packet-exists" fails the command. There is no inconclusive status.
// Each round binds the persisted packet to the winning writer by byte hash and
// by the round marker.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createFsArtifactStore } from "../src/adapters/fs-artifact-store.ts";
import type { ReviewPacket } from "../src/core/types.ts";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const selfPath = fileURLToPath(import.meta.url);

const ROUNDS = 20;
const FILLER_CHUNK = "x".repeat(64);
const FILLER_SEGMENTS = Math.ceil((4 * 1024 * 1024) / (FILLER_CHUNK.length + 1));
const READY_TIMEOUT_MS = 8000;
const START_TIMEOUT_MS = 5000;
const ROUND_TIMEOUT_MS = 30000;

interface ChildReport {
  tag: string;
  marker?: string;
  ok: boolean;
  problem: string | null;
  path?: string;
  sha256?: string;
}

function emit(report: ChildReport): void {
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildPacket(marker: string): ReviewPacket {
  return {
    marker,
    filler: Array.from({ length: FILLER_SEGMENTS }, () => FILLER_CHUNK)
  } as unknown as ReviewPacket;
}

async function childMain(): Promise<void> {
  const tag = process.env.TORTURE_STORE_RACE_TAG;
  const runDir = process.env.TORTURE_STORE_RACE_RUN_DIR;
  const startPath = process.env.TORTURE_STORE_RACE_START;
  const marker = process.env.TORTURE_STORE_RACE_MARKER;
  if (!tag || !runDir || !startPath || !marker) {
    emit({ tag: tag ?? "?", ok: false, problem: "missing-child-environment" });
    return;
  }
  const packet = buildPacket(marker);
  const packetBytes = `${JSON.stringify(packet, null, 2)}\n`;
  const sha256 = createHash("sha256").update(packetBytes, "utf8").digest("hex");
  process.stdout.write("READY\n");
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!existsSync(startPath)) {
    if (Date.now() > deadline) {
      emit({ tag, ok: false, problem: "start-timeout" });
      return;
    }
    await sleep(1);
  }
  const store = createFsArtifactStore();
  const outcome = store.writePacket(runDir, packet);
  emit({
    tag,
    marker,
    ok: outcome.ok,
    problem: outcome.problem ?? null,
    path: outcome.path,
    sha256
  });
}

interface RacerHandle {
  tag: string;
  child: ChildProcess;
  ready: Promise<boolean>;
  done: Promise<ChildReport>;
}

function spawnRacer(
  tag: string,
  runDir: string,
  startPath: string,
  marker: string
): RacerHandle {
  const child = spawn(process.execPath, [selfPath, "--child"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      TORTURE_STORE_RACE_TAG: tag,
      TORTURE_STORE_RACE_RUN_DIR: runDir,
      TORTURE_STORE_RACE_START: startPath,
      TORTURE_STORE_RACE_MARKER: marker
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const stdout = child.stdout;
  const stderr = child.stderr;
  if (!stdout || !stderr) throw new Error("racer child stdio must be piped");
  let output = "";
  let stderrText = "";
  let sawReady = false;
  let resolveReady!: (value: boolean) => void;
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });
  const readyTimer = setTimeout(() => {
    if (!sawReady) {
      child.kill();
      resolveReady(false);
    }
  }, READY_TIMEOUT_MS);
  stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
    if (!sawReady && output.includes("READY")) {
      sawReady = true;
      clearTimeout(readyTimer);
      resolveReady(true);
    }
  });
  stderr.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString("utf8");
  });
  const done = new Promise<ChildReport>((resolve) => {
    child.on("error", (error) => {
      clearTimeout(readyTimer);
      resolveReady(false);
      resolve({ tag, ok: false, problem: `spawn-error: ${error.message}` });
    });
    child.on("close", (code) => {
      if (!sawReady) {
        clearTimeout(readyTimer);
        resolveReady(false);
      }
      let report: ChildReport;
      const lines = output.split("\n").filter((line) => line.length > 0);
      const last = lines[lines.length - 1];
      try {
        const parsed = JSON.parse(last === undefined ? "" : last) as Partial<ChildReport>;
        report = {
          tag,
          marker: parsed.marker,
          ok: parsed.ok === true,
          problem: parsed.problem ?? null,
          path: parsed.path,
          sha256: parsed.sha256
        };
      } catch {
        report = {
          tag,
          ok: false,
          problem: `unparseable-child-output: ${JSON.stringify(output.slice(0, 160))}`
        };
      }
      if (code !== 0) {
        report = {
          tag,
          ok: false,
          problem: `child-exit-${code ?? "null"}: ${report.problem ?? "none"}${stderrText ? ` stderr=${JSON.stringify(stderrText.slice(0, 160))}` : ""}`
        };
      }
      resolve(report);
    });
  });
  return { tag, child, ready, done };
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function runRound(round: number): Promise<string> {
  const roundDir = mkdtempSync(path.join(tmpdir(), "torture-store-race-"));
  const runDir = path.join(roundDir, "run");
  const startPath = path.join(roundDir, "start");
  const roundMarker = `round-${round}-${randomUUID()}`;
  const markers = {
    A: `${roundMarker}-writer-A`,
    B: `${roundMarker}-writer-B`
  };
  const packetPath = path.join(runDir, "packet.json");
  const racers = [
    spawnRacer("A", runDir, startPath, markers.A),
    spawnRacer("B", runDir, startPath, markers.B)
  ];
  try {
    const readiness = await Promise.all(racers.map((racer) => racer.ready));
    if (readiness.some((flag) => !flag)) {
      throw new Error(`round ${round}: degraded synchronization - a racer never became ready`);
    }
    writeFileSync(startPath, "");
    const reports = await withTimeout(
      Promise.all(racers.map((racer) => racer.done)),
      ROUND_TIMEOUT_MS,
      `round ${round}: completion timeout`
    );
    const winners = reports.filter((report) => report.ok);
    const losers = reports.filter((report) => !report.ok);
    if (winners.length !== 1) {
      const detail = reports.map((r) => `${r.tag}:${r.ok ? "ok" : `lose(${r.problem ?? "null"})`}`).join(", ");
      throw new Error(`round ${round}: expected exactly one successful writer, got ${winners.length} [${detail}]`);
    }
    const winner = winners[0];
    const loser = losers[0];
    if (winner === undefined || winner.sha256 === undefined || winner.marker === undefined) {
      throw new Error(`round ${round}: winner report missing packet identity binding`);
    }
    if (loser === undefined || loser.problem !== "packet-exists") {
      throw new Error(`round ${round}: loser problem must be exactly "packet-exists", got ${loser?.problem ?? "null"}`);
    }
    if (loser.sha256 === undefined || loser.marker === undefined) {
      throw new Error(`round ${round}: loser report missing packet identity binding`);
    }
    if (winner.sha256 === loser.sha256 || winner.marker === loser.marker) {
      throw new Error(`round ${round}: racers did not submit distinct packet identities`);
    }
    if (winner.path !== packetPath) {
      throw new Error(`round ${round}: winner path must be ${packetPath}, got ${winner.path ?? "null"}`);
    }
    const persisted = readFileSync(packetPath, "utf8");
    let parsed: { marker?: unknown };
    try {
      parsed = JSON.parse(persisted) as { marker?: unknown };
    } catch (error) {
      throw new Error(`round ${round}: final packet is not parseable: ${String((error as Error).message)}`);
    }
    const persistedSha = createHash("sha256").update(persisted, "utf8").digest("hex");
    if (persistedSha !== winner.sha256) {
      throw new Error(`round ${round}: persisted bytes do not match the winning writer (hash mismatch)`);
    }
    if (parsed.marker !== winner.marker) {
      throw new Error(`round ${round}: persisted marker does not match the winning writer's packet identity`);
    }
    return `winner=${winner.tag} sha256=${winner.sha256.slice(0, 12)}`;
  } finally {
    for (const racer of racers) {
      if (racer.child.exitCode === null && !racer.child.killed) racer.child.kill();
    }
    rmSync(roundDir, { recursive: true, force: true });
  }
}

async function parentMain(): Promise<void> {
  const notes: string[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    notes.push(await runRound(round));
  }
  console.log(`${ROUNDS}/${ROUNDS} rounds: exactly one winner each; loser problem "packet-exists"; persisted bytes and marker bound to the winning writer`);
  for (const note of notes) console.log(`ok ${note}`);
}

if (process.argv[2] === "--child") {
  await childMain();
} else {
  try {
    await parentMain();
    process.exitCode = 0;
  } catch (error) {
    console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
