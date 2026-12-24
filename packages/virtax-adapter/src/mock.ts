import { connect as netConnect } from "node:net";
import type { ComputeProvider, CreateOciOpts, Duplex, EgressRule, Machine, MachineOpts } from "./provider.js";

/**
 * In-memory provider for unit tests and local development on a Mac.
 * It creates no VMs: points are ids, and capture waits a configurable delay so
 * the gateway's hold path is exercised.
 */
export class MockProvider implements ComputeProvider {
  private n = 0;
  readonly machines = new Map<string, Machine & { address: string; fromPoint?: string; tunnelTo?: { host: string; port: number } }>();
  readonly points = new Map<string, { machineId: string; at: number }>();
  readonly egress = new Map<string, EgressRule[]>();

  constructor(private readonly captureDelayMs = 15) {}

  /** register a machine that exists outside the mock: a local guestd whose channel port is reached over TCP */
  addMachine(id: string, address: string, tunnelTo?: { host: string; port: number }, name = id): void {
    this.machines.set(id, { id, name, address, tunnelTo });
  }

  /** dev stand-in for a Virtax tunnel: a TCP connection to the local guestd */
  tunnel(machineId: string): Promise<Duplex> {
    const m = this.machines.get(machineId);
    if (!m?.tunnelTo) return Promise.reject(new Error(`mock machine ${machineId} has no tunnel target`));
    const sock = netConnect(m.tunnelTo.port, m.tunnelTo.host);
    return new Promise((resolve, reject) => {
      sock.once("error", reject);
      sock.once("connect", () => {
        sock.off("error", reject);
        resolve({
          output: sock as AsyncIterable<Uint8Array>,
          write: (b) => new Promise<void>((r, j) => sock.write(b, (e) => (e ? j(e) : r()))),
          end: () => new Promise<void>((r) => sock.end(() => r())),
          close: async () => void sock.destroy(),
        });
      });
    });
  }

  readonly files = new Map<string, string | Uint8Array>();

  async createOciMachine(opts: CreateOciOpts): Promise<Machine> {
    const id = `mock-m-${++this.n}`;
    this.machines.set(id, { id, name: opts.name ?? id, address: `10.99.0.${this.n}` });
    return { id, name: opts.name ?? id };
  }

  async writeFile(machineId: string, path: string, data: string | Uint8Array): Promise<void> {
    this.files.set(`${machineId}:${path}`, data);
  }

  async exec(): Promise<{ code: number; stdout: string; stderr: string }> {
    return { code: 0, stdout: "", stderr: "" };
  }

  async createMachineFromPoint(pointId: string, opts: MachineOpts): Promise<Machine> {
    if (!this.points.has(pointId)) throw new Error(`no such point ${pointId}`);
    const id = `mock-m-${++this.n}`;
    const m = { id, name: opts.name ?? id, address: `10.99.0.${this.n}`, fromPoint: pointId };
    this.machines.set(id, m);
    return { id, name: m.name };
  }

  async capturePoint(machineId: string): Promise<{ pointId: string }> {
    if (!this.machines.has(machineId)) throw new Error(`no such machine ${machineId}`);
    await new Promise((r) => setTimeout(r, this.captureDelayMs));
    const pointId = `mock-p-${++this.n}`;
    this.points.set(pointId, { machineId, at: Date.now() });
    return { pointId };
  }

  async waitPointReady(pointId: string): Promise<void> {
    if (!this.points.has(pointId)) throw new Error(`no such point ${pointId}`);
  }

  forkFromPoint(pointId: string, opts: MachineOpts): Promise<Machine> {
    return this.createMachineFromPoint(pointId, opts);
  }

  async setEgress(machineId: string, rules: EgressRule[]): Promise<void> {
    this.egress.set(machineId, rules);
  }

  async machineAddress(machineId: string): Promise<string> {
    const m = this.machines.get(machineId);
    if (!m) throw new Error(`no such machine ${machineId}`);
    return m.address;
  }

  async machineIdForAddress(address: string): Promise<string | undefined> {
    for (const m of this.machines.values()) if (m.address === address) return m.id;
    return undefined;
  }

  async deleteMachine(machineId: string): Promise<void> {
    this.machines.delete(machineId);
  }

  async deletePoint(pointId: string): Promise<void> {
    this.points.delete(pointId);
  }
}
