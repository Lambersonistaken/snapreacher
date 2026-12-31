// Snapreacher: runs, branch tree, step timeline, diff and clone safety on one page.
// State lives in the URL hash (#run=<id>&branch=<id>&tab=<tab>), so a view can be linked.
import { useEffect, useMemo, useState } from "react";
import { RiArrowLeftRightLine, RiPlayLine, RiQuestionLine, RiRestartLine, RiShieldCheckLine, RiTimeLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Select, SelectItem } from "@/components/base/select/select";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { TreeView, TreeViewItem } from "@/components/base/tree-view/tree-view";
import { ThemeToggle } from "@/components/application/theme/theme-toggle";
import { Button as AriaButton } from "react-aria-components";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { api, branchLabel, describeBranch, policyOf, type Branch, type Run, type Step } from "@/api";
import { Empty, usePoll } from "./app/bits";
import { Guide } from "./app/guide";
import { Logo } from "./app/logo";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Spinner } from "@/components/base/spinner/spinner";
import { Outcome, Siblings } from "./app/outcome";
import { ClonePanel, DiffView, ForkDialog } from "./app/panels";
import { Timeline } from "./app/timeline";

type TabKey = "timeline" | "diff" | "clones";

function readHash(): { run?: string; branch?: string; tab?: TabKey } {
  const p = new URLSearchParams(location.hash.slice(1));
  return { run: p.get("run") ?? undefined, branch: p.get("branch") ?? undefined, tab: (p.get("tab") as TabKey) ?? undefined };
}

export function App() {
  const initial = readHash();
  const [runId, setRunId] = useState<string | undefined>(initial.run);
  const [branchId, setBranchId] = useState<string | undefined>(initial.branch);
  const [tab, setTab] = useState<TabKey>(initial.tab ?? "timeline");
  const [forkStep, setForkStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [guide, setGuide] = useState(() => localStorage.getItem("snapreacher.guide") !== "hidden");
  const showGuide = (on: boolean) => {
    setGuide(on);
    localStorage.setItem("snapreacher.guide", on ? "shown" : "hidden");
  };

  // a template's own run is the machine runs are forked from, not something to inspect
  const runs = usePoll(async () => (await api.runs()).filter((r) => r.agent !== "template"), 3000, []);
  const branches = usePoll(runId ? () => api.branches(runId) : null, 2000, [runId]);
  const steps = usePoll(branchId ? () => api.steps(branchId) : null, 1500, [branchId]);

  // default selections: newest run, its first branch
  useEffect(() => {
    if (!runId && runs.data?.length) setRunId(runs.data[0]!.id);
  }, [runs.data, runId]);
  useEffect(() => {
    // only when nothing is selected: a branch just made by a fork or replay is not in the list until the next poll
    // and only from this run's list: right after switching runs the poll still holds the previous run's branches
    if (branches.data?.length && !branchId && branches.data[0]!.run_id === runId) setBranchId(branches.data[0]!.id);
  }, [branches.data, branchId, runId]);
  useEffect(() => {
    const p = new URLSearchParams();
    if (runId) p.set("run", runId);
    if (branchId) p.set("branch", branchId);
    p.set("tab", tab);
    history.replaceState(null, "", `#${p}`);
  }, [runId, branchId, tab]);

  // links and the back button change the hash: follow them
  useEffect(() => {
    const onHash = () => {
      const h = readHash();
      if (h.run) setRunId(h.run);
      if (h.branch) setBranchId(h.branch);
      if (h.tab) setTab(h.tab);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const branch = branches.data?.find((b) => b.id === branchId);
  // a selected branch that never shows up (an old link, a deleted run): after a while fall back to the run's first branch
  const missing = !!branchId && !!branches.data && !branch;
  useEffect(() => {
    if (!missing) return;
    const t = setTimeout(() => setBranchId(undefined), 30_000);
    return () => clearTimeout(t);
  }, [missing, branchId]);
  const run = runs.data?.find((r) => r.id === runId);

  const replay = async () => {
    if (!branch) return;
    setBusy(true);
    setNotice(null);
    try {
      const r = await api.replay(branch.id);
      branches.reload();
      setBranchId(r.branchId);
      setTab("diff");
      setNotice(`Replay started in ${r.forkMs} ms`);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const again = async () => {
    if (!run) return;
    setBusy(true);
    setNotice(null);
    try {
      const r = await api.again(run.id);
      runs.reload();
      setRunId(r.runId);
      setBranchId(r.branchId);
      setTab("timeline");
      setNotice(`New run started in ${r.forkMs} ms`);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-background-full font-sans text-text-primary">
      <header className="flex flex-wrap items-center gap-4 px-6 pt-5 pb-4">
        <div className="flex items-center gap-2.5">
          <Logo />
          <span className="text-title-3-semibold">Snapreacher</span>
        </div>
        <Select aria-label="Run" selectedKey={runId ?? null} onSelectionChange={(k) => { setRunId(String(k)); setBranchId(undefined); }} className="min-w-56" size="sm">
          {(runs.data ?? []).map((r) => (
            <SelectItem key={r.id} id={r.id}>
              {r.agent ?? "agent"} · {new Date(r.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </SelectItem>
          ))}
        </Select>
        {run ? (
          <span className="flex items-center gap-2 text-body-2-regular text-text-secondary">
            <StatusDot color={run.clone_safe ? "green" : "yellow"} />
            Clone safety {run.clone_safe ? "on" : "off"}
          </span>
        ) : null}
        <div className="ms-auto flex items-center gap-2">
          {notice ? <span className="text-body-2-regular text-text-secondary">{notice}</span> : null}
          <TooltipTrigger>
            <Button variant="secondary" size="small" leadingIcon={RiPlayLine} onClick={again} disabled={!run || busy}>
              New run
            </Button>
            <Tooltip className="max-w-72">Start the agent again on the same task, on a fresh machine. Uses your API key</Tooltip>
          </TooltipTrigger>
          <TooltipTrigger>
            <Button variant="secondary" size="small" leadingIcon={RiRestartLine} onClick={replay} disabled={!branch || busy}>
              Replay
            </Button>
            <Tooltip className="max-w-72">
              Rerun from the very start with this run's recorded answers. The first step where the agent asks something different is marked.
            </Tooltip>
          </TooltipTrigger>
          {!guide ? (
            <Button variant="ghost" size="small" leadingIcon={RiQuestionLine} onClick={() => showGuide(true)}>
              How it works
            </Button>
          ) : null}
          <ThemeToggle appearance="segmented" size="small" />
        </div>
      </header>

      {guide ? <Guide onClose={() => showGuide(false)} /> : null}

      {runs.data && !runs.data.length ? (
        <div className="px-6">
          <Empty>No runs yet. Build a template and start a run on it: bench/coding-agent.sh does both, for the Claude coding agent.</Empty>
        </div>
      ) : (
        <main className="grid gap-4 px-6 pb-8 lg:grid-cols-[300px_minmax(0,1fr)]">
          <aside className="h-max rounded-3xl border border-border-button-default bg-background-primary-default p-3">
            <h2 className="px-2 pt-1 pb-2 text-headline-semibold">Runs</h2>
            {branches.data ? (
              <BranchTree branches={branches.data} selected={branchId} onSelect={(id) => setBranchId(id)} />
            ) : (
              <Empty>{branches.error ?? "Loading…"}</Empty>
            )}
          </aside>

          <section className="min-w-0 rounded-3xl border border-border-button-default bg-background-primary-default p-4">
            {branch ? (
              <>
                <BranchHeader branch={branch} branches={branches.data ?? []} steps={steps.data} run={run} onSelect={setBranchId} />
                <Tabs selectedKey={tab} onSelectionChange={(k) => setTab(k as TabKey)} className="mt-3">
                  <TabList aria-label="Views">
                    <Tab id="timeline" icon={RiTimeLine} count={steps.data?.length}>
                      Steps
                    </Tab>
                    <Tab id="diff" icon={RiArrowLeftRightLine}>
                      Compare
                    </Tab>
                    <Tab id="clones" icon={RiShieldCheckLine}>
                      Clone safety
                    </Tab>
                  </TabList>
                  <TabPanel id="timeline" className="pt-4">
                    <Timeline steps={steps.data} onFork={setForkStep} />
                  </TabPanel>
                  <TabPanel id="diff" className="pt-4">
                    <DiffView branch={branch} branches={branches.data ?? []} />
                  </TabPanel>
                  <TabPanel id="clones" className="pt-4">
                    <ClonePanel branchId={branch.id} />
                  </TabPanel>
                </Tabs>
              </>
            ) : branchId ? (
              // a branch just made by a restart, New run or replay: it shows up with the next poll of the list
              <Empty>
                <span className="inline-flex items-center gap-2">
                  <Spinner size="sm" />
                  Starting…
                </span>
              </Empty>
            ) : (
              <Empty>Pick a run.</Empty>
            )}
          </section>
        </main>
      )}

      {branch && forkStep ? (
        <ForkDialog
          branch={branch}
          step={forkStep}
          onClose={() => setForkStep(null)}
          onForked={(id, note) => {
            setForkStep(null);
            branches.reload();
            setBranchId(id);
            setTab("timeline");
            setNotice(note);
          }}
        />
      ) : null}
    </div>
  );
}

/** The task the run was given, when it says one. */
function TaskLine({ run }: { run: Run }) {
  let prompt: string | null = null;
  try {
    const t = JSON.parse(run.task ?? "{}") as { prompt?: string };
    prompt = t.prompt ?? (run.agent === "coding-agent" ? "The tests in this project fail. Make them pass." : null);
  } catch {
    prompt = null;
  }
  if (!prompt) return null;
  return (
    <p title={prompt} className="truncate text-body-2-regular text-text-secondary">
      <span className="text-text-tertiary">Task</span> “{prompt}”
    </p>
  );
}

function BranchHeader({
  branch,
  branches,
  steps,
  run,
  onSelect,
}: {
  branch: Branch;
  branches: Branch[];
  steps: Step[] | undefined;
  run?: Run;
  onSelect: (id: string) => void;
}) {
  const own = steps?.filter((s) => !s.inherited_from).length ?? 0;
  const inherited = (steps?.length ?? 0) - own;
  return (
    <div className="flex flex-col gap-4 px-1">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-title-3-semibold">{branchLabel(branch)}</h1>
            <span className="text-body-2-regular text-text-secondary">{describeBranch(branch, branches)}</span>
          </div>
          {run ? <TaskLine run={run} /> : null}
        </div>
        <TooltipTrigger>
          <AriaButton className="mt-1 rounded font-mono text-caption-1-regular text-text-tertiary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
            {own + inherited} step{own + inherited === 1 ? "" : "s"}
          </AriaButton>
          <Tooltip className="max-w-80 text-start">
            {own} made here{inherited ? `, ${inherited} copied from before the restart` : ""}. Branch {branch.id}, machine {branch.machine_id ?? "none"}, clone generation {branch.generation}.
          </Tooltip>
        </TooltipTrigger>
      </div>
      <Outcome branch={branch} />
      <Siblings branch={branch} branches={branches} onSelect={onSelect} />
    </div>
  );
}

function BranchTree({ branches, selected, onSelect }: { branches: Branch[]; selected?: string; onSelect: (id: string) => void }) {
  const children = useMemo(() => {
    const m = new Map<string | null, Branch[]>();
    for (const b of branches) {
      const k = b.parent_branch_id && branches.some((x) => x.id === b.parent_branch_id) ? b.parent_branch_id : null;
      m.set(k, [...(m.get(k) ?? []), b]);
    }
    return m;
  }, [branches]);
  const render = (b: Branch): React.ReactNode => {
    const p = policyOf(b);
    return (
      <TreeViewItem
        key={b.id}
        id={b.id}
        label={branchLabel(b)}
        icon={null}
        trailingContent={
          // how a restart was answered; an original run needs no chip
          b.parent_branch_id ? (
            <Chip variant="caption" color={p.mode === "edited" ? "purple" : "soft"}>
              {b.fork_seq === 0 ? "replay" : p.mode === "edited" ? "your answer" : p.mode === "recorded" ? "same answer" : "asked again"}
            </Chip>
          ) : null
        }
      >
        {(children.get(b.id) ?? []).map(render)}
      </TreeViewItem>
    );
  };
  return (
    <TreeView
      aria-label="Branches"
      size="sm"
      selectedKeys={selected ? [selected] : []}
      defaultExpandedKeys={branches.map((b) => b.id)}
      onSelectionChange={(keys) => {
        if (keys === "all") return;
        const id = [...keys][0];
        if (id) onSelect(String(id));
      }}
    >
      {(children.get(null) ?? []).map(render)}
    </TreeView>
  );
}
