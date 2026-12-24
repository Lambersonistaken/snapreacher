# Clone-safety probe (Python). bench/clone-safety.sh forks it at call 1 and
# compares what sibling forks draw after the fork. See docs/spec.md §6.
import json, os, random, secrets, sys, tempfile, time, urllib.request, uuid

inst = random.Random()          # an instance the program made before the fork
seeded = random.Random(42)      # seeded on purpose: must stay deterministic
random.random(); inst.random(); next(tempfile._get_candidate_names()); uuid.uuid4(); secrets.token_hex(4)
before_fork = str(uuid.uuid4())

# call 1: the fork point. Every fork wakes up blocked right here.
urllib.request.urlopen("https://httpbin.org/uuid").read()
wall_ms = int(time.time() * 1000)

json.dump({
    "runtime": "python " + sys.version.split()[0],
    "cloneSafe": "sitecustomize" in sys.modules and hasattr(sys.modules["sitecustomize"], "_CloneSafeRandom"),
    "wallMs": wall_ms,
    "drawn": {
        "random.random()": random.random(),
        "random.Random() instance": inst.random(),
        "tempfile name": next(tempfile._get_candidate_names()),
        "uuid.uuid4()": str(uuid.uuid4()),
        "secrets.token_hex(8)": secrets.token_hex(8),
        "os.urandom [control]": os.urandom(8).hex(),
    },
    "expectSame": {
        "UUID drawn before the fork": before_fork,
        "random.Random(42) stream": seeded.random(),
    },
}, open("/opt/agent/result.json", "w"))
