"""Audit a clean Ninja / Emscripten configuration from the repository root."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument("--write", action="store_true", help="refresh the reviewed CycloneDX inventory")
parser.add_argument("--scan", action="store_true", help="check the source commits against OSV")
parser.add_argument("--verify", action="store_true", help="compare rebuilt outputs with the release manifest")
args = parser.parse_args()
root = Path("solver")
manifest = json.loads((root / "manifest.json").read_text())
cmake = (root / "CMakeLists.txt").read_text()
deps = root / "build/_deps"
bom = root / "native.cdx.json"
components = []
queries = []


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def add(repo, version, commit, checksum=None):
    require(re.fullmatch("[a-f0-9]{40}", commit), repo)
    component = dict(type="library", name=repo, version=version,
                     purl=f"pkg:github/{repo.lower()}@{version}",
                     externalReferences=[dict(type="vcs", url=f"https://github.com/{repo}/tree/{commit}")])
    if checksum:
        component["hashes"] = [dict(alg="SHA-256", content=checksum)]
    components.append(component)
    queries.append({"commit": commit})


# Archive digests are computed from the actual downloads. Map each reviewed
# release to its source commit for OSV (which cannot query a tarball digest).
archives = {
    "boost": ("boostorg/boost", "boost-1.84.0", "ad09f667e61e18f5c31590941e748ac38e5a81bf"),
    "highs": ("ERGO-Code/HiGHS", "v1.13.1", "1d267d97c16928bb5f86fcb2cba2d20f94c8720c"),
    "json": ("nlohmann/json", "v3.11.3", "9cca280a4d0ccf0c08f47a99aa71d1b0e52f8d03"),
}
require(manifest["emscripten"] == "7.0.0", "Review the new Emscripten commit")
add("emscripten-core/emscripten", "7.0.0", "777e6e5db7b4990bcaeb1b9998ed642cc84e6629")
for src in sorted(deps.glob("*-src")):
    name = src.name[:-4]
    if name in archives:
        repo, tag, commit = archives[name]
        block = re.search(r"FetchContent_Declare\(" + name + r"\s+URL (\S+)\s+URL_HASH SHA256=([a-f0-9]{64})", cmake, re.I)
        require(block and f"github.com/{repo}/" in block[1] and f"/{tag}" in block[1], name)
        archive = deps / f"{name}-subbuild/{name}-populate-prefix/src" / block[1].split("/")[-1]
        require(digest(archive) == block[2], f"Archive mismatch: {name}")
        add(repo, tag, commit, block[2])
    else:
        def git(*command):
            return subprocess.check_output(["git", "-C", src, *command], text=True).strip()
        require((src / ".git").exists(), f"Untracked source: {name}")
        repo = git("remote", "get-url", "origin")
        require(repo.startswith("https://github.com/"), name)
        commit = git("rev-parse", "HEAD")
        if name == "packingsolver":
            require(commit == manifest["packingsolver"], name)
        add(repo.removeprefix("https://github.com/").removesuffix(".git"), commit, commit)

require(len(components) >= 15, "Incomplete CMake dependency tree")
data = json.dumps(dict(bomFormat="CycloneDX", specVersion="1.5", version=1,
                       components=components), indent=2) + "\n"
if args.write:
    bom.write_text(data)
require(data == bom.read_text(), "Dependency drift: review and regenerate the SBOM")
print(len(components), "components verified")
if args.verify:
    for name in ("packingsolver.js", "packingsolver.wasm"):
        require(digest(root / "build" / name) == manifest["files"][name], f"Release mismatch: {name}")
        print(name, "matches release")
if args.scan:
    req = urllib.request.Request("https://api.osv.dev/v1/querybatch",
                                 json.dumps({"queries": queries}).encode(),
                                 {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as response:
        results = json.load(response)["results"]
    require(len(results) == len(queries), "Incomplete OSV response")
    for item, result in zip(components, results):
        require(not result.get("error"), str(result))
        print(item["name"], [v["id"] for v in result.get("vulns", [])])
    require(not any(r.get("vulns") or r.get("next_page_token") for r in results), "Review OSV findings")
