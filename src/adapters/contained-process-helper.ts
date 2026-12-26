// Started by contained-process.ts, never imported.
// argv: <relay|leader> <parent pid> <timeout ms> <command> [args...]
//
// TORTURE -> relay -> leader -> command
//
// The relay stays in TORTURE's process group, so Ctrl-C or a harness stopping
// that group reaches it. The leader starts a new process group and runs the
// command inside it. When the command exits, its time runs out, the relay
// passes on a stop, or the process above goes away (which covers SIGKILL), the
// leader ends that whole group with SIGKILL, itself included. The relay
// returns only after it has seen the group gone.
//
// The leader only ever signals its own group. It starts the command only after
// the process table shows that it leads that group, and a session leader cannot
// leave its group, so while it is alive the number cannot be anyone else's. The
// relay signals only the leader, through its handle. After the leader has
// exited, when the number could in principle be reused, the relay only reads
// the process table: nothing here signals a group from outside it.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { GROUP_GONE, GROUP_GONE_AFTER_CANCEL } from "./contained-process.ts";

const GROUP_NOT_CONFIRMED = 1;
// How long a command that is told to stop has before SIGKILL.
const GRACE_MS = 1000;
const CONFIRM_MS = 2000;
const PARENT_POLL_MS = 100;

const [role, parentPid, timeoutMs, command = "", ...args] = process.argv.slice(2);

function onStop(stop: (signal: NodeJS.Signals) => void): void {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stop(signal));
  setInterval(() => {
    if (process.ppid !== Number(parentPid)) stop("SIGTERM");
  }, PARENT_POLL_MS);
}

// The running processes of one group, read from the process table: /proc where
// there is one, else pgrep, which unlike ps is not setuid and so also works in
// a macOS sandbox. Sends no signal. Null when the table cannot be read.
function groupMembers(group: number): number[] | null {
  try {
    if (existsSync("/proc/self/stat")) {
      return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => {
        let stat: string;
        try {
          stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        } catch (error) {
          if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
          throw error;
        }
        // "pid (name) state ppid pgrp ..."; the name can hold any character.
        const [state = "", , pgrp] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        // An exited process nobody has collected yet runs nothing.
        return Number(pgrp) === group && !"ZX".includes(state);
      });
    }
    const listed = spawnSync("/usr/bin/pgrep", ["-a", "-g", String(group)], { encoding: "utf8" });
    if (listed.status === 1) return [];
    return listed.status === 0 ? listed.stdout.trim().split("\n").map(Number) : null;
  } catch {
    return null;
  }
}

function relay(): void {
  let cancelled = false;
  let leader: ChildProcess | undefined;
  onStop((signal) => {
    cancelled = true;
    leader?.kill(signal);
  });
  const started = spawn(process.execPath, ["--no-warnings", String(process.argv[1]), "leader", String(process.pid), String(timeoutMs), command, ...args], {
    detached: true,
    stdio: ["inherit", "inherit", "inherit", 3]
  });
  leader = started;
  started.once("error", () => process.exit(GROUP_NOT_CONFIRMED));
  started.once("exit", async () => {
    const giveUpAt = Date.now() + CONFIRM_MS;
    while (groupMembers(started.pid as number)?.length !== 0) {
      if (Date.now() > giveUpAt) process.exit(GROUP_NOT_CONFIRMED);
      await delay(10);
    }
    process.exit(cancelled ? GROUP_GONE_AFTER_CANCEL : GROUP_GONE);
  });
}

interface Report { status: number | null; signal: NodeJS.Signals | null; errorCode: string | null }

function lead(): void {
  // Not shown to lead a group of its own: signal nothing and start nothing.
  if (!groupMembers(process.pid)?.includes(process.pid)) process.exit(GROUP_NOT_CONFIRMED);
  let stopped: Report | null = null;
  const finish = (report: Report): void => {
    try {
      writeSync(3, JSON.stringify(report));
    } catch {
      // Nobody is reading any more; the group still has to go.
    }
    process.kill(-process.pid, "SIGKILL");
  };
  const stop = (signal: NodeJS.Signals, errorCode: string | null = null): void => {
    if (stopped !== null) return;
    const report: Report = { status: null, signal, errorCode };
    stopped = report;
    // This process is in the group too; its handler makes that a no-op.
    process.kill(-process.pid, signal);
    setTimeout(() => finish(report), GRACE_MS);
  };
  const failedToStart = (error: NodeJS.ErrnoException): void => finish({ status: null, signal: null, errorCode: error.code ?? "UNKNOWN" });
  onStop((signal) => stop(signal));
  try {
    const child = spawn(command, args, { stdio: "inherit" });
    child.once("error", failedToStart);
    child.once("exit", (status, signal) => finish(stopped ?? { status, signal, errorCode: null }));
  } catch (error) {
    failedToStart(error as NodeJS.ErrnoException);
  }
  setTimeout(() => stop("SIGTERM", "ETIMEDOUT"), Number(timeoutMs));
}

if (role === "relay") relay();
else if (role === "leader") lead();
else process.exit(GROUP_NOT_CONFIRMED);
