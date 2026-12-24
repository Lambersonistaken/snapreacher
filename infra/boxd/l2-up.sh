#!/usr/bin/env bash
# Runs INSIDE the boxd machine. Boots a nested Ubuntu 24.04 VM ("L2") with KVM,
# where a single-node Virtax cluster is installed (boxd's own kernel can't load
# virtax_host.ko, so Virtax needs a kernel of its own).
set -euo pipefail

L2_DIR="$HOME/l2"
L2_CPUS="${L2_CPUS:-6}"
L2_MEM="${L2_MEM:-24G}"
L2_DISK="${L2_DISK:-70G}"

echo "== [1/5] packages"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq qemu-system-x86 qemu-utils cloud-image-utils >/dev/null
sudo usermod -aG kvm "$USER" || true

mkdir -p "$L2_DIR"
cd "$L2_DIR"

echo "== [2/5] cloud image"
if [ ! -f noble.img ]; then
  wget -q -O noble.img https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img
fi
if [ ! -f disk.qcow2 ]; then
  qemu-img create -q -f qcow2 -F qcow2 -b noble.img disk.qcow2 "$L2_DISK"
fi

echo "== [3/5] ssh key + cloud-init"
[ -f "$HOME/.ssh/l2" ] || ssh-keygen -q -t ed25519 -N '' -f "$HOME/.ssh/l2"
cat > user-data <<EOF
#cloud-config
hostname: virtax-l2
users:
  - name: ubuntu
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    ssh_authorized_keys:
      - $(cat "$HOME/.ssh/l2.pub")
package_update: false
EOF
cloud-localds seed.img user-data   # ISO9660 "cidata" volume, attached as a raw drive

echo "== [4/5] boot L2"
if [ -f l2.pid ] && sudo kill -0 "$(cat l2.pid)" 2>/dev/null; then
  echo "L2 already running (pid $(cat l2.pid))"
else
  sudo qemu-system-x86_64 \
    -name virtax-l2 -enable-kvm -cpu host \
    -smp "$L2_CPUS" -m "$L2_MEM" \
    -drive file=disk.qcow2,if=virtio,cache=none,aio=native \
    -drive file=seed.img,if=virtio,format=raw \
    -netdev user,id=n0,hostfwd=tcp::2222-:22,hostfwd=tcp::7400-:7400,hostfwd=tcp::7480-:7480 \
    -device virtio-net-pci,netdev=n0 \
    -display none -serial file:serial.log \
    -daemonize -pidfile l2.pid
  sudo chown "$USER" l2.pid serial.log 2>/dev/null || true
fi

echo "== [5/5] wait for ssh"
SSH="ssh -q -i $HOME/.ssh/l2 -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 ubuntu@127.0.0.1"
for i in $(seq 1 60); do
  if $SSH true 2>/dev/null; then echo "L2 ssh up after ~$((i*5))s"; break; fi
  sleep 5
done
$SSH 'uname -r; nproc; free -g | sed -n 2p; ls -l /dev/kvm; grep -Eo "vmx|svm" /proc/cpuinfo | sort -u'
echo "done. ssh into L2 with: $SSH"
