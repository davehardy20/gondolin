import type { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";

import type { SandboxLogStream } from "./controller.ts";

/** VMM child processes that must be killed when the host process exits */
const activeChildren = new Set<ChildProcess>();
const failedSpawns = new WeakSet<ChildProcess>();
const closedChildren = new WeakSet<ChildProcess>();
let exitHookRegistered = false;

/** SIGKILL all tracked child processes (best-effort) */
export function killActiveChildren() {
  for (const child of activeChildren) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

/** Number of currently tracked child processes */
export function getActiveChildrenCount(): number {
  return activeChildren.size;
}

function registerExitHook() {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("exit", () => {
    killActiveChildren();
  });
}

/** Track a child so it is killed when the host process exits */
export function trackChild(child: ChildProcess) {
  registerExitHook();
  activeChildren.add(child);
  const cleanup = () => {
    activeChildren.delete(child);
    closedChildren.add(child);
    child.off("close", cleanup);
    child.off("error", onError);
  };
  const onError = () => {
    // Errors from kill/send do not establish that a spawned process exited.
    if (child.pid !== undefined) return;
    failedSpawns.add(child);
    cleanup();
  };
  child.once("close", cleanup);
  child.on("error", onError);
}

/** Re-emit child stdout/stderr chunks as `log` events on `emitter` */
export function forwardChildLogs(emitter: EventEmitter, child: ChildProcess) {
  child.stdout?.on("data", (chunk) => {
    emitter.emit("log", chunk.toString(), "stdout" satisfies SandboxLogStream);
  });
  child.stderr?.on("data", (chunk) => {
    emitter.emit("log", chunk.toString(), "stderr" satisfies SandboxLogStream);
  });
}

function bestEffort(fn: () => void) {
  try {
    fn();
  } catch {
    // ignore
  }
}

/**
 * Bounded shutdown of the owned VMM process: SIGTERM, then SIGKILL.
 * Wait for process exit and stdio closure, or a failed spawn without a PID.
 * At the deadline, detach this child's pipes so Node can exit, but reject:
 * detachment and successful signal delivery are not termination evidence.
 * This confirms the runner, not arbitrary descendants or delegated host work.
 */
export async function terminateChild(
  child: ChildProcess,
  options: {
    /** hard cap on waiting for process and stdio closure in `ms` */
    closeTimeoutMs?: number;
    /** delay between SIGTERM and SIGKILL in `ms` */
    sigkillAfterMs?: number;
  } = {},
): Promise<void> {
  const closeTimeoutMs = options.closeTimeoutMs ?? 10_000;
  const sigkillAfterMs = options.sigkillAfterMs ?? 3000;
  for (const value of [closeTimeoutMs, sigkillAfterMs]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 300_000) {
      throw new Error("Invalid VMM termination limit");
    }
  }
  if (closedChildren.has(child) || failedSpawns.has(child)) {
    return;
  }

  const hasExited = () =>
    typeof child.exitCode === "number" || typeof child.signalCode === "string";
  let closeHandler: (() => void) | null = null;
  let errorHandler: ((err: Error) => void) | null = null;

  const waitForClose = new Promise<"close">((resolve) => {
    closeHandler = () => {
      closedChildren.add(child);
      resolve("close");
    };
    errorHandler = () => {
      if (child.pid !== undefined) return;
      failedSpawns.add(child);
      closeHandler?.();
    };
    child.once("close", closeHandler);
    child.on("error", errorHandler);
  });

  if (!hasExited()) bestEffort(() => child.kill("SIGTERM"));

  const sigkillTimer = setTimeout(() => {
    if (!hasExited()) bestEffort(() => child.kill("SIGKILL"));
  }, sigkillAfterMs);

  // Bound both process termination and captured pipe drainage.
  let closeTimeoutTimer: NodeJS.Timeout | null = null;
  try {
    const outcome = await Promise.race([
      waitForClose,
      new Promise<"timeout">((resolve) => {
        closeTimeoutTimer = setTimeout(
          () => resolve("timeout"),
          closeTimeoutMs,
        );
      }),
    ]);
    if (outcome === "close") return;
  } finally {
    if (closeTimeoutTimer) {
      clearTimeout(closeTimeoutTimer);
    }
    clearTimeout(sigkillTimer);
    if (closeHandler) child.off("close", closeHandler);
    if (errorHandler) child.off("error", errorHandler);
  }

  // The child is still around: do not keep the event loop alive waiting for it.
  if (!hasExited()) bestEffort(() => child.kill("SIGKILL"));

  // Last resort: detach the child so it cannot keep Node alive.
  bestEffort(() => (child.stdin as any)?.destroy?.());
  bestEffort(() => (child.stdout as any)?.destroy?.());
  bestEffort(() => (child.stderr as any)?.destroy?.());
  bestEffort(() => child.unref());

  // Keep ownership tracking until actual close; never kill another VM here.
  throw new Error("VMM termination not confirmed before deadline");
}
