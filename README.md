# OneTree and OneReplantable: setup and use

Updated November 29, 2026. OneReplantable is the crop family stored here as **OneReplant**. This is the combined operating README for all seven current location launchers, their shared engines, settings, guides, tests and archived releases.

Current engines: **OneTree V6.16** and **OneReplant V8.3**. Launchers have versionless names and automatically select the newest matching engine in their own folder.

## 1. Which file do I run?

Bind the location launcher for the farm you are using. Its engine must be beside it.

| Farm | Run this launcher | Current required engine |
| --- | --- | --- |
| Gaia oak | [Oak-Gaia.js](OneTree/Oak-Gaia.js) | `tree-farm-v6.16.js` |
| Regalo oak | [Oak-Regalo.js](OneTree/Oak-Regalo.js) | `tree-farm-v6.16.js` |
| Zorweth oak | [Oak-Zorweth.js](OneTree/Oak-Zorweth.js) | `tree-farm-v6.16.js` |
| Potato Bay spruce | [Spruce-PotatoBay.js](OneTree/Spruce-PotatoBay.js) | `tree-farm-v6.16.js` |
| Zorweth wheat | [Wheat-Zorweth.js](OneReplant/Wheat-Zorweth.js) | `replantable-crop-v8.3.js` |
| Zorweth carrots | [Carrots-Zorweth.js](OneReplant/Carrots-Zorweth.js) | `replantable-crop-v8.3.js` |
| Potato Bay potatoes | [Potato-PotatoBay.js](OneReplant/Potato-PotatoBay.js) | `replantable-crop-v8.3.js` |

The engine does the work; the launcher supplies the farm layout, species/crop and settings. Running an engine directly fails because its launcher parameters are missing. Older numbered crop parents and A/B/C trials are historical alternatives, not current launchers.

## 2. Install once

The project's recorded environment is Minecraft Java 1.21.11 with Fabric and JsMacrosCE 2.x. Use the compatible versions for your installed Minecraft instance; see [shared environment guidance](shared-guidance.md).

1. Open the **scripts/macros folder of the Minecraft instance you actually play** through JsMacros. Editing this project does not install files into Minecraft.
2. Create `OneTree` and `OneReplant` subfolders there, or keep your existing equivalent folders.
3. Copy the desired tree launchers and [tree-farm-v6.16.js](OneTree/tree-farm-v6.16.js) into `OneTree`.
4. Copy the desired crop launchers and [replantable-crop-v8.3.js](OneReplant/replantable-crop-v8.3.js) into `OneReplant`. The [current crop ZIP](OneReplant/onereplant-v8.3.zip) includes all three parents, the engine and guides; extract it together.
5. Copy your private `local-settings.json` into the common scripts/macros folder, above both subfolders. It can instead sit beside each launcher, but one common copy is easier to maintain.
6. In JsMacros, bind the desired **launcher** to **F8**, **KEY DOWN**, **Joined off**. Enable only the intended farm's F8 binding and disable competing farm/historical bindings.
7. Keep Minecraft focused and turn **auto-jump off**. Stand at the appropriate starting point below before pressing F8.

Only the launchers, their engine and private settings are required for gameplay. Markdown guides, ZIPs and `.test.cjs` files do not need to be installed.

### Private Discord settings

Use the existing private settings file, or copy [local-settings.example.json](local-settings.example.json) to `local-settings.json` and replace the placeholders:

```json
{
  "discordUserId": "YOUR_DISCORD_USER_ID",
  "discordWebhookUrl": "YOUR_DISCORD_WEBHOOK_URL"
}
```

Both values must be nonblank strings. Keep the ID in quotes. Keep the webhook private and out of shared packages.

Each launcher checks its own directory, then parent directories, using the nearest `local-settings.json`. A malformed nearby file stops startup instead of falling back to another copy. Missing settings also stop startup. The example file is not loaded automatically. Settings reload on launch; stop the existing run before changing them. Setting `logLevel` to `OFF` does not remove the requirement for valid Discord settings. See [settings details](local-settings-guide.md).

## 3. Start, pause, resume and reset

| Action | OneTree | OneReplant crops |
| --- | --- | --- |
| Start | F8 at a valid farm entry, row end or tree spot on a configured floor | F8 at either end of a valid crop row |
| Pause | Hold F9 until the pause is acknowledged, then release | Hold F9 until the macro pauses, then release |
| Resume | F8 using the same launcher/settings; leave the paused script alive | F8 near the saved position, within three horizontal blocks |
| Reset unfinished work | Hold F7 and press F8 on the matching active/paused run; this ends and resets it. Then press F8 again from a valid start | Stop/pause the run, stand at a fresh valid row end, then hold F7 and press F8 to begin a new pass |
| Switch farm, goal or engine | Stop the existing script in JsMacros first | Stop the existing script in JsMacros first |

Do not use a second F8 press as a stop button. A duplicate launch is refused or signals the existing run. Do not run the tree and crop families together; enable one farm at a time.

**OneTree progress lives in the running engine.** Pausing preserves the current work and chest index; stopping the script or starting a fresh run clears that live state. It is not a disk checkpoint.

**OneReplant checkpoints last for the Minecraft session.** They are separated by farm, crop and engine version. Restarting Minecraft loses them. An unfinished pass normally resumes rather than detecting a new start. Changed settings may require F7+F8 at a fresh row end. After a completed pass, F8 can start another pass from a suitable row end.

Moving away while paused can trigger safety checks. Return to the recorded position before resuming. Reset only when you intend to abandon the old progress.

## 4. OneTree: supplies and starting positions

Bring a usable **axe**, a usable **hoe or shears** for leaves, supported food and the correct species of saplings. Tools with ten or fewer durability remaining are treated as unusable. Leave inventory room for harvested items; the engine rearranges tools and supplies in the hotbar.

Start a fresh pass on the **elevator-side entry/near end** so supply trips can rely on a cleared crossing. The following are world **block X/Z** locations, not exact decimal centers. Stand within that block at the listed feet height. Floors rise from the bottom by the indicated spacing.

| Launcher | Entry block X, Z | First row near-end block X, Z | Feet Y by floor |
| --- | --- | --- | --- |
| Oak-Gaia | `-7973, 843` | `-7970, 843` | 11 floors: 111 to 201, every 9 |
| Oak-Regalo | `-8934, 942` | `-8934, 942` | 10 floors: 80 to 161, every 9 |
| Oak-Zorweth | `-1228, -16295` | `-1232, -16295` | 13 floors: 94 to 202, every 9 |
| Spruce-PotatoBay | `-7795, 5847` | `-7795, 5853` | 6 floors: 123 to 173, every 10 |

For the whole farm, begin at the bottom entry. Starting on a later floor works upward from that floor. Zorweth uses the configured exact elevator point **X=-1227.649, Z=-16294.3**; its layout includes inherited architecture assumptions that still need live verification.

### Choose what to collect

Edit `primaryGoal` near the top of the chosen launcher while stopped. All four currently default to `"logs"`.

| Value | Goal and tool preference |
| --- | --- |
| `"logs"` | Prioritize log collection; leaf tools favor Fortune over Silk Touch |
| `"saplings"` | Prioritize saplings; leaf tools favor Fortune over Silk Touch |
| `"leaf_blocks"` | Prioritize leaf blocks; leaf tools favor Silk Touch |

These settings affect equipment ranking and inventory cleanup; carry tools suited to the requested output. Keep `treeType` matched to the farm (`"oak"` or `"spruce"`).

### What happens during the run

The engine harvests/replants, traverses rows and moves upward through configured floors. When full, it retraces the cleared row to its entry-side bridge, discards items according to the selected goal, and returns to unfinished work. This relies on the farm's existing collection arrangement.

Floor chests supply tools, food and saplings. Reserve targets are advisory: low reserves produce INFO messages and work can continue; actual depletion triggers a supply search. V6.16 indexes what remains in visited chests, prefers a known replacement on the current/lower floors, and explores upward when needed. It returns to the interrupted floor and row after resupply.

Normal completion logs out. If every configured floor chest is freshly checked and an essential supply is exhausted everywhere, the engine reaches the top floor, cleans up, prints the reason and attempts `/logout` once. Unconfirmed/blocked chest service keeps retrying with INFO messages, including 400-tick waits; it does not prove global exhaustion. Generic failures and manual reset do not use the supply-exhaustion logout path.

OneTree uses DEBUG for action detail, INFO for progress and recoverable retries, and one terminal ERROR/Discord mention after a failed run and attempted cleanup. Normal completion, reset and retries do not request mentions. See [V6.16 operation and recovery details](OneTree/tree-farm-v6.16-guide.md).

## 5. OneReplant: supplies and starting positions

Bring a **Fortune tool with more than ten durability remaining**, supported food and room for crop cargo. Tool selection requires Fortune; an ordinary tool is insufficient. The engine uses the first two hotbar slots for its tool and food and may rearrange inventory. The farm/server must support **held right-click harvesting/replanting** with that tool. The crop setting alone cannot establish that support.

Use a flat, accessible field and clear, level access to the depot. Start on an untouched or regrown row. Coordinates below are exact world **X, feet Y, Z** points. Every rectangular field uses its longer side as the harvest-row length.

| Launcher | Full-field first start | Opposite end of that first row | Current layout |
| --- | --- | --- | --- |
| Wheat-Zorweth | `-1215.5, 68.9375, -16287.5` | `-1394.5, 68.9375, -16287.5` | 90 east/west rows of 180 positions, advancing south |
| Carrots-Zorweth | `-1323.5, 68.9375, -16294.5` | `-1323.5, 68.9375, -16401.5` | 72 north/south rows of 108 positions, advancing west |
| Potato-PotatoBay | `-7821.5, 94.9375, 5969.5` | `-7510.5, 94.9375, 5969.5` | 98 east/west rows of 312 positions, advancing south |

Either end of another configured fresh row can start a partial-field pass. It continues through the remaining rows in the configured progression, rather than returning to earlier rows.

### Depot positions

| Crop location | Stand: X, feet Y, Z | Aim: X, Y, Z |
| --- | --- | --- |
| Zorweth wheat and carrots | `-1317.5, 68.9375, -16294.5` | `-1317.5, 68.5, -16295.5` |
| Potato Bay potatoes | `-7821.5, 94.9375, 5969.5` | `-7822.5, 97.5, 5969.5` |

Wheat returns along the eastern field edge **X=-1215.5**, north to **Z=-16294.5**, then west to its stand. That corridor and the inherited wheat feet height still need live verification. Potato Bay's current long-row route, feet height and elevated chest access also remain live checks.

### What happens during the run

The engine follows a forward-looking edge harvest with 60/40 overlap toward the previous row, or the exterior on the first row. It continues until actual cargo capacity is full, deposits the crop, and returns to the saved position/unfinished work. Partial crop stacks count as available capacity. The last partial load is deposited at completion.

- **Wheat:** all carried wheat seeds, including offhand/reserved-slot seeds, are thrown north toward earlier rows/exterior at every row end and during startup/capacity/depot cleanup. Available wheat is spread one item per empty cargo slot to discourage seed pickup. Too little wheat or newly vacant supply slots can still admit seeds. Ordinary deposits retain one wheat stack of at most 64 for rebuilding this filter; the final deposit unloads it too. Food, tools and unrelated items stay carried.
- **Carrots:** carrot cargo is deposited; wheat seed/filter/reserve behavior does not run.
- **Potatoes:** potato cargo is deposited and poisonous-potato cleanup applies; wheat handling does not run.

After successful final deposit **or terminal owned-run failure**, the current crop engine attempts `/logout` once after cleanup and diagnostics. Manual pause, internal retries and duplicate refusal do not log out.

Potato Bay previously selected V4.9. Its current launcher selects V8.3 and uses the long-row geometry above. Old short-row checkpoints are not imported. A partly harvested short-row pass cannot safely be mapped to the new route automatically; begin at a suitable untouched/regrown long-row end. Wheat/carrot users already on V8.3 keep their current session checkpoint when changing only to the versionless launcher names.

## 6. Settings you may change

Stop the active run before editing. Make changes in the location launcher and private settings file.

| Setting | Where | Use |
| --- | --- | --- |
| `primaryGoal` | Tree launcher | `logs`, `saplings` or `leaf_blocks` |
| `treeType` | Tree launcher | Species matching the physical farm |
| `cropType` | Crop launcher | Singular item name: current parents use `wheat`, `carrot`, `potato` |
| `coordinates` | Each launcher | Farm layout, floor/row geometry, depot and elevator targets |
| `logLevel` | Each launcher | `INFO` for normal progress; `DEBUG` for detail; `ERROR` for errors only; `OFF` for silence |
| Discord destinations | `local-settings.json` | Private quoted ID and webhook strings |

Tree geometry mostly uses block coordinates, with exact point exceptions such as `supplyAim`/`elevatorPoint`. Crop geometry uses exact centers/feet points. Do not copy a block Y directly into a crop feet-Y setting. Changing `cropType` or coordinates does not establish that a new farm is compatible; its interaction, route and chest still need verification.

## 7. Update an engine or use an older release

1. Stop the current macro in JsMacros.
2. Put the new versioned engine beside its matching versionless launchers. Keep the launcher filenames and bindings.
3. Keep your private settings in place. Read the release guide for changed geometry or checkpoint behavior before starting.
4. Start from the position required by that engine. Do not assume an engine update imports old progress.

Selection is numeric: `6.16` is newer than `6.9`, and `8.10` is newer than `8.9`. Only sibling files matching `tree-farm-v*.js` or `replantable-crop-v*.js` count. Guides, tests and archive subfolders are ignored. Merely copying a newer matching engine beside a launcher makes it the selected engine on the next launch.

For a deliberate rollback, use a separate folder containing the archived matching launcher/engine set and its own guide. A lower-version engine beside a higher version will not be selected. Historical launchers may use pinned engines, numbered names, embedded settings and different routes/controls; use their matching instructions. Preserve existing releases.

## 8. What are the other files for?

| File or folder | How to use it |
| --- | --- |
| Versionless location `.js` files | In-game entry points listed in section 1 |
| `tree-farm-v*.js` / `replantable-crop-v*.js` | Shared engines selected by the launchers; highest numeric sibling wins |
| `local-settings.json` | Required private runtime settings; maintain your local copy |
| `local-settings.example.json` | Shareable template; rename a copy and fill it in |
| `*-guide.md` | Release/location details, assumptions, changes and verification history |
| Family `README.md` files | Current file indexes and links to historical material |
| `*.test.cjs` | Offline developer checks run with Node.js outside Minecraft; never bind them in JsMacros |
| `*.zip` | Install snapshots; current common crop package is `onereplant-v8.3.zip`. Older ZIPs retain their historical contents |
| `archive/` | Preserved matching releases, old parents and trials; use only for an intentional historical setup |

## 9. Troubleshooting

| Symptom | What to check |
| --- | --- |
| F8 does nothing or launches the wrong farm | Launcher binding, KEY DOWN, Joined off, competing bindings and the actual Minecraft instance's installed files |
| Missing engine error | Engine and launcher must be in the same folder; preserve the exact engine filename |
| Error asks for old numbered crop launchers | V8.3 retains historical names in its direct-run error text. Run the current versionless crop launcher from section 1 |
| Settings error before movement | Exact `local-settings.json` filename, valid JSON, both quoted nonblank strings, and nearer overriding copies |
| Another farm/configuration is active | Stop the previous script in JsMacros before switching |
| Invalid start position or height | Correct farm, configured floor/row end, block versus exact-center convention, and feet Y |
| Resume says return within three blocks | Return to the saved crop position, or intentionally reset at a fresh valid row end |
| Settings changed/checkpoint rejected | Use matching settings, or intentionally reset the crop pass at a valid row end |
| No usable crop tool | Carry a Fortune tool above ten remaining durability |
| Tree supply retries | Read INFO messages and check reachable chest access, replacements and inventory space; low reserve goals alone are advisory |
| Depot retry or travel failure | Check the configured stand/aim, clear level route, capacity and access; inspect DEBUG detail if needed |
| Unexpected logout | Check the terminal report: crop success/failure, tree completion or confirmed all-floor tree supply exhaustion |

## 10. Detailed references and verification

- [OneTree current index](OneTree/README.md) and [V6.16 guide](OneTree/tree-farm-v6.16-guide.md).
- [OneReplant current index](OneReplant/README.md) and [V8.3 guide](OneReplant/replantable-crop-v8.3-guide.md).
- Location details: [wheat](OneReplant/wheat-zorweth-guide.md), [carrots](OneReplant/carrots-zorweth-guide.md), [potatoes](OneReplant/potato-potatobay-guide.md).
- [Private settings](local-settings-guide.md), [shared scripting guidance](shared-guidance.md), [OneTree archive](OneTree/archive/README.md), [archived numbered crop parents](OneReplant/archive/2026-11-29-versioned-launchers/README.md).

The existing release records report 283 OneTree offline checks, 41 crop engine checks, four crop launcher groups and syntax checks passing. Those are offline results, not proof of live farm performance. This README was checked against the current local launchers, engines and guides. Creating it did not install scripts, change bindings, run Minecraft, send Discord messages or verify real logout. Live route, crop interaction, chest, resupply and recovery checks remain open.
