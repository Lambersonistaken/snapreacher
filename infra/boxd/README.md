# Dev environment: Virtax on a boxd machine

boxd's own kernel can't load `virtax_host.ko`, so Virtax runs in a nested VM with its own kernel:

```
boxd machine (8 vCPU / 32 GiB, kvm_amd nested=1)
 └─ L2: Ubuntu 24.04 VM under QEMU/KVM (6 vCPU, 24 GiB, kernel 6.17.0-42-generic)
     └─ single-node Virtax (ctl-0, worker-0, ingress-0; file pool 40 GiB)
         └─ agent microVMs
```

Nested three levels deep: fine for development, not for absolute benchmark numbers. Report ratios and always state the environment.

## 1. boxd machine

```bash
boxd machine new <name> --vcpu 8 --memory 32G
boxd machine config set <name> auto-hibernate.timeout 0   # nested VM looks idle to boxd's network-based timers
```

## 2. L2 VM

```bash
boxd machine cp --mode 755 infra/boxd/l2-up.sh <name>:l2-up.sh
boxd machine exec <name> -- 'bash -o pipefail -c "/home/boxd/l2-up.sh 2>&1 | tee /home/boxd/l2-up.log"'
```

`machine exec` runs commands with `sh`, so wrap anything that needs bash.

SSH into L2 from the boxd machine:

```bash
ssh -i ~/.ssh/l2 -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null ubuntu@127.0.0.1
```

## 3. Kernel 6.17 in L2

```bash
sudo apt-get update
sudo apt-get install -y linux-image-6.17.0-42-generic linux-headers-6.17.0-42-generic \
  linux-modules-extra-6.17.0-42-generic dkms build-essential
sudo reboot
# check: uname -r → 6.17.0-42-generic; grep MAPPING_DIRTY /boot/config-$(uname -r) → =y
```

## 4. Virtax single node, installed from inside L2

L2 SSHes to its own card address (`ens3`, 10.0.2.15 under QEMU user networking):

```bash
ssh-keygen -t ed25519 -N '' -f ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub >> ~/.ssh/authorized_keys
ssh -o StrictHostKeyChecking=accept-new ubuntu@10.0.2.15 'sudo -n true'

mkdir -p ~/virtax-cluster && cd ~/virtax-cluster
curl -fsSLO https://storage.googleapis.com/virtax-releases/latest/virtax-install-linux-x86_64
curl -fsSLO https://storage.googleapis.com/virtax-releases/latest/SHA256SUMS
grep ' virtax-install-linux-x86_64$' SHA256SUMS | sha256sum -c
chmod +x virtax-install-linux-x86_64 && mv virtax-install-linux-x86_64 virtax-install
./virtax-install init --example single-node
```

Edit `cluster.toml`:
- `192.0.2.10` → `10.0.2.15` everywhere;
- `outside = "ens3"`;
- pool `size = "40GiB"`.

Then:

```bash
./virtax-install up cluster.toml --dry-run
./virtax-install up cluster.toml
```

Keep `.virtax-state/` next to `cluster.toml`. It holds the cluster's secrets and the operator API key, and every later `up` needs it.

## 5. The model API key, for the coding agent

The key lives in one file on L2, readable by its owner only. snapreacherd loads it at start
(`SNAPREACHER_SECRETS_FILE`, default `~/.snapreacher/secrets.env`) and logs only the variable names.
The agent's machine never sees it: the agent sends the placeholder `snapreacher-placeholder`, and the
gateway puts the real value into requests to the provider's host only (`config/snapreacher.json`:
`ANTHROPIC_API_KEY` for `api.anthropic.com`, `OPENAI_API_KEY` for `api.openai.com`).
Recorded requests have the header redacted and the value scrubbed from bodies.

On L2, store the key you have (one line each; `>>` appends, so both can live in the file):

```bash
mkdir -p ~/.snapreacher && chmod 700 ~/.snapreacher
# OpenAI (platform.openai.com, API keys), for LLM=openai:
read -rsp "OpenAI API key: " K && printf 'OPENAI_API_KEY=%s\n' "$K" >> ~/.snapreacher/secrets.env && unset K && chmod 600 ~/.snapreacher/secrets.env
# Anthropic (platform.claude.com, API keys), for the default LLM=anthropic:
read -rsp "Anthropic API key: " K && printf 'ANTHROPIC_API_KEY=%s\n' "$K" >> ~/.snapreacher/secrets.env && unset K && chmod 600 ~/.snapreacher/secrets.env
```

Then `LLM=openai bench/coding-agent.sh` (or no `LLM` for Claude) runs the agent and forks it.

`read -s` keeps the key off the screen and out of shell history. snapreacherd refuses to start if the
file is readable by anyone else. Restart the gateway after changing it (`bench/coding-agent.sh` does).
