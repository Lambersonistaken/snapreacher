# Snapreacher clone safety for Python (docs/spec.md §6). Loaded at interpreter
# start through PYTHONPATH, so agent code needs no change.
#
# A fork copies process memory, so the Mersenne Twister state behind `random`
# and tempfile's name generator are copied too, and sibling forks draw the same
# values. The kernel is fine (vmgenid), and os.urandom, uuid4 and secrets read it.
#
# - The `random` module functions read the kernel per call, until the program
#   seeds them on purpose (random.seed(x) or setstate). A seeded stream stays
#   deterministic, and so stays the same in every fork, which is what seeding asks for.
# - tempfile names come from the kernel.
# - random.Random() instances created without a seed are reseeded from the kernel
#   when guestd sends a clone notice, before the clone's pending call is answered.
import os as _os

if _os.environ.get("SNAPREACHER_CLONESAFE") != "0":
    import json as _json
    import random as _random
    import socket as _socket
    import tempfile as _tempfile
    import threading as _threading
    import weakref as _weakref

    _SYS = _random.SystemRandom()
    _unseeded = _weakref.WeakSet()

    class _CloneSafeRandom(_random.Random):
        """Kernel-backed until seeded with a value; deterministic after that."""

        _seeded = False

        def seed(self, a=None, version=2):
            super().seed(a, version)
            self._seeded = a is not None

        def setstate(self, state):
            super().setstate(state)
            self._seeded = True

        def random(self):
            return super().random() if self._seeded else _SYS.random()

        def getrandbits(self, k):
            return super().getrandbits(k) if self._seeded else _SYS.getrandbits(k)

    _inst = _CloneSafeRandom()
    _random._inst = _inst
    for _name in (
        "seed random uniform triangular randint choice randrange sample shuffle choices normalvariate "
        "lognormvariate expovariate vonmisesvariate gammavariate gauss betavariate paretovariate "
        "weibullvariate getstate setstate getrandbits randbytes binomialvariate"
    ).split():
        if hasattr(_inst, _name):
            setattr(_random, _name, getattr(_inst, _name))

    # random.Random() made by the program: remember the unseeded ones, reseed them on clone.
    _orig_seed = _random.Random.seed

    def _tracking_seed(self, a=None, version=2):
        _orig_seed(self, a, version)
        if type(self) is _random.Random:
            if a is None:
                _unseeded.add(self)
            else:
                _unseeded.discard(self)

    _random.Random.seed = _tracking_seed

    class _KernelNames(_tempfile._RandomNameSequence):
        @property
        def rng(self):
            return _SYS

    _tempfile._RandomNameSequence = _KernelNames
    _tempfile._name_sequence = None

    def _on_cloned(msg):
        for r in list(_unseeded):
            _orig_seed(r, None)  # fresh kernel seed
        _tempfile._name_sequence = None

    def _listen():
        path = _os.environ.get("SNAPREACHER_CLONE_SOCK", "/run/snapreacher/clone.sock")
        try:
            s = _socket.socket(_socket.AF_UNIX, _socket.SOCK_STREAM)
            s.connect(path)
        except OSError:
            return
        s.sendall((_json.dumps({"t": "sub", "pid": _os.getpid(), "runtime": "python"}) + "\n").encode())
        f = s.makefile("r")
        for line in f:
            try:
                msg = _json.loads(line)
            except ValueError:
                continue
            if msg.get("t") != "cloned":
                continue
            try:
                _on_cloned(msg)
            finally:
                s.sendall((_json.dumps({"t": "ack", "pid": _os.getpid(), "generation": msg.get("generation")}) + "\n").encode())

    _threading.Thread(target=_listen, name="snapreacher-clone", daemon=True).start()
