// Provider-neutral compute interface (docs/spec.md §8).
// The Virtax implementation uses method names verified against the installed
// `virtax` TS SDK (0.1.20). Don't fill it in from memory.

export interface MachineOpts {
  name?: string;
  /** network the machine's eth0 joins */
  network?: string;
  /** egress for eth0; omitted = the network's default */
  egress?: EgressRule[];
  labels?: Record<string, string>;
}

export interface CreateOciOpts extends MachineOpts {
  /** registry reference, e.g. docker.io/library/node:22-slim */
  image: string;
  command: string[];
  env?: Record<string, string>;
  cpus?: number;
  memoryMiB?: number;
}

export interface Machine {
  id: string;
  name: string;
}

/** allow/deny rules, tried in order; what no rule matches is let out */
export interface EgressRule {
  action: "allow" | "deny";
  /** CIDR, e.g. 10.0.2.15/32 or 0.0.0.0/0 */
  to: string;
  protocol?: "tcp" | "udp" | "icmp";
  ports?: number[];
}

/** A byte stream to a port inside a machine, over the provider's own channel (no network). Same shape as the Virtax SDK's. */
export interface Duplex {
  readonly output: AsyncIterable<Uint8Array>;
  write(bytes: Uint8Array | string): Promise<void>;
  end(): Promise<void>;
  close(): Promise<void>;
}

export interface ComputeProvider {
  /** Connect to a port inside the machine without a net (Virtax: machine.tunnel). */
  tunnel(machineId: string, port: number): Promise<Duplex>;
  createOciMachine(opts: CreateOciOpts): Promise<Machine>;
  capturePoint(machineId: string): Promise<{ pointId: string }>;
  waitPointReady(pointId: string, timeoutMs: number): Promise<void>;
  /** The documented fork: wait for the point → copy its boot disk → start a machine from the point on the copy. */
  forkFromPoint(pointId: string, opts: MachineOpts): Promise<Machine>;
  setEgress(machineId: string, rules: EgressRule[]): Promise<void>;
  machineAddress(machineId: string): Promise<string>;
  /** Which machine a guest-reported address belongs to (clone detection, docs/spec.md §6). */
  machineIdForAddress(address: string): Promise<string | undefined>;
  writeFile(machineId: string, path: string, data: string | Uint8Array): Promise<void>;
  exec(machineId: string, command: string[], opts?: { env?: Record<string, string> }): Promise<{ code: number; stdout: string; stderr: string }>;
  deleteMachine(machineId: string): Promise<void>;
  deletePoint(pointId: string): Promise<void>;
}
