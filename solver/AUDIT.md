# Native solver verification

Use Emscripten 7.0.0, CMake 3.28+, Ninja and Python 3.10+ in a fresh checkout.
Run from the repository root with the Emscripten environment active.

```sh
sh tools/solver-build.sh
python3 tools/native-audit.py --scan --verify
```

The build replaces local solver/dist outputs. Verification reads the freshly
linked files in solver/build and compares both SHA-256 values with manifest.json.
Do this on the release platform before publishing. Do not refresh hashes merely
to silence differences. Inspect compiler versions, source revisions and flags.

CI configures the dependency tree on pull requests, pushes to main and Mondays.
It checks the inventory and queries OSV by public source commit. An unavailable
service, unexpected dependency or reported advisory fails the check. No match
does not guarantee coverage, particularly for Boost submodules. CI does not
perform the full release build.

native.cdx.json describes the build inputs, including GoogleTest and the
Emscripten runtime. It does not imply every component is linked into the WASM.
For upgrades review archive checksums, tags and associated commits in
CMakeLists.txt and tools/native-audit.py, then configure from scratch and run
`python3 tools/native-audit.py --write --scan`. Review the inventory diff.
