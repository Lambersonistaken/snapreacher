// ComputeProvider on Virtax, through the `virtax` TS SDK (0.1.20).
// Every call used here was checked against the SDK's .d.ts files: connect(),
// client.machine.{create,capture,get,list,exec,setEgress,stop,remove,device.net,fs.write},
// client.image.{oci,point}, client.disk.copy, client.point.{get,remove}.
import { connect, GiB, type Arrival, type Client, type DiskId, type MachineId, type NetworkId, type PointId, type Egress, type Machine as VxMachine, type OciPoint, type Rule } from "virtax";
import type { ComputeProvider, CreateOciOpts, EgressRule, Machine, MachineOpts } from "./provider.js";

const MiB = (n: number) => GiB(n / 1024);
// The SDK types ids as template literals (`mch_${string}`); this adapter takes plain strings at its edge.
const mid = (s: string) => s as MachineId;
const pid = (s: string) => s as PointId;
const nid = (s: string) => s as NetworkId;
const did = (s: string) => s as DiskId;

export class VirtaxProvider implements ComputeProvider {
  /** guest address → machine id; refreshed from the API on a miss */
  private readonly byAddress = new Map<string, string>();
  /** machine id → the network its eth0 is on (forks join the same one) */
  private readonly netOf = new Map<string, NetworkId>();

  private constructor(private readonly client: Client) {}

  /** Reads VIRTAX_API / VIRTAX_API_KEY, as vx does. The key is never logged or stored. */
  static async connect(): Promise<VirtaxProvider> {
    return new VirtaxProvider(await connect());
  }

  async createOciMachine(o: CreateOciOpts): Promise<Machine> {
    const from = await this.client.image.oci(o.image);
    const network = o.network ? nid(o.network) : (await this.client.network.create({ name: `${o.name ?? "snapreacher"}-net` })).id;
    const m = await this.client.machine.create(
      {
        name: o.name,
        from,
        command: o.command,
        env: o.env,
        cpus: o.cpus ?? 1,
        memory: MiB(o.memoryMiB ?? 1024),
        devices: [this.client.machine.device.net({ network, name: "eth0", egress: toEgress(o.egress) })],
      },
      { wait: true },
    );
    const vm = arrived(m, "create");
    this.remember(vm);
    return { id: vm.id, name: o.name ?? vm.id };
  }

  async capturePoint(machineId: string): Promise<{ pointId: string }> {
    // Without `wait`: capture answers in ~15 ms; readiness is tracked separately (docs/spec.md §5).
    const p = await this.client.machine.capture(mid(machineId));
    return { pointId: p.id };
  }

  async waitPointReady(pointId: string, timeoutMs = 60_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const p = await this.client.point.get(pid(pointId));
      if (p.ready) return;
      if (p.failed) throw new Error(`point ${pointId} failed: ${p.failed}`);
      if (Date.now() > until) throw new Error(`point ${pointId} not ready after ${timeoutMs} ms`);
      await sleep(25);
    }
  }

  async forkFromPoint(pointId: string, opts: MachineOpts): Promise<Machine> {
    await this.waitPointReady(pointId);
    const point = (await this.client.point.get(pid(pointId))) as OciPoint;
    const bootId = point.disks["boot"];
    if (!bootId) throw new Error(`point ${pointId} has no boot disk`);
    const boot = await this.client.disk.copy(bootId, { name: opts.name ? `${opts.name}-boot` : undefined }, { wait: true });
    let network = opts.network ? nid(opts.network) : this.netOf.get(point.of);
    if (!network) {
      // after a restart the map is empty: ask Virtax which network the source machine is on
      const src = await this.client.machine.get(mid(point.of)).catch(() => undefined);
      if (src) this.remember(src);
      network = this.netOf.get(point.of);
    }
    if (!network) throw new Error(`no network for a fork of ${point.of}; pass opts.network`);
    const m = await this.client.machine.create(
      {
        name: opts.name,
        from: await this.client.image.point(point, { disk: boot }),
        devices: [this.client.machine.device.net({ network, name: "eth0", egress: toEgress(opts.egress) })],
      },
      { wait: true },
    );
    const vm = arrived(m, "fork");
    this.remember(vm);
    return { id: vm.id, name: opts.name ?? vm.id };
  }

  async setEgress(machineId: string, rules: EgressRule[]): Promise<void> {
    await this.client.machine.setEgress(mid(machineId), "eth0", toEgress(rules) ?? true);
  }

  async machineAddress(machineId: string): Promise<string> {
    const m = await this.client.machine.get(mid(machineId));
    this.remember(m);
    const ip = netOf(m)?.ip;
    if (!ip) throw new Error(`machine ${machineId} has no net address`);
    return ip;
  }

  async machineIdForAddress(address: string): Promise<string | undefined> {
    const hit = this.byAddress.get(address);
    if (hit) return hit;
    for (const m of await this.client.machine.list()) this.remember(m);
    return this.byAddress.get(address);
  }

  tunnel(machineId: string, port: number) {
    return this.client.machine.tunnel(mid(machineId), port);
  }

  async writeFile(machineId: string, path: string, data: string | Uint8Array): Promise<void> {
    await this.client.machine.fs.write(mid(machineId), path, data);
  }

  async exec(machineId: string, command: string[], opts?: { env?: Record<string, string> }) {
    const r = await this.client.machine.exec(mid(machineId), command, opts?.env ? { env: opts.env } : undefined);
    const dec = new TextDecoder();
    return { code: r.code, stdout: dec.decode(r.output), stderr: dec.decode(r.errors) };
  }

  async deleteMachine(machineId: string): Promise<void> {
    try {
      await this.client.machine.stop(mid(machineId), { force: true, wait: true });
    } catch {
      /* already stopped */
    }
    await this.client.machine.remove(mid(machineId), { disks: "all" });
    for (const [a, id] of this.byAddress) if (id === machineId) this.byAddress.delete(a);
    this.netOf.delete(machineId);
  }

  async deletePoint(pointId: string): Promise<void> {
    await this.client.point.remove(pid(pointId));
  }

  private remember(m: VxMachine): void {
    const net = netOf(m);
    if (!net) return;
    if (net.ip) this.byAddress.set(net.ip, m.id);
    this.netOf.set(m.id, net.network);
  }
}

function netOf(m: VxMachine) {
  return m.devices.find((d): d is Extract<typeof d, { kind: "net" }> => d.kind === "net");
}

/** `create(..., { wait: true })` answers with an Arrival: the machine got there, or the start was called off or overtaken. */
function arrived(a: Arrival, what: string): VxMachine {
  if ("arrived" in a) return a.arrived;
  if ("calledOff" in a) throw new Error(`${what} called off (${a.doing}): ${a.why}`);
  throw new Error(`${what} overtaken by a later change to ${a.overtaken.id}`);
}

function toEgress(rules?: EgressRule[]): Egress | undefined {
  if (!rules) return undefined;
  return rules.map<Rule>((r) => ({ action: r.action, to: r.to, protocol: r.protocol, ports: r.ports }));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
