// What guestd does when it learns it is a clone, before it lets any pending call
// be answered (docs/spec.md §6). The order matters: the agent is blocked on its
// pending call, so everything here happens before the clone runs a single line
// past the fork point.
//
// 1. Mix the host's entropy into the kernel pool. (Defence in depth: Virtax's
//    vmgenid already makes the kernel reseed.)
// 2. Step the wall clock to host time. A Point restored later wakes up with the
//    clock it had when it was captured.
// 3. Notify every subscribed process (the Node and Python preloads) and wait for
//    their acks, so their hooks run before the answer arrives.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname } from "node:path";
import { LineSplitter, type CloneReport } from "@snapreacher/core";
import type { ClonedInfo } from "./channel.js";

const ACK_TIMEOUT_MS = 1000;
/** below this the clock is left alone: the gateway's timestamp is itself a few ms old */
const STEP_THRESHOLD_MS = 250;

interface Subscriber {
  sock: Socket;
  pid: number;
  runtime: string;
  waiting?: { generation: number; done: (acked: boolean) => void };
}

export class CloneSafety {
  private readonly subs = new Set<Subscriber>();

  constructor(
    private readonly sockPath: string,
    /** off for "stock" runs in the evaluation: measure, change nothing */
    private readonly enabled: () => boolean,
    private readonly log: (m: string) => void,
  ) {}

  start(): Promise<void> {
    mkdirSync(dirname(this.sockPath), { recursive: true });
    if (existsSync(this.sockPath)) rmSync(this.sockPath);
    const server = createServer((sock) => this.adopt(sock));
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.sockPath, () => resolve());
    });
  }

  private adopt(sock: Socket): void {
    const sub: Subscriber = { sock, pid: 0, runtime: "?" };
    const lines = new LineSplitter();
    sock.on("data", (d) => {
      for (const l of lines.push(d)) {
        let msg: { t?: string; pid?: number; runtime?: string; generation?: number };
        try {
          msg = JSON.parse(l);
        } catch {
          continue;
        }
        if (msg.t === "sub") {
          sub.pid = msg.pid ?? 0;
          sub.runtime = msg.runtime ?? "?";
          this.subs.add(sub);
        } else if (msg.t === "ack" && sub.waiting && msg.generation === sub.waiting.generation) {
          sub.waiting.done(true);
        }
      }
    });
    const gone = () => {
      this.subs.delete(sub);
      sub.waiting?.done(false);
    };
    sock.on("close", gone);
    sock.on("error", gone);
  }

  async onCloned(info: ClonedInfo): Promise<Omit<CloneReport, "t">> {
    const t0 = performance.now();
    const clockSkewMs = Math.round(Date.now() - info.hostTimeMs);
    const enabled = this.enabled();
    let entropyInjected = false;
    let clockStepped = false;
    let acked = 0;
    const subscribers = this.subs.size;

    if (enabled) {
      try {
        // Writing to /dev/urandom mixes the bytes into the pool (it does not credit entropy; vmgenid already reseeded).
        writeFileSync("/dev/urandom", Buffer.from(info.entropyB64, "base64"));
        entropyInjected = true;
      } catch (e) {
        this.log(`clone safety: entropy: ${(e as Error).message}`);
      }

      if (Math.abs(clockSkewMs) > STEP_THRESHOLD_MS) {
        try {
          // host time + the time spent since the frame arrived
          const target = (info.hostTimeMs + (performance.now() - t0)) / 1000;
          execFileSync("date", ["-u", "-s", `@${target.toFixed(3)}`], { stdio: "ignore" });
          clockStepped = true;
        } catch (e) {
          this.log(`clone safety: clock step: ${(e as Error).message}`);
        }
      }

      acked = await this.notify(info);
      try {
        mkdirSync("/run/snapreacher", { recursive: true });
        writeFileSync("/run/snapreacher/generation", `${info.generation}\n`);
      } catch {
        /* best effort */
      }
    }

    const ms = Math.round(performance.now() - t0);
    this.log(
      `clone safety (gen ${info.generation}): skew ${clockSkewMs} ms${clockStepped ? " → stepped" : ""}, entropy ${entropyInjected ? "mixed" : "-"}, acks ${acked}/${subscribers}, ${ms} ms${enabled ? "" : " [disabled]"}`,
    );
    return { generation: info.generation, clockSkewMs, clockStepped, entropyInjected, subscribers, acked, ms, enabled };
  }

  /** Tell every subscriber, resolve with how many acknowledged within the timeout. */
  private async notify(info: ClonedInfo): Promise<number> {
    const msg = JSON.stringify({ t: "cloned", generation: info.generation, branchId: info.branchId, runId: info.runId }) + "\n";
    let acked = 0;
    await Promise.all(
      [...this.subs].map(
        (sub) =>
          new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              sub.waiting = undefined;
              this.log(`clone safety: pid ${sub.pid} (${sub.runtime}) did not ack in ${ACK_TIMEOUT_MS} ms`);
              resolve();
            }, ACK_TIMEOUT_MS);
            sub.waiting = {
              generation: info.generation,
              done: (ok) => {
                clearTimeout(timer);
                if (ok) acked++;
                sub.waiting = undefined;
                resolve();
              },
            };
            sub.sock.write(msg);
          }),
      ),
    );
    return acked;
  }
}
