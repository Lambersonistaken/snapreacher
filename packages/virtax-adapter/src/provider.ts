// Provider-neutral compute interface (docs/spec.md §8).
// The Virtax implementation must use method names verified against the
// installed `virtax` TS SDK. Do not fill it in from memory.

export interface MachineOpts {
  name?: string;
  vcpu?: number;
  memoryMiB?: number;
  labels?: Record<string, string>;
}

export interface Machine {
  id: string;
  name: string;
}

export interface EgressRule {
  /** CIDR the machine may reach */
  cidr: string;
  protocol: "tcp" | "udp";
  ports?: number[];
}

export interface ComputeProvider {
  createMachineFromPoint(pointId: string, opts: MachineOpts): Promise<Machine>;
  capturePoint(machineId: string): Promise<{ pointId: string }>;
  waitPointReady(pointId: string, timeoutMs: number): Promise<void>;
  /** The documented 4-step fork: capture → wait ready → copy disks → start. */
  forkFromPoint(pointId: string, opts: MachineOpts): Promise<Machine>;
  setEgress(machineId: string, rules: EgressRule[]): Promise<void>;
  machineAddress(machineId: string): Promise<string>;
  /** Which machine a guest-reported address belongs to (clone detection, docs/spec.md §6). */
  machineIdForAddress(address: string): Promise<string | undefined>;
  deleteMachine(machineId: string): Promise<void>;
  deletePoint(pointId: string): Promise<void>;
}
