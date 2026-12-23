# TinyCutList

[![Support me on Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/K8C82AR8S0)

Cut lists and cutting diagrams for [Hew](https://hew3d.com), as a plugin written in TypeScript on Hew's plugin API.

**Status: early.** TinyCutList runs two ways:

- **Inside Hew**, as a plugin with its own window, from Hew `1.6.0-pre.2` on (a preview: plugins are behind Settings > Preview, and installed from a folder in developer mode). It also answers bus commands, which an agent or `hew-cli` calls: see [Inside Hew](#inside-hew).
- **As a command line tool** on `hew-cli`, Hew's command-line bus: it prints a model's parts list (Markdown, CSV or JSON) and makes a printable page with the cutting plans for sheets and bars.

## Where it comes from

TinyCutList is an independent project. It is **not OpenCutList** and isn't affiliated with it.

It started in October 2026 as a port of [OpenCutList](https://github.com/lairdubois/lairdubois-opencutlist-sketchup-extension), the SketchUp extension by L'Air du Bois, worked on for two weeks together with its author, Boris Beaulant. He then stepped back, and the plugin goes on under its own name. OpenCutList is the reference it was built from: the vocabulary, the material types and several rules come from it, and Boris's reviews shaped the part model. The history of this repository keeps that work, moved from the pull requests of `lairdubois/lairdubois-opencutlist-hew-extension`.

The plugin system it runs on is designed by Kurt Granroth in [hew3d/hew#60](https://github.com/hew3d/hew/issues/60).

## Layout

| Path | What |
|---|---|
| `hew-plugin.json` | The plugin manifest (Hew's format, `docs/agents/PLUGINS.md` in Hew). `npm run plugin:build` copies it into the package. |
| `src/host/` | The only door to Hew. `Host` is the interface (`query`, `transact`, `read`). `HewCliHost` drives `hew-cli mcp` for development, while `RecordingHost` and `ReplayHost` record Hew's answers and replay them in tests. `SdkHost` (`sdk.ts`) is the one inside Hew, over the plugin SDK's `hew.api`, keeping under Hew's 1,000 messages a second. `Host.read` sends many reads as dry-run `hew.doc.transact`s, 100 at a time, all of one model generation; a refused read keeps its refusal in its own slot. |
| `src/model.ts` | What `hew.query.occurrences` reports, as the plugin reads it. |
| `src/cutlist/` | The counting rule (`count.ts`), glue-ups (`glue.ts`), material types (`materials.ts`), Markdown (`format.ts`) and CSV (`csv.ts`) output. Cutting plans: stock (`stock.ts`), standard sheet sizes (`presets.ts`), nesting with PackingSolver (`nesting.ts`), drawings (`svg.ts`) and the printable page (`html.ts`). |
| `src/solver.ts`, `solver/` | PackingSolver as a single-threaded WebAssembly module: the CMake project that builds it, and the manifest of the released build. |
| `src/cli.ts` | The `tinycutlist` command: a file or the open document, out as Markdown, CSV, JSON or a page with the cutting plans. |
| `src/ui/`, `src/serve.ts` | The window (prototype): parts list, stock, cutting plans and exports, in plain DOM (`app.ts`, `index.html`). It talks only through a `Bridge` (`protocol.ts`): in Hew the plugin's background answers it (`bridge-hew.ts`, `src/plugin/main.ts`), in a browser `tinycutlist serve` does over HTTP (`bridge-http.ts`, `serve.ts`). Both use the same handlers, `src/window-commands.ts`. |
| `src/print/` | The pages in Hew's Print dialog: the items and Hew's limits (`items.ts`), the cutting diagrams, the cut list and the labels (`pages.ts`), the document's name and the parts' drawings read from Hew (`data.ts`), and the words printed on them in English and Italian (`strings.ts`). |
| `locales/` | The manifest's texts in English and Italian, as Hew's language catalogs. |
| `src/support.ts` | The Ko-fi link, for every surface that shows it: the printable page now, the plugin window from M3. Drawn as a plain link, without Ko-fi's script, so the page stays self-contained. |
| `src/background.ts` | The plugin's bus commands as plain handlers over a `Host`, shared by the plugin and the tests. |
| `src/plugin/` | The plugin inside Hew: `main.ts` registers the commands with the SDK; `solver.ts` runs PackingSolver in a nested Worker, handed the compiled module; `solver-worker.js` and `embind-invoker.js` go into the package's `solver/worker.js`. |
| `tools/plugin-build.ts` | Builds the package Hew installs, in `dist/plugin/`. |
| `tools/print-preview.ts` | Draws the print pages of a model as SVG in one HTML file, without Hew's Print dialog. |
| `test/scenes.ts` | Synthetic models, each with the cut list the rule must give. |
| `tests/acceptance/linked-copies/` | The acceptance test for Hew's linked copies (milestone 2), run against a real build. |
| `docs/concept-mapping.md` | The record of how OpenCutList's concepts map onto Hew's data model, as discussed up to 12 November 2026. |
| `prototype/counting/` | The first counting prototype. Superseded by `src/cutlist/`; kept for its notes on real models. |
| `test/unit/` | The rule on recorded answers (`test/fixtures/`): no Hew needed. |
| `test/hew/` | The same scenes against a real Hew build. |
| `test/solver/` | Cutting plans with the real solver, checked geometrically. |
| `tools/record-fixtures.ts` | Records the fixtures from a real build. |
| `tools/corpus.ts` | Prints the cut list of real model files (`.hew` or `.skp`), opened in a private session. |
| `tools/solver-build.sh`, `tools/solver-fetch.ts` | Build the solver from source, or download the released build and check its checksums. |

## Command line

```sh
tinycutlist model.skp                        # the parts list, as a Markdown table
tinycutlist model.hew -o list.csv            # CSV (or .md, .json), from the file's extension
tinycutlist model.hew -o list.csv --sep ";" --decimal ","   # CSV for Italian (and other comma-decimal) spreadsheets
tinycutlist --live                           # the document open in the Hew app
tinycutlist --live --document "Cabinet.hew"  # another open window
```

It only reads: a file opens in a private Hew session and is never written back, and `--live` only queries the app's document. It needs `hew-cli`, which ships inside Hew: set `HEW_CLI` to its path if it isn't on the `PATH` (on macOS, `Hew.app` in `/Applications` is found by itself). `tinycutlist --help` lists every option.

Until it's published, run it from a clone with `node src/cli.ts …` (or `npm run cutlist -- …`), or `npm link` it once to get the `tinycutlist` command.

## The window

```sh
tinycutlist serve --live                     # the document open in Hew, on http://127.0.0.1:8790
tinycutlist serve model.skp                  # a model file, opened privately
tinycutlist serve --live --port 8795 --stock project-stock.json
```

Inside Hew the window is the plugin's own: **TinyCutList** in the tool rail or in Tools ([Inside Hew](#inside-hew)). `tinycutlist serve` shows the same window in a browser, served on this computer only (127.0.0.1; requests from other sites are refused). It has four tabs:

- **Parts**: the parts list by material and thickness, with a filter, the glue-ups, look-alikes and the objects that aren't closed. With `--live`, **Show** selects the part in Hew and frames it. A part inside an unevenly scaled component Hew can't open selects that component instead.
- **Stock**: each material's sheets or bars, starting from a guess. Pick a preset or type the sizes, kerf, trim and grain, then save: it goes to the global stock file (or `--stock`'s) and the plans are redone. The blade kerf at the top can be the same for every material, with a card still free to set its own; a material in several thicknesses can have different sheets for each.
- **Cutting plans**: every sheet and bar, drawn to scale. Click one to see it large, with the parts on it.
- **Export**: CSV (also for comma-decimal spreadsheets), the printable page, Markdown and JSON. Inside Hew each one asks where to save it, in the system's own dialog. **Copy** puts the parts list on the clipboard as a table, to paste into a spreadsheet.

**Lengths** are in Hew's own units inside Hew (Settings > Units: millimetres, centimetres, metres, inches, feet and inches), and follow a change at once. A length field takes what Hew's own fields take, with or without a unit: `18`, `2.5 m`, `3/4"`, `5' 6"`. The Markdown and the printable page are saved in those units too; CSV and JSON stay in millimetres, for spreadsheets and scripts. In a browser, through `tinycutlist serve`, everything is in millimetres.

`--live` only reads the document, except that **Show** changes Hew's selection and view. The window is built from `src/ui/` when the server starts, with esbuild (a dev dependency: run `npm install` first).

## Cutting plans

```sh
npm run solver:fetch                          # once: the PackingSolver module, into solver/dist
tinycutlist model.skp -o plan.html            # parts list, glue-ups and cutting plans, ready to print
tinycutlist model.skp --plan                  # the plans as a Markdown summary (or --plan with -f json)
tinycutlist stock model.skp                   # add the model's materials to the stock file, to check
```

Parts are grouped by material and thickness (sheets) or material and section (bars), and each group is nested by [PackingSolver](https://github.com/fontanf/packingsolver) (Florian Fontan, MIT): sheets with saw cuts in three stages, bars cut to length. Parts bigger than any stock size are listed, never dropped. With several sheet sizes, each is tried and the plan with the least sheet area is kept; a last sheet that would be half empty goes on a smaller one. A plan takes about 30 seconds at most: past that PackingSolver answers with the best it has found.

**What each material is cut from** lives in a stock file, keyed by the material's name in the model (`(no material)` for parts without one):

```json
{
  "Birch plywood":    { "kind": "sheet", "preset": "plywood-birch",
                        "byThickness": { "6": { "sheets": [[1525, 1525]] } } },
  "Oak boards":       { "kind": "sheet", "sheets": [[2400, 180], [2000, 150]], "grain": true, "kerf": 3.2, "trim": 10 },
  "Pine batten 40":   { "kind": "bar", "bars": [3000], "kerf": 3, "trim": 10 },
  "Steel":            { "kind": "list" },
  "*":                { "kerf": 3.2 }
}
```

- `kind`: `sheet` (panels or boards, in mm, length first), `bar` (lengths in mm) or `list` (in the parts list, no plan).
- `kerf` is the blade width, `trim` what's cut off each edge of a sheet or each end of a bar. `grain: true` keeps each part's length along the sheet's length.
- `"*"` isn't a material: it's the saw's blade. Its `kerf` goes to every sheet or bar material that doesn't give its own (without it: 3.2 mm for sheets, 3 for bars). In the window, **Same kerf for every material** on the Stock tab sets it and clears the materials' own kerfs; **change** on a card still gives that material a kerf of its own.
- `byThickness` gives some thicknesses of a sheet material their own sizes (`sheets`, or a `preset`), by thickness in mm; the others are cut from the material's. In the window, a material in several thicknesses shows each one's sheets; tick **Same sheets for every thickness** for one set (`"sameSheets": true`).
- `preset` starts from a standard sheet good (`src/cutlist/presets.ts`): its usual full-sheet sizes and grain. Sizes set in the entry win.
- The global file is `~/.config/tinycutlist/stock.json` (or `$TINYCUTLIST_CONFIG/stock.json`); `--stock file.json` adds a project's own on top, material by material.
- A model can keep its own stock, saved in it: tick **Keep this model's stock in the model** on the Stock tab, in Hew (or with `serve --live`). The model starts from the entries its materials use, guesses left out; from then on the window's changes go into the model, each one an Undo step in Hew, and the stock goes wherever the `.hew` goes. It lies over the global stock, material by material, and the command line reads it too. Unticking the box takes it out of the model.
- A material that no file has is guessed from its name (a preset, or a sheet, bar or list by its wording) and the page says so. `tinycutlist stock` writes those guesses into the file, marked `"guessed": true`: check the sizes, then remove the mark.

Presets, with their full-sheet sizes in mm:

| Preset | Sheets | Grain |
|---|---|---|
| `plywood-poplar` | 2520 × 1870, 2500 × 1250, 2440 × 1220 | no |
| `plywood-birch` | 2500 × 1250, 1525 × 1525 | yes |
| `plywood-okoume` | 3100 × 1530, 2500 × 1220 | yes |
| `plywood-pine` | 2500 × 1250, 2440 × 1220 | no |
| `plywood-phenolic` | 2500 × 1250 | no |
| `plywood-faced` | 3050 × 1300, 2440 × 1220 | yes |
| `thin-plywood` (3–6 mm) | 2520 × 1250, 3000 × 1250 | yes |
| `mdf` | 2800 × 2070, 3660 × 2200 | no |
| `hdf` | 2800 × 2070 | no |
| `chipboard` | 2800 × 2070, 3770 × 2070 | no |
| `chipboard-melamine` | 2800 × 2070, 3050 × 2070 | no |
| `osb` | 2500 × 1250 | no |
| `blockboard` | 3120 × 1850, 3660 × 1870 | yes |
| `panel-spruce` | 2450 × 1200, 3000 × 1250 | yes |
| `panel-3-layer` | 5050 × 2050, 3000 × 1250 | yes |
| `panel-hardwood` | 3000 × 1200, 4500 × 1220 | yes |

**The solver** is PackingSolver's own JavaScript API (`wasm/` in its repository) built without threads (`solver/CMakeLists.txt`), so it runs in any Worker, without cross-origin isolation, as a Hew plugin needs. It runs one optimization at a time, in "not-anytime-sequential" mode. `npm run solver:fetch` downloads the build named in `solver/manifest.json` from this repository's releases and checks its SHA-256; `npm run solver:build` builds it from source with Emscripten (set `EMSDK`). `TINYCUTLIST_SOLVER` points at another folder.

## Inside Hew

```sh
npm run solver:fetch
npm run plugin:build        # → dist/plugin/
```

TinyCutList is on Hew's plugin list. In Hew `1.6.0-pre.5` or later, turn on Plugins in Settings ▸ Preview and restart, then install it from Library ▸ Plugins ▸ Hew plugin list. (In `1.6.0-pre.4` the list is in Settings ▸ Plugins ▸ Get plugins.)

To run your own build instead, turn on developer mode in Settings ▸ Plugins, then install the folder `dist/plugin` from Library ▸ Plugins ▸ Install… (or run `hew-cli plugin dev dist/plugin --live` and choose it in Hew). It needs Hew `1.6.0-pre.3` or later; before `1.6.0-pre.5`, Install… is in Settings ▸ Plugins too. The plugin list makes no offer for a plugin that runs from a folder: uninstall yours first to get the listed one.

The plugin asks for `model.read`, `attributes.write` (a model's own stock, saved in the model), `view` (**Show** selects and frames a part) , `files` (the exports' save dialog) and `clipboard` (**Copy** puts the parts list on the clipboard). It adds a **TinyCutList** button to the tool rail and to the Tools menu, which open its window.

**Printing.** File ▸ Print lists three sets of TinyCutList pages, each a box to tick:

- **Cutting diagrams**: every sheet and bar with its parts, as the window draws them, under the material, thickness, stock, kerf and trim.
- **Cut list**: the parts table, with the glue-ups, the parts kept to the list and the objects that aren't closed.
- **Part labels**: one label per piece (its letter, `2/4` for the second of four, name, size, material and the model's name), with a line drawing of the part on labels wide enough for one. **Label sheet** picks the stock, by columns × rows and the usual product code: A4 3 × 7 (63.5 × 38.1 mm), 3 × 8 (70 × 37), 2 × 7 (99.1 × 38.1) and 2 × 4 (99.1 × 67.7), or Letter 3 × 10 (2⅝ × 1 in). **First free label** starts on a sheet that's partly used: 5 when four are gone, counted along the rows. **Label outlines** draws each label's edge, for a test on plain paper. The set prints portrait, whatever the dialog's Orientation says, and Hew starts it with **Drawing pages** off, so the labels come out on their own, from the paper's corner. From Hew `1.6.0-pre.5` its **Cut list page** starts off too; in an earlier version, untick it if it's on. **First free label** stops at the chosen sheet's count. The paper size stays yours: a Letter sheet on A4 paper, say, uses only the label positions that fit on it.

The diagrams and the cut list fill Hew's drawing area, under the model's name, and Hew adds its title block. Lengths are in Hew's units, and the pages are in Italian when Hew (or the plugin) is. The menus, the toolbar and the export formats follow Hew's language too (`locales/`); the window itself is still in English. Hew's headless `hew.print.pdf` leaves plugin pages out.

Its commands, on Hew's bus as `io.github.tinyworkshopdesign.tinycutlist.<id>`:

| Command | What |
|---|---|
| `cut_list` | The cut list as `md` (default), `csv`, `json` or `html` (the printable page), with the cutting plans (`plan: true`, always in `html`). Answers `{format, text, summary}`. |
| `count_parts` | The parts list as data. |
| `diagrams.count`, `diagrams.page`, `cutlist.count`, `cutlist.page`, `labels.count`, `labels.page` | The print pages, for Hew's Print dialog (`contributes.printPages`): how many pages a set has, and one page as lines, rectangles, text and paths, in mm from the paper's corner. |
| `get_stock`, `set_stock` | The sheets and bars the cutting plans use, kept in the plugin's own storage: what `~/.config/tinycutlist/stock.json` is for the command line. `cut_list` puts a model's own stock over it. |

For example, from a terminal, against the document open in Hew:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"hew.meta.hello","params":{"protocol":1}}' \
  '{"jsonrpc":"2.0","id":2,"method":"hew.doc.attach","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"io.github.tinyworkshopdesign.tinycutlist.cut_list","params":{"format":"md","plan":true}}' \
  > cutlist.jsonl
hew-cli run cutlist.jsonl --live
```

**Hew's plugin list.** TinyCutList is published for Library ▸ Plugins ▸ Hew plugin list from GitHub Pages (hew3d/catalog, `PUBLISHING.md`). For each version:

1. Raise `version` in `package.json` and `hew-plugin.json`, to the same X.Y.Z. It must be higher than every version already published, and a published version never changes.
2. `npm run plugin:pack` builds the plugin and writes `dist/tinycutlist-X.Y.Z.hewplugin`.
3. Publish a GitHub release tagged `vX.Y.Z` (not a draft or a pre-release) with that file attached. `.github/workflows/publish-plugin.yml` then puts every release's package on the site, with `hew.json` for the newest. Leave the old releases in place: Hew's rollback needs their packages.
4. `hew-cli catalog check web:https://tinyworkshopdesign.github.io/tinycutlist/hew.json` (a `hew-cli` 1.6.0-pre.4 or later) prints nothing failed.

Hew's catalog builds every six hours and offers the update after that. A version that asks for more (a new permission, window, command or a command that changes the model) waits for Hew's review.

Two things the package does that the command line doesn't need. Hew's plugin Worker allows no `eval`, and embind (PackingSolver's bindings) builds its call wrappers with the Function constructor, so the build puts `src/plugin/embind-invoker.js` in place of that one function. And Hew stops a plugin that sends more than 1,000 messages a second: the reads go in batches (below), and `SdkHost` keeps to 800 a second besides.

## Running

Node ≥ 23.6 runs the TypeScript directly; `npm install` only fetches the type checker.

```sh
npm install
npm test                                   # unit tests, on the recorded answers
npm run typecheck
HEW_CLI=/path/to/hew-cli npm run test:hew  # the same scenes, live
HEW_CLI=/path/to/hew-cli npm run record    # re-record the fixtures on a new build
HEW_CLI=/path/to/hew-cli node tools/corpus.ts model.skp   # a real model's cut list
npm run test:solver                        # cutting plans with the real solver (after solver:fetch)
```

`hew-cli` ships inside Hew (`Hew.app/Contents/MacOS/hew-cli` on macOS, in the AppImage on Linux). The fixtures say which build recorded them; they were recorded on `1.5.0-pre.plugin-m2`.

## The rule

- Hew reports facts, the plugin applies the rule.
- **A part is a closed solid**: every Object Hew reports as `solid`, wherever it sits (loose, in a group, or inside a component, at any depth). Groups and components only organise; an assembly is never a part. Hidden placements are skipped.
- **One row per solid.** Hew's linked copies share their solid, so a board copied three times is one row ×4, even when a copy is renamed (the other name shows in the notes). A board that was never copied is a row ×1. Rows split on material, size and handedness.
- **Handedness comes from Hew** (`hew.query.signature`): a mirrored placement is its own row only when the solid isn't its own mirror image. A plain board mirrored is the same part; a cabinet side with a rabbet and a dado has a left and a right.
- **Material** is what the user sees: the solid's base material, else its faces' (painted faces, then the nearest painted placement). Faces painted with an `edge` or `veneer` material don't count.
- **Glue-ups.** Boards glued face to face (laminated) or edge to edge (an edge-glued panel) stay separate parts, one per board, because that's what gets cut. They are also listed as glue-ups, with the blank's size and the boards in order across it, so the grain can be matched before gluing. Two boards glue up when their lengths are parallel and about the same, they overlap almost fully, and they touch: face to face with about the same width, or edge to edge with the same thickness, in one plane (`src/cutlist/glue.ts`).
- **Look-alikes**: different solids with the same shape and material (Hew's `shape` hash) are suggested for linking, never counted together. Boards of one glue-up are never suggested.
- Objects that aren't closed solids are reported, not measured.
- No hardware or machining types: TinyCutList is for hobbyists and small workshops, and keeps to the parts list, cutting diagrams and exports.

The scenes cover each point. On the five real models in the port's tests, the glue-ups found are two shelves made of eight strips, a doubled 36 mm panel, and the two halves of each castor wheel.

## License

GPL-3.0.
