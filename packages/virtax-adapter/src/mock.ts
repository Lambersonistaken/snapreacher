import type { ComputeProvider, EgressRule, Machine, MachineOpts } from "./provider.js";

/**
 * In-memory provider for unit tests and local development on a Mac.
 * It creates no VMs: points are ids, and capture waits a configurable delay so
 * the gateway's hold path is exercised.
 */
export class MockProvider implements ComputeProvider {
  private n = 0;
  readonly machines = new Map<string, Machine & { address: string; fromPoint?: string }>();
  readonly points = new Map<string, { machineId: string; at: number }>();
  readonly egress = new Map<string, EgressRule[]>();

  constructor(private readonly captureDelayMs = 15) {}

  /** register a machine that exists outside the mock (e.g. a local guestd) */
  addMachine(id: string, address: string, name = id): void {
    this.machines.set(id, { id, name, address });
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
