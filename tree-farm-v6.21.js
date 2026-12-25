/**
 * TREE FARM V6.21 - accept pane-edge positions inside bounded farm margins.
 * Original script: arthirob V1.7 (2024-10-14), adapted for Salerno.
 *
 * Launch Spruce-PotatoBay.js, Oak-Regalo.js, Oak-Gaia.js or Oak-Zorweth.js. Six parameters:
 * coordinates, primaryGoal, treeType, logLevel, discordUserId, discordWebhookUrl.
 * F8 starts/resumes, held F9 pauses, F7+F8 resets. Bind only the desired launcher.
 *
 * Reading map:
 * 01 Launch contract        02 Geometry/settings       03 Live state
 * 04 Parameters/axes        05 Chat/Discord            06 Controls/safety/ticks
 * 07 Inventory/statistics   08 Equipment/food          09 Navigation/centering
 * 10 Tree work/recovery     11 Inventory bridge trips  12 Supply chest
 * 13 Rows/floors            14 Direct elevator         15 Startup/ownership
 *
 * Route X follows rows and route Z follows tree positions. Spruce rotates this
 * frame; physical location messages still use world coordinates. Tick waits,
 * action timing and unfinished cutting/planting state are retained on row replay.
 * Snapshots are fresh per observation; no block/entity/chat reads are added.
 */

// ============================================================================
// 01. Launch contract and diagnostic threshold
// ============================================================================

// Reject direct engine execution before player access or input ownership.
if (typeof event === "undefined" || event == null || typeof event.getString !== "function")
    throw new Error(
        "Launch Spruce-PotatoBay.js, Oak-Regalo.js, Oak-Gaia.js or Oak-Zorweth.js instead of Tree Farm directly.",
    );

// World block grid, entry/elevator, supply aim and floor settings from the launcher.
const farm = JSON.parse(String(event.getString("coordinates")));

// Harvest goal: logs, saplings or leaf_blocks.
const PRIMARY_GOAL = String(event.getString("primaryGoal"));

// Species used for planting, refill, pickup accounting and log cleanup.
const TREE_TYPE = String(event.getString("treeType"));

// Minimum diagnostic severity accepted for chat and queued Discord.
const MIN_LOG_LEVEL = parseLogLevel(event.getString("logLevel"));

// Discord destination is supplied by the launcher, never embedded in this engine.
const DISCORD_USER_ID = readDiscordParameter("discordUserId");
// Required webhook destination; never print it in diagnostics.
const DISCORD_WEBHOOK_URL = readDiscordParameter("discordWebhookUrl");

// Validate saved geometry/species/goal before constructing route/player state.
validateFarm(farm, PRIMARY_GOAL, TREE_TYPE);

// Release label printed in diagnostics.
const VERSION = "Tree Farm V6.21";

// Canonical six-setting signature; other configurations cannot resume/reset this run.
const RUN_PROFILE = JSON.stringify([
    farm,
    PRIMARY_GOAL,
    TREE_TYPE,
    MIN_LOG_LEVEL,
    DISCORD_USER_ID,
    DISCORD_WEBHOOK_URL,
]);

// DEBUG includes all levels, INFO excludes DEBUG, ERROR is errors only, OFF silences all.
const LOG_LEVELS = {
    DEBUG: MIN_LOG_LEVEL === "DEBUG",
    INFO: MIN_LOG_LEVEL === "DEBUG" || MIN_LOG_LEVEL === "INFO",
    ERROR: MIN_LOG_LEVEL !== "OFF",
};

// ============================================================================
// 02. Route geometry and fixed behavior settings
// ============================================================================

// --- Coordinate-frame conversion ---

// Spruce uses a quarter turn; westward X rows use a half turn. Legacy oak stays unchanged.
const rotated = farm.rowAxis === "z";

// Reverse both world axes for westward rows, preserving movement and aim.
const reversed = !rotated && farm.lastRow < farm.firstRow;

// Convert world blocks, including the negative-block center offset.
const toRouteBlock = (x, z) => (rotated ? [z, -x - 1] : reversed ? [-x - 1, -z - 1] : [x, z]);

// Convert an exact world X/Z point to route X/Z.
const toRoutePoint = (x, z) => (rotated ? [z, -x] : reversed ? [-x, -z] : [x, z]);

// Convert route X/Z to world X/Z for physical location messages.
const toWorldPoint = (x, z) => (rotated ? [-z, x] : reversed ? [-x, -z] : [x, z]);

// --- World layout converted into route blocks ---

// Preserve an optional exact elevator point; movement helpers add 0.5.
const [lodestoneX, lodeStoneZ] = farm.elevatorPoint
    ? toRoutePoint(farm.elevatorPoint.x, farm.elevatorPoint.z).map((v) => v - 0.5)
    : toRouteBlock(farm.elevator.x, farm.elevator.z);

// Route-block entry X; it can precede the first harvest row.
const [xWest] = toRouteBlock(farm.entry.x, farm.entry.z);

// Final mapped row, excluding any outside boundary.
const xEast = toRouteBlock(
    farm.rowAxis === "x" ? farm.lastRow : farm.nearLane,
    farm.rowAxis === "x" ? farm.nearLane : farm.lastRow,
)[0];

// Route-block near lane; Spruce maps this to its east lane.
const zNorth = rotated || reversed ? -farm.nearLane - 1 : farm.nearLane;

// Route-block far lane; Spruce maps this to its west lane.
const zSouth = rotated || reversed ? -farm.farLane - 1 : farm.farLane;

// Lowest valid feet Y.
const firstLevel = farm.bottomY;

// Number of supported harvest floors.
const farmNumberLevel = farm.floorCount;

// Spacing between rows on route X.
const rowSpace = farm.rowSpacing;

// First mapped row on route X.
const firstRowX = toRouteBlock(
    farm.rowAxis === "x" ? farm.firstRow : farm.nearLane,
    farm.rowAxis === "x" ? farm.nearLane : farm.firstRow,
)[0];

// Spacing between tree positions on route Z.
const treeSpace = farm.treeSpacing;

// Distance from either lane to the first tree.
const firstTreeDist = farm.firstTreeOffset;

// Feet-Y spacing between floors.
const levelSpace = farm.floorSpacing;

// Number of mapped rows from validated geometry.
const ROW_COUNT = Math.round((xEast - firstRowX) / rowSpace) + 1;

// Number of positions in each mapped row.
const TREES_PER_ROW = Math.round((zSouth - zNorth - 2 * firstTreeDist) / treeSpace) + 1;

// Allow player centers just past a block edge while still inside a thin pane railing.
// Horizontal only; mapped row/tree centers and all floor/elevator tolerances stay exact.
const FARM_BOUNDARY_PADDING = 0.25;

// Harvest floors plus the narrow existing entry/elevator walkway, in route coordinates.
// Every position, target and straight-leg check uses these same expanded rectangles.
const FARM_REGIONS = [
    [firstRowX, xEast + 1, zNorth, zSouth + 1],
    [Math.min(xWest, Math.floor(lodestoneX + 0.5)), firstRowX + 1,
        Math.min(zNorth, Math.floor(lodeStoneZ + 0.5)), Math.max(zNorth, Math.floor(lodeStoneZ + 0.5)) + 1],
].map(([west, east, near, far]) => [
    west - FARM_BOUNDARY_PADDING, east + FARM_BOUNDARY_PADDING,
    near - FARM_BOUNDARY_PADDING, far + FARM_BOUNDARY_PADDING,
]);

// --- Controls and retained interaction timing ---

// Hold F9 to pause at the next ordinary/elevator tick.
const PAUSE_KEY = "key.keyboard.f9";

// F7 with the launch binding requests reset of the matching active run.
const RESET_KEY = "key.keyboard.f7";

// Version- and farm-specific pause/resume/reset flags.
const CONTROL_STATE = "oneTreeV6_21." + farm.id + ".control";

// Reusable list of all inputs owned by this engine.
const CONTROLLED_KEYS = [
    "forward",
    "back",
    "left",
    "right",
    "attack",
    "use",
    "sprint",
    "sneak",
    "jump",
].map((key) => "key." + key);

// Released-input ticks before recording the pause displacement anchor.
const PAUSE_SETTLE_TICKS = 25;

// Compatibility alias for existing canopy, equipment and statistics branches.
const LEAF_GOAL = PRIMARY_GOAL;

// Inherited eight-tick interaction/connection safeguard; no timing is shortened.
const lagTick = 8;

// --- Tool, food and planting-item preferences ---

// Material order for usable axes; enchantments still determine cut duration.
const AXE_PRIORITY = ["netherite", "diamond", "iron", "copper", "stone", "golden", "wooden"];

// Leaf-tool order; goal-specific enchantment ranking takes precedence.
const LEAF_PRIORITY = [
    "stone_hoe",
    "shears",
    "netherite_hoe",
    "diamond_hoe",
    "iron_hoe",
    "copper_hoe",
    "golden_hoe",
    "wooden_hoe",
].map((name) => "minecraft:" + name);

// Exact inherited food preference, highest priority first.
const FOOD_PRIORITY = [
    "golden_carrot",
    "cooked_beef",
    "baked_potato",
    "cooked_porkchop",
    "cooked_mutton",
    "cooked_salmon",
    "cooked_chicken",
    "cooked_rabbit",
    "cooked_cod",
    "bread",
    "rabbit_stew",
    "mushroom_stew",
    "beetroot_soup",
    "pumpkin_pie",
    "apple",
    "carrot",
    "potato",
    "beetroot",
    "melon_slice",
    "sweet_berries",
    "glow_berries",
    "cookie",
    "beef",
    "porkchop",
    "mutton",
    "rabbit",
    "cod",
    "salmon",
    "tropical_fish",
    "dried_kelp",
    "golden_apple",
    "enchanted_golden_apple",
].map((name) => "minecraft:" + name);

// Base mining speeds used with Efficiency to compute timed cuts.
const axeSpeeds = { wooden: 2, stone: 4, copper: 5, iron: 6, diamond: 8, netherite: 9, golden: 12 };

// Allowed axe IDs derived once from material order.
const axeIds = AXE_PRIORITY.map((tier) => "minecraft:" + tier + "_axe");

// Only this species is planted/refilled; mangrove uses propagules.
const saplingIds = [
    "minecraft:" + (TREE_TYPE === "mangrove" ? "mangrove_propagule" : TREE_TYPE + "_sapling"),
];

// Species log and stripped-log IDs precomputed for hot-path matching.
const TREE_LOG_IDS = new Set([
    "minecraft:" + TREE_TYPE + "_log",
    "minecraft:stripped_" + TREE_TYPE + "_log",
]);

// Precomputed species leaf item ID.
const TREE_LEAF_ID = "minecraft:" + TREE_TYPE + "_leaves";

// Reusable hoe-only subset for canopy preferences.
const LEAF_HOE_IDS = LEAF_PRIORITY.filter((id) => id.endsWith("_hoe"));

// Constant-time food rank lookup for single-scan selection.
const FOOD_RANK = new Map(FOOD_PRIORITY.map((id, index) => [id, index]));

// --- Canopy and planting timing ---

// Initial straight-up leaf attack duration.
// Spruce can leave one or two upper logs; allow six axe-scaled log durations instead of four.
const UPPER_LOG_DURATIONS = TREE_TYPE === "spruce" ? 6 : 4;

// Initial straight-up canopy leaf attack duration, unchanged.
const CANOPY_OVERHEAD_TICKS = 6;

// Yaw change per canopy spin tick.
const CANOPY_SPIN_DEGREES_PER_TICK = 40;

// Full turns at each upward canopy pitch.
const CANOPY_SPIN_TURNS = 3;

// Pitch for the final canopy pass near eye level.
const CANOPY_FINAL_PITCH = -10;

// Placement attempts before the guarded empty-hand recovery.
const PLANT_ATTEMPTS = 3;

// Maximum use hold per planting attempt.
const PLANT_USE_TICKS = 10;

// Released-use ticks for delayed inventory-consumption confirmation.
const PLANT_CONFIRM_TICKS = 20;

// --- Movement, centering and tree recovery ---

// Released-movement ticks for cardinal heading settling.
const CARDINAL_SNAP_TICKS = 3;

// One-tick precision correction taps.
const TREE_STEP_TICKS = 1;

// Released-movement ticks between precision taps.
const TREE_SETTLE_TICKS = 6;

// Existing follow-through tick before braking a tree approach.
const TREE_APPROACH_FINISH_TICKS = 1;

// Permitted X/Z error from a tree block center.
const treeCenterTolerance = 0.3;

// Recenter after this many newly completed spots, including empty ones.
const RECENTER_EVERY_SPOTS = 10;

// Stricter precision required on entering a row.
const ROW_START_CENTER_TOLERANCE = 0.1; // Matches periodic precision; remains inside the 0.30 tree-action guard.

// Precision required for periodic and plant-reset centering.
const PERIODIC_CENTER_TOLERANCE = 0.1;

// Release forward before the center and let movement settle after lower cutting.
const CUT_TREE_BRAKE_MARGIN = 0.1;

// Bound on advancing into the freshly cut tree position.
const CUT_TREE_ADVANCE_MAX_TICKS = 40;

// Maximum attempts to physically return to the entry of an interrupted row.
const TREE_RETRY_LIMIT = 3;

// Retreat distance for bounded shallow obstruction clearing.
const OBSTRUCTION_RETREAT = 2;

// Shallow obstruction aim avoiding sustained mining toward the floor.
const OBSTRUCTION_LOW_PITCH = 18;

// Existing delay for inventory-trip retries.
const rowRetryTicks = 40;

// One-second released-input pause at the row entry before restarting traversal.
const ROW_RESTART_TICKS = 20;

// --- Inventory disposal and refill targets ---

// Maximum retries of an interrupted inventory-trip phase.
const INVENTORY_TRIP_RETRY_LIMIT = 3;

// Required empty main/hotbar slots after permitted bridge discards.
const FREE_SLOTS_AFTER_CLEANUP = 18;

// Horizontal aim-settle ticks before each individual drop.
const DROP_AIM_SETTLE_TICKS = 3;

// Apple reserve retained across bridge cleanup.
const APPLES_TO_KEEP = 128;

// Retire tools at or below this threshold and return them to the floor chest.
const MIN_DURABILITY = 10;

// Owner's rough workload estimate, shared by axe and leaf-tool budgets.
const ESTIMATED_LOGS_PER_TREE = 4;

// Initial walking attempt plus two retries before treating a blockage as possible regrowth.
const CLEARED_ROW_WALK_ATTEMPTS = 3;

// A second without useful movement marks a blockage on a known cleared row.
const CLEARED_ROW_STALL_TICKS = 20;
// Desired total supported-food reserve after each chest visit.
const FOOD_TO_KEEP = 64;

// Recheck uncertain/blocked chest withdrawals without declaring those chests empty.
const SUPPLY_RECHECK_TICKS = 20 * 20;

// Inherited floor sapling target, including two buffer stacks.
const saplingStack = Math.floor((ROW_COUNT * TREES_PER_ROW) / 64) + 2;

// --- Direct-elevator timing and guards ---

// Per-axis elevator center tolerance before a direct jump.
const ELEVATOR_XZ_TOLERANCE = 0.2;

// Allowed feet-Y error around source/expected target floors.
const ELEVATOR_Y_TOLERANCE = 0.3;

// Half-second released-input settle before each jump attempt.
const ELEVATOR_SETTLE_MS = 500;

// Response ticks for expected-floor confirmation after releasing Space.
const ELEVATOR_WAIT_TICKS = 60;

// Initial jump attempt plus five retries.
const ELEVATOR_MAX_ATTEMPTS = 6;

// Try the existing jump/Shift controls twice before using the owner's click fallback.
const ELEVATOR_PRIMARY_ATTEMPTS = 2;

// A click fallback is a single tick, released immediately on any height change.
const ELEVATOR_CLICK_HOLD_TICKS = 1;

// Initial Space pulse length.
const ELEVATOR_JUMP_HOLD_TICKS = 1;

// Extra hold tick per retry; release early on any Y change.
const ELEVATOR_JUMP_HOLD_INCREMENT_TICKS = 1;

// --- Discord delivery settings ---

// Carried-forward private delivery settings; movement never waits for a network request.
const DISCORD = {
    ENABLED: true,
    PING: true,
    WEBHOOK_URL: DISCORD_WEBHOOK_URL,
    USER_ID: DISCORD_USER_ID,
};

// ============================================================================
// 03. Per-instance state; only control flags and ownership are shared
// ============================================================================

// Route-frame player for ordinary movement; safety/elevator code still reads fresh players.
const p = routePlayer(Player.getPlayer());

// Working inventory handle, refreshed after waits/transfers as before.
var inv;

// Axe cut duration recalculated when the selected axe changes.
var breakTime;

// Active route-block row X.
var currentRow;

// Route-block Z measured on entering/replaying a row.
var currentZ;

// Active floor feet Y, updated only after expected-floor confirmation.
var currentY;

// Route-block tree Z currently being approached or recovered.
var nextLog;

// Row direction: 0 increases route Z; 1 decreases it.
var dir;

// Session time origin for rates and estimated completion.
let startTime;

// Enables active-floor checks in ordinary harvest ticks.
let workingRow = false;

// Attack role maintained during tool durability replacement.
let activeTool;

// Cached input ownership for ordinary key requests.
const heldKeys = new Set();

// Identity sentinel distinguishing explicit reset from ordinary failures.
const restartRun = new Error("Restart requested");

// Previous health and absorption baselines for damage diagnostics.
let previousHealth, previousAbsorption;

// Last off-floor integer Y already reported, avoiding repeated warnings.
let lastInvalidFloor;

// Expected feet Y during a bounded transition, null otherwise.
let elevatorTargetY = null;

// Readable phase included in transition/stop diagnostics.
let levelShiftStage = "idle";

// Enables approach/correction diagnostics while completing/changing floors.
let levelShiftActive = false;

// Positive observed log deltas since this run started.
let sessionLogs = 0;

// Previous log inventory baseline; undefined before initialization.
let previousLogCount;

// Positive sapling pickup deltas, excluding supply refill.
let sessionSaplings = 0;

// Previous sapling inventory baseline.
let previousSaplingCount;

// Positive leaf pickup deltas, excluding supply refill.
let sessionLeaves = 0;

// Previous leaf inventory baseline.
let previousLeafCount;

// Planned remaining work by floor for the chosen start.
const plannedLevelSpots = new Map();

// Newly completed spots used for periodic recentering and ETA.
let completedTreeSpots = 0;

// Completion keys deduplicating recovery/replay.
const completedTreeSpotKeys = new Set();

// Suppresses sapling/leaf pickup credit during supply transfers.
let refillingSaplings = false;

// Full-inventory latch retained until cleanup explicitly updates it.
let inventoryWasFull = false;

// Saved tree, bridge, phase and failures for a resumable inventory detour.
let inventoryDropTrip = null;

// Empty-hand leaf clearing is permitted only while retracing to safety/supplies.
let returningToRowEntry = false;

// Fully traversed rows provide a known route between the two end walkways.
const clearedSupplyRows = new Set();

// Budget only once per floor/startup, rather than replenishing every durability point used.
const toolBudgetFloors = new Set();

// Per-run chest snapshots keyed by floor feet Y; unknown/unconfirmed is distinct from empty.
const floorChestIndex = new Map();

// Preserve unfinished lower/upper cutting and mandatory planting during return recovery.
const regrownTreeWork = new Map();

// Confirmed placement count.
var plantedSapling = 0;

// Confirmed planting keys; cutting a new trunk clears its marker.
const plantedTreeSpots = new Set();

// Pending diagnostic lines and mention intent.
const discordQueue = [];

// HTTP client, pending future, current batch and next permitted send time.
let discordClient = null,
    discordFuture = null,
    discordBatch = null,
    sendAfter = 0;

// Terminal delivery-failure flag; local reporting still follows severity.
let discordFailed = false;

// True after the owned run ends gameplay and attempts every cleanup step.
let runStopped = false;

// Prevent duplicate terminal reports from nested failure/cleanup paths.
let stopReported = false;

/** Fatal failures bypass recovery; the outer run releases inputs and ownership. */
class FatalRunError extends Error {}

/** Confirmed all-floor exhaustion requests logout only after the outer run attempts cleanup. */
class SupplyExhaustedError extends FatalRunError {}

/** Repeated blocked approaches allow bounded obstruction clearing after row replay. */
class ApproachBlockedError extends Error {}

/** A known cleared-row walk stalled; only mapped tree spots may trigger mining recovery. */
class ClearedRowBlockedError extends Error {}

/** Missing carried supplies unwind to row recovery instead of ending the run. */
class SupplyNeededError extends Error {
    constructor(kind, message) {
        super(message);
        this.kind = kind;
    }
}

// ============================================================================
// 04. Parameter validation and axis adaptation
// ============================================================================

/**
 * Validate and normalize the fourth launcher parameter before player access. Missing/unknown
 * values fail; case and surrounding whitespace are accepted.
 */
/** Read a required private destination string without including its value in errors/logs. */
function readDiscordParameter(name) {
    const value = event.getString(name);
    if (value == null || String(value).trim() === "") throw new Error(name + " is required.");
    return String(value).trim();
}

/** Normalize and validate the minimum diagnostic severity before player access. */
function parseLogLevel(value) {
    const level = String(value).trim().toUpperCase();
    if (!["DEBUG", "INFO", "ERROR", "OFF"].includes(level))
        throw new Error("logLevel must be DEBUG, INFO, ERROR, or OFF.");
    return level;
}

/**
 * Validate saved farm geometry, species and goal before input control. This verifies the
 * coordinate contract, not current terrain or access.
 */
function validateFarm(c, goal, species) {
    if (!c || !/^[a-z][a-z0-9-]*$/.test(c.id) || !["x", "z"].includes(c.rowAxis))
        throw new Error("Farm requires an id and rowAxis x or z.");
    if (!["logs", "saplings", "leaf_blocks"].includes(goal))
        throw new Error("primaryGoal must be logs, saplings, or leaf_blocks.");
    if (
        ![
            "oak",
            "spruce",
            "birch",
            "jungle",
            "acacia",
            "dark_oak",
            "cherry",
            "pale_oak",
            "mangrove",
        ].includes(species)
    )
        throw new Error("Unsupported treeType: " + species);
    for (const key of [
        "firstRow",
        "lastRow",
        "rowSpacing",
        "nearLane",
        "farLane",
        "firstTreeOffset",
        "treeSpacing",
        "bottomY",
        "floorCount",
        "floorSpacing",
    ])
        if (!Number.isInteger(c[key]))
            throw new Error("Farm " + key + " must be an integer block/grid value.");
    for (const key of [
        "rowSpacing",
        "firstTreeOffset",
        "treeSpacing",
        "floorCount",
        "floorSpacing",
    ])
        if (c[key] <= 0) throw new Error("Farm " + key + " must be positive.");
    const westward = c.rowAxis === "x" && c.lastRow < c.firstRow;
    const length = c.rowAxis === "z" || westward ? c.nearLane - c.farLane : c.farLane - c.nearLane;
    if (
        (c.rowAxis === "z" && c.lastRow < c.firstRow) ||
        (c.lastRow - c.firstRow) % c.rowSpacing !== 0 ||
        length < 2 * c.firstTreeOffset ||
        (length - 2 * c.firstTreeOffset) % c.treeSpacing !== 0
    )
        throw new Error("Farm bounds must describe complete rows and evenly spaced tree spots.");
    for (const key of ["entry", "elevator"])
        if (!c[key] || !Number.isInteger(c[key].x) || !Number.isInteger(c[key].z))
            throw new Error("Farm " + key + " requires integer world block x/z.");
    if ((c.rowAxis === "x" ? c.entry.z : c.entry.x) !== c.nearLane)
        throw new Error("Farm entry must be on its near lane.");
    const entryRow = c.rowAxis === "x" ? c.entry.x : c.entry.z;
    if (westward ? entryRow < c.firstRow : entryRow > c.firstRow)
        throw new Error("Farm entry must be at or before its first row in traversal order.");
    if (c.elevatorPoint && (
        ![c.elevatorPoint.x, c.elevatorPoint.z].every(Number.isFinite) ||
        Math.floor(c.elevatorPoint.x) !== c.elevator.x ||
        Math.floor(c.elevatorPoint.z) !== c.elevator.z
    )) throw new Error("Farm elevatorPoint must be finite and inside its elevator block.");
    if (!c.supplyAim || ![c.supplyAim.x, c.supplyAim.z, c.supplyAim.yOffset].every(Number.isFinite))
        throw new Error("Farm supplyAim requires finite world x/z and yOffset.");
}

/**
 * Adapt positions and both aim overloads into the shared route frame. Fresh safety/elevator
 * players use the same rotation as movement.
 */
function routePlayer(player) {
    if (player == null || (!rotated && !reversed)) return player;
    return {
        getX: () => rotated ? player.getZ() : -player.getX(),
        getZ: () => rotated ? -player.getX() : -player.getZ(),
        getY: () => player.getY(),
        getYaw: () => ((player.getYaw() - (rotated ? 90 : 180) + 540) % 360) - 180,
        getPitch: () => player.getPitch(),
        getHealth: () => player.getHealth(),
        getAbsorptionHealth: () =>
            typeof player.getAbsorptionHealth === "function" ? player.getAbsorptionHealth() : 0,
        getFoodLevel: () => player.getFoodLevel(),
        lookAt: (x, y, z) => z === undefined
            ? player.lookAt(x + (rotated ? 90 : 180), y)
            : rotated ? player.lookAt(-z, y, x) : player.lookAt(-x, y, -z),
        interact: () => player.interact(),
    };
}

// ============================================================================
// 05. Filtered chat and queued Discord delivery
// ============================================================================

/**
 * Apply severity before rendering, writing chat and queuing Discord. An ERROR or mention
 * requires a stopped owned run; accidental live-run ERROR requests become unpinged INFO.
 * Filtering changes diagnostics only, never a safety/action decision.
 */
function log(level, message, ping = false) {
    // ERROR requires a fully stopped run; live-run issues remain informational.
    if (level === "ERROR" && !runStopped) level = "INFO";
    if (!LOG_LEVELS[level]) return;
    const text = typeof message === "function" ? message() : message;
    const line =
        "[" +
        new Date().toISOString() +
        "][" +
        VERSION +
        " / " +
        farm.id +
        " / " +
        TREE_TYPE +
        "][" +
        level +
        "] " +
        text;
    Chat.log(line);
    if (DISCORD.ENABLED && !discordFailed)
        discordQueue.push({
            line: line.slice(0, 1800),
            ping: DISCORD.PING && ping && runStopped && level === "ERROR",
        });
}

/**
 * Disable a failed diagnostic transport without stopping gameplay. Report its loss as INFO
 * without a mention; delivery failure alone is not a terminal farming error.
 */
function discordFailure(message) {
    discordFailed = true;
    discordQueue.length = 0;
    log("INFO", "Discord delivery: " + message);
}

/**
 * Advance asynchronous Discord responses/requests without waiting for the network. Preserve
 * batching, mentions, rate-limit requeue and failure handling.
 */
function pumpDiscord() {
    if (discordFailed || (!discordFuture && !discordQueue.length)) return;
    try {
        const now = Date.now();
        // Finish one pending request before considering another batch.
        if (discordFuture) {
            if (!discordFuture.isDone()) return;
            const response = discordFuture.join();
            discordFuture = null;
            const status = response.statusCode();
            if (status === 429) {
                // Put the entire unsent batch back in order and honor the server delay.
                const seconds = Number(response.headers().firstValue("Retry-After").orElse("1"));
                sendAfter =
                    now +
                    Math.max(1000, Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : 1000);
                discordQueue.unshift(...discordBatch);
            } else if (status < 200 || status >= 300) {
                discordFailure("HTTP " + status + ". Check the webhook configuration.");
            }
            discordBatch = null;
            return;
        }
        if (now < sendAfter) return;
        // Build the next bounded message without waiting for its network response.
        discordBatch = [];
        let content = "",
            ping = false;
        while (discordQueue.length && content.length + discordQueue[0].line.length < 1900) {
            const entry = discordQueue.shift();
            content += (content ? "\n" : "") + entry.line;
            ping = ping || entry.ping;
            discordBatch.push(entry);
        }
        if (ping) content = "<@" + DISCORD.USER_ID + "> " + content;
        const HttpRequest = Java.type("java.net.http.HttpRequest");
        const Duration = Java.type("java.time.Duration");
        if (!discordClient)
            discordClient = Java.type("java.net.http.HttpClient")
                .newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build();
        const url =
            DISCORD.WEBHOOK_URL + (DISCORD.WEBHOOK_URL.includes("?") ? "&" : "?") + "wait=true";
        const request = HttpRequest.newBuilder(Java.type("java.net.URI").create(url))
            .timeout(Duration.ofSeconds(8))
            .header("Content-Type", "application/json")
            .POST(
                Java.type("java.net.http.HttpRequest$BodyPublishers").ofString(
                    JSON.stringify({
                        content,
                        allowed_mentions: { parse: [], users: ping ? [DISCORD.USER_ID] : [] },
                    }),
                ),
            )
            .build();
        discordFuture = discordClient.sendAsync(
            request,
            Java.type("java.net.http.HttpResponse$BodyHandlers").discarding(),
        );
        sendAfter = now + 500;
    } catch (_) {
        discordFuture = null;
        discordFailure("Request failed. Check the webhook URL and connection.");
    }
}

/**
 * Drain queued diagnostics for a bounded time after input ownership has been released.
 */
function flushDiscord() {
    // The run calls this only after releasing its controlled inputs.
    for (let n = 0; n < 220 && !discordFailed && (discordFuture || discordQueue.length); n++) {
        pumpDiscord();
        if (discordFuture || discordQueue.length) Client.waitTick(1);
    }
    if (!discordFailed && (discordFuture || discordQueue.length))
        discordFailure("Timed out with diagnostics still queued.");
}

// ============================================================================
// 06. Controls, fresh safety observations and tick pipelines
// ============================================================================

/**
 * Maintain ordinary held-key ownership and avoid duplicate key requests.
 */
function setKey(key, down) {
    if (down && ["key.forward", "key.back", "key.left", "key.right", "key.sprint", "key.jump", "key.sneak"].includes(key)) {
        checkFarmPosition();
        // Shift used for a meal/precision correction must never activate an elevator.
        if (key === "key.sneak" && elevatorTargetY === null && onElevatorFootprint()) {
            if (heldKeys.has(key)) { heldKeys.delete(key); KeyBind.keyBind(key, false); }
            return;
        }
    }
    if (down === heldKeys.has(key)) return;
    if (down) heldKeys.add(key);
    else heldKeys.delete(key);
    KeyBind.keyBind(key, down);
}

/**
 * Release every key the engine may control, including attack, use and Space.
 */
function releaseInputs() {
    for (const key of CONTROLLED_KEYS) {
        setKey(key, false);
    }
}

/**
 * Close the current screen if present; callers preserve their existing try/finally and error
 * boundaries.
 */
function closeOpenScreen() {
    const screen = Hud.getOpenScreen();
    if (screen != null) screen.close();
}

/**
 * Clear the matching version/farm pause, resume and reset flags in their original order.
 */
function clearControlFlags() {
    GlobalVars.putBoolean(CONTROL_STATE + ".paused", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".reset", false);
}

/**
 * Identify reset sentinels and fatal failures that must bypass ordinary retries.
 */
function isRunInterruption(error) {
    return error === restartRun || error instanceof FatalRunError;
}

/**
 * Throw the reset sentinel when the matching launcher requests a reset.
 */
function checkReset() {
    if (GlobalVars.getBoolean(CONTROL_STATE + ".reset")) {
        throw restartRun;
    }
}

/**
 * Read a fresh player, report health/absorption loss and reject death/disconnect. Release
 * off-floor inputs except during bounded, centered elevator transit.
 */
function observeDamage() {
    const player = routePlayer(Player.getPlayer());
    if (player == null) throw new FatalRunError("Player is unavailable");
    const health = player.getHealth();
    const absorption =
        typeof player.getAbsorptionHealth === "function" ? player.getAbsorptionHealth() : 0;
    if (
        previousHealth !== undefined &&
        (health < previousHealth || absorption < previousAbsorption)
    ) {
        const event = health < previousHealth ? "Damage taken" : "Absorption decreased";
        log(
            "INFO",
            `${event} at ${location()}. Health ${previousHealth} â†’ ${health}, absorption ${previousAbsorption} â†’ ${absorption}.`,
        );
    }
    previousHealth = health;
    previousAbsorption = absorption;
    if (health <= 0) throw new FatalRunError("Player died");
    checkFarmPosition(player);
    const feetY = Math.floor(player.getY());
    if (!isFarmFloor(feetY)) {
        // A normal jump reaches non-floor heights. Keep the requested jump held only
        // during a bounded, centered transition between this source and target floor.
        const inElevatorTransit =
            elevatorTargetY !== null &&
            !workingRow &&
            player.getY() >= Math.min(currentY, elevatorTargetY) - ELEVATOR_Y_TOLERANCE &&
            player.getY() <= Math.max(currentY, elevatorTargetY) + ELEVATOR_Y_TOLERANCE &&
            atBlockCenter(lodestoneX, lodeStoneZ, ELEVATOR_XZ_TOLERANCE);
        if (inElevatorTransit) {
            if (lastInvalidFloor !== feetY) {
                log(
                    "DEBUG",
                    () =>
                        `Elevator transit height Y=${player.getY().toFixed(3)} between source Y=${currentY} and target Y=${elevatorTargetY}; retaining requested inputs (jump=${heldKeys.has("key.jump")}).`,
                );
            }
            lastInvalidFloor = feetY;
            return;
        }
        releaseInputs();
        if (lastInvalidFloor !== feetY) {
            log(
                "INFO",
                `Player is off the valid tree floors at Y=${player.getY()}. Valid feet Y values run from ${firstLevel} to ${firstLevel + (farmNumberLevel - 1) * levelSpace} every ${levelSpace} blocks.`,
            );
        }
        lastInvalidFloor = feetY;
    } else {
        lastInvalidFloor = undefined;
    }
}

/**
 * Observe safety and inventory without advancing time. Ordinary waits call this before/after
 * each tick; direct elevator ticks remain separate.
 */
function observeRunState() {
    observeDamage();
    observeInventory();
}

/**
 * Suspend the live call stack, release inputs and close menus before recording a settled
 * anchor. Validate resume displacement and restore slot/aim/menu/keys; never replay an elevator
 * pulse.
 */
function pauseRun() {
    const savedKeys = Array.from(heldKeys);
    const savedSlot = Player.openInventory().getSelectedHotbarSlotIndex();
    const yaw = p.getYaw(),
        pitch = p.getPitch();
    const type = String(Player.openInventory().getType());
    const reopenChest = type === "3 Row Chest" || type === "6 Row Chest";
    releaseInputs();
    closeOpenScreen();
    GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".paused", true);
    for (let tick = 0; tick < PAUSE_SETTLE_TICKS; tick++) pausedTick();
    const [x, y, z] = [p.getX(), p.getY(), p.getZ()];
    log("INFO", `Paused at ${location()}. Release F9 and press F8 to resume here; F7+F8 resets.`);
    while (true) {
        pausedTick();
        if (
            !GlobalVars.getBoolean(CONTROL_STATE + ".resume") ||
            KeyBind.getPressedKeys().contains(PAUSE_KEY)
        )
            continue;
        const validHeight =
            Math.abs(p.getY() - y) <= 0.3 ||
            (elevatorTargetY !== null && Math.abs(p.getY() - elevatorTargetY) <= 0.3);
        if (Math.hypot(p.getX() - x, p.getZ() - z) > 0.3 || !validHeight) {
            GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
            log(
                "INFO",
                `Return to the paused position X=${x}, Y=${y}, Z=${z}, then press F8 again.`,
            );
            continue;
        }
        break;
    }
    releaseInputs();
    inv = Player.openInventory();
    inv.setSelectedHotbarSlotIndex(savedSlot);
    p.lookAt(yaw, pitch);
    if (reopenChest) {
        setKey("key.use", true);
        try {
            pausedTick();
        } finally {
            setKey("key.use", false);
        }
        let opened = false;
        for (let tick = 0; tick < 40; tick++) {
            inv = Player.openInventory();
            const currentType = String(inv.getType());
            if (currentType === "3 Row Chest" || currentType === "6 Row Chest") {
                opened = true;
                break;
            }
            pausedTick();
        }
        if (!opened) throw new Error("Could not reopen the supply chest after resuming.");
    }
    for (const key of savedKeys) {
        if (elevatorTargetY !== null && ["key.jump", "key.sneak", "key.use", "key.attack"].includes(key)) continue;
        setKey(key, true);
    }
    GlobalVars.putBoolean(CONTROL_STATE + ".paused", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
    log("INFO", `Resuming in place at ${location()}. Hold F9 to pause.`);
}

/**
 * Check reset, observe safety/products, pump delivery and then wait one tick while paused.
 */
function pausedTick() {
    checkReset();
    observeRunState();
    pumpDiscord();
    Client.waitTick();
}

/**
 * Preserve the ordinary pre/post-tick safety, inventory, pause and tool-maintenance pipeline.
 * Do not substitute this for direct elevator ticks.
 */
function waitTicks(count = 1) {
    for (let i = 0; i < count; i++) {
        checkReset();
        if (KeyBind.getPressedKeys().contains(PAUSE_KEY)) pauseRun();
        observeRunState();
        if (workingRow) checkFarmFloor();
        if (heldKeys.has("key.attack") && activeTool) maintainAttackTool();
        pumpDiscord();
        Client.waitTick();
        observeRunState();
        if (workingRow) checkFarmFloor();
    }
}

// ============================================================================
// 07. Inventory snapshots, collection accounting and completion estimates
// ============================================================================

/**
 * Convert the Java stack item ID into a JavaScript string for stable comparisons.
 */
function itemId(stack) {
    return String(stack.getItemID());
}

/**
 * Read carried indices; product counts include offhand, free-space checks exclude it.
 */
function carriedSlots(inventory, includeOffhand = true) {
    return Array.from(
        inventory.getSlots(
            ...(includeOffhand ? ["main", "hotbar", "offhand"] : ["main", "hotbar"]),
        ),
    );
}

/**
 * Match only the configured species log and stripped-log items.
 */
function isLog(id) {
    return TREE_LOG_IDS.has(id);
}

/**
 * Sum stacks matching a predicate, consolidating the individual count helpers.
 */
function countCarriedItems(inventory, matches) {
    return carriedSlots(inventory).reduce((total, slot) => {
        const stack = inventory.getSlot(slot);
        return total + (matches(itemId(stack)) ? stack.getCount() : 0);
    }, 0);
}

/**
 * Return selected-species logs, including offhand stock.
 */
function countCarriedLogs(inventory) {
    return countCarriedItems(inventory, isLog);
}

/**
 * Return the selected planting item count, including offhand stock.
 */
function countCarriedSaplings(inventory) {
    return countCarriedItems(inventory, (id) => saplingIds.includes(id));
}

/**
 * Return selected-species leaves, including offhand stock.
 */
function countCarriedLeaves(inventory) {
    return countCarriedItems(inventory, (id) => id === TREE_LEAF_ID);
}

/**
 * Read each carried stack once for product totals and empty cargo slots. The snapshot lasts for
 * this observation only, never across ticks, swaps or drops.
 */
function readInventorySnapshot(inventory) {
    const cargoSlots = new Set(carriedSlots(inventory, false));
    const totals = { logs: 0, saplings: 0, leaves: 0, freeSlots: 0 };
    // Count offhand products; only main/hotbar slots contribute to free space.
    for (const slot of carriedSlots(inventory)) {
        const stack = inventory.getSlot(slot);
        const id = itemId(stack);
        const count = stack.getCount();
        if (isLog(id)) totals.logs += count;
        if (saplingIds.includes(id)) totals.saplings += count;
        if (id === TREE_LEAF_ID) totals.leaves += count;
        if (cargoSlots.has(slot) && count === 0) totals.freeSlots++;
    }
    return totals; // Fresh per observation, never cached across a tick, swap or drop.
}

/**
 * Update pickup deltas/baselines from one fresh snapshot. Preserve positive-only credit, refill
 * exclusions and the sticky full-inventory latch.
 */
function observeInventory() {
    if (previousLogCount === undefined) return;
    const totals = readInventorySnapshot(Player.openInventory());
    sessionLogs += Math.max(0, totals.logs - previousLogCount);
    previousLogCount = totals.logs;
    // Supply withdrawals replenish stock and must not count as sapling/leaf pickups.
    if (previousSaplingCount !== undefined && !refillingSaplings) {
        sessionSaplings += Math.max(0, totals.saplings - previousSaplingCount);
    }
    previousSaplingCount = totals.saplings;
    if (previousLeafCount !== undefined && !refillingSaplings) {
        sessionLeaves += Math.max(0, totals.leaves - previousLeafCount);
    }
    previousLeafCount = totals.leaves;
    // Preserve the full-inventory latch until cleanup explicitly updates it.
    if (totals.freeSlots === 0) inventoryWasFull = true;
}

/**
 * Count empty main/hotbar slots with the original cleanup threshold semantics.
 */
function freeInventorySlots(inventory) {
    return carriedSlots(inventory, false).filter((slot) => inventory.getSlot(slot).getCount() === 0)
        .length;
}

/**
 * Refresh inventory observations and format the selected goal totals and per-minute rates.
 */
function sessionCollectionSummary() {
    observeInventory();
    const minutes = Math.max((Date.now() - startTime) / 60000, 1 / 60000);
    const logs = `logs/min=${(sessionLogs / minutes).toFixed(1)}, total logs collected=${sessionLogs}`;
    if (LEAF_GOAL === "logs") return logs;
    const leaves = LEAF_GOAL === "leaf_blocks";
    const name = leaves ? "leaves" : "saplings",
        count = leaves ? sessionLeaves : sessionSaplings;
    return `${logs}, ${name}/min=${(count / minutes).toFixed(1)}, total ${name} collected=${count}`;
}

/**
 * Report exit totals and elapsed time; use cached totals when inventory access fails.
 */
function finalRunSummary(reason) {
    // A disconnected player or broken inventory API must not suppress cached totals.
    let cached = false;
    try {
        observeInventory();
    } catch (_) {
        cached = true;
    }
    const elapsed = Number.isFinite(startTime) ? Math.max(0, Date.now() - startTime) : 0;
    const minutes = Math.max(elapsed / 60000, 1 / 60000);
    log(
        "INFO",
        `Final run summary (${reason}): total logs=${sessionLogs}, total saplings=${sessionSaplings}, logs/min=${(sessionLogs / minutes).toFixed(1)}, saplings/min=${(sessionSaplings / minutes).toFixed(1)}, total time elapsed=${formatRemainingTime(elapsed)} (${Math.floor(elapsed / 1000)}s)${cached ? "; last recorded totals (inventory unavailable)" : ""}.`,
    );
}

/**
 * Plan work from a full/partial starting row through all later floors using fixed grid counts.
 */
function initializeCompletionPlan(z) {
    plannedLevelSpots.clear();
    const treesPerRow = TREES_PER_ROW;
    const rowsPerFloor = ROW_COUNT;
    const row = Math.floor(p.getX()) === xWest ? firstRowX : Math.floor(p.getX());
    const firstRowRemaining =
        z === zNorth || z === zSouth
            ? treesPerRow
            : Math.round(
                  (dir === 0 ? zSouth - firstTreeDist - z : z - zNorth - firstTreeDist) / treeSpace,
              ) + 1;
    plannedLevelSpots.set(
        currentY,
        Math.round((xEast - row) / rowSpace) * treesPerRow + firstRowRemaining,
    );
    for (
        let y = currentY + levelSpace;
        y <= firstLevel + (farmNumberLevel - 1) * levelSpace;
        y += levelSpace
    ) {
        plannedLevelSpots.set(y, rowsPerFloor * treesPerRow);
    }
}

/**
 * Format hours/minutes/seconds, or estimating until a usable rate exists.
 */
function formatRemainingTime(ms) {
    if (!Number.isFinite(ms)) return "estimating";
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m ${seconds % 60}s`;
}

/**
 * Combine pickup rates with level/farm ETA, deduplicating completed positions.
 */
function rowStatisticsSummary() {
    const completedOnFloor = Array.from(completedTreeSpotKeys).filter(
        (key) => Number(key.split(",")[1]) === currentY,
    ).length;
    const levelRemaining = Math.max(0, (plannedLevelSpots.get(currentY) || 0) - completedOnFloor);
    const totalRemaining = Math.max(
        0,
        Array.from(plannedLevelSpots.values()).reduce((a, b) => a + b, 0) - completedTreeSpots,
    );
    const msPerSpot =
        completedTreeSpots > 0 ? Math.max(0, Date.now() - startTime) / completedTreeSpots : NaN;
    const eta = (remaining) =>
        formatRemainingTime(
            remaining === 0 && plannedLevelSpots.size
                ? 0
                : plannedLevelSpots.size
                  ? remaining * msPerSpot
                  : NaN,
        );
    return `${sessionCollectionSummary()}, estimated time remaining this level=${eta(levelRemaining)}, estimated time remaining entire farm=${eta(totalRemaining)}`;
}

// ============================================================================
// 08. Equipment selection and food consumption
// ============================================================================

/**
 * Stop inputs, close any menus and wait for the player slot map before meal decisions/swaps.
 * A container wrapper kept across a close can still expose that container's slot numbers.
 */
function prepareMealInventory() {
    releaseInputs();
    for (let tick = 0; tick < 20; tick++) {
        closeOpenScreen();
        waitTicks();
        inv = Player.openInventory();
        if (Hud.getOpenScreen() == null && Array.from(inv.getSlots("hotbar"))[2] === 38)
            return;
    }
    throw new Error("Could not close the menu for eating. No food use was sent.");
}

/**
 * Choose the same highest-priority carried food in one slot scan. Strict rank improvement
 * preserves first-slot ties and hotbar slot 3 placement.
 */
function equipFood() {
    inv = Player.openInventory();
    const slots = Array.from(inv.getSlots("hotbar", "main", "offhand"));
    let bestSlot;
    let bestRank = Infinity;
    // Strict improvement preserves first-slot ties in the original slot order.
    for (const slot of slots) {
        const stack = inv.getSlot(slot);
        const rank = FOOD_RANK.get(itemId(stack));
        if (rank === undefined || rank >= bestRank || stack.getCount() <= 0) continue;
        bestSlot = slot;
        bestRank = rank;
        if (rank === 0) break; // Nothing can outrank the first preferred food.
    }
    if (bestSlot === undefined) throw new SupplyNeededError("food", "Out of supported food");
    if (bestSlot !== 38) {
        inv.swapHotbar(bestSlot, 2);
        log("DEBUG", "Selected food " + FOOD_PRIORITY[bestRank] + ".");
    }
    return FOOD_PRIORITY[bestRank];
}

/**
 * Close menus before checking hunger, confirm selected hotbar food and crouch while using it
 * so a chest under the unchanged crosshair does not reopen. Refresh inventory every tick.
 */
function eat() {
    try {
        prepareMealInventory();
        if (p.getFoodLevel() < 16 && onElevatorFootprint()) {
            log("INFO", "Deferring eating until the farm row: no Shift or food use on the elevator.");
            return;
        }
        for (let servings = 0; p.getFoodLevel() < 16; servings++) {
            if (servings >= 16) throw new Error("Food failed to restore hunger");
            const food = equipFood();
            inv.setSelectedHotbarSlotIndex(2);
            let ready = false;
            for (let tick = 0; tick < 10; tick++) {
                waitTicks();
                inv = Player.openInventory();
                if (Hud.getOpenScreen() != null || Array.from(inv.getSlots("hotbar"))[2] !== 38) {
                    prepareMealInventory();
                    inv.setSelectedHotbarSlotIndex(2);
                    continue;
                }
                if (inv.getSelectedHotbarSlotIndex() === 2 &&
                    itemId(inv.getSlot(38)) === food && inv.getSlot(38).getCount() > 0) {
                    ready = true;
                    break;
                }
                inv.setSelectedHotbarSlotIndex(2);
            }
            if (!ready) throw new Error("Food did not reach selected hotbar slot 3. No food use was sent.");
            const before = inv.getSlot(38).getCount();
            log("DEBUG", () => `Eating ${food}, hunger ${p.getFoodLevel()}.`);
            // Let crouch reach the client/server before the first right-click at the chest.
            setKey("key.sneak", true);
            waitTicks(2);
            for (let ticks = 0; ; ticks++) {
                if (ticks >= 65) throw new Error("Could not finish eating. Check the food slot.");
                inv = Player.openInventory();
                if (Hud.getOpenScreen() != null || Array.from(inv.getSlots("hotbar"))[2] !== 38) {
                    prepareMealInventory();
                    setKey("key.sneak", true);
                    waitTicks(2);
                    continue;
                }
                if (itemId(inv.getSlot(38)) !== food || inv.getSlot(38).getCount() < before) break;
                if (inv.getSelectedHotbarSlotIndex() !== 2) {
                    setKey("key.use", false);
                    inv.setSelectedHotbarSlotIndex(2);
                    waitTicks();
                    continue;
                }
                setKey("key.use", true);
                waitTicks();
            }
            setKey("key.use", false);
            setKey("key.sneak", false);
        }
    } finally {
        setKey("key.use", false);
        setKey("key.sneak", false);
    }
}

/**
 * Require an allowed tool ID and the inherited strict selection durability threshold.
 */
function usableTool(stack, ids) {
    return ids.includes(itemId(stack)) && stack.getMaxDamage() - stack.getDamage() > MIN_DURABILITY;
}

/**
 * Rank Silk Touch/Fortune according to the selected leaf goal.
 */
function leafEnchantRank(stack) {
    const silk = stack.getEnchantment("Silk Touch") != null;
    const fortune = stack.getEnchantment("Fortune") != null;
    return LEAF_GOAL === "leaf_blocks" ? (silk ? 0 : fortune ? 1 : 2) : fortune ? 0 : silk ? 2 : 1;
}

/**
 * Choose axe, leaf-tool or the precomputed hoe-only candidate list.
 */
function attackToolIds(kind) {
    if (kind === "axe") return axeIds;
    if (kind === "canopy" && LEAF_GOAL !== "leaf_blocks") {
        const hoes = LEAF_HOE_IDS;
        const slots = carriedSlots(inv);
        if (slots.some((slot) => usableTool(inv.getSlot(slot), hoes))) return hoes;
    }
    return LEAF_PRIORITY;
}

/**
 * Rank usable tools, select/swap the inherited slot and recalculate the axe cut duration.
 */
function selectAttackTool(kind) {
    activeTool = kind;
    const leaf = kind !== "axe";
    const ids = attackToolIds(kind);
    const slots = Array.from(inv.getSlots("hotbar", "main", "offhand"));
    const candidates = slots.filter((slot) => usableTool(inv.getSlot(slot), ids));
    candidates.sort((a, b) => {
        const first = inv.getSlot(a),
            second = inv.getSlot(b);
        const enchantOrder = leaf ? leafEnchantRank(first) - leafEnchantRank(second) : 0;
        return enchantOrder || ids.indexOf(itemId(first)) - ids.indexOf(itemId(second));
    });

    let index = leaf ? 3 : 0;
    let slot = candidates[0];
    if (slot === undefined) {
        if (!leaf) throw new SupplyNeededError("axes", "No axe above 10 durability");
        if (!returningToRowEntry)
            throw new SupplyNeededError("leafTools", "Out of usable leaf tools");
        slot = slots.find((candidate) => itemId(inv.getSlot(candidate)) === "minecraft:air");
        if (slot === undefined) {
            log("DEBUG", "No empty hand for return-path leaves; walking the cleared corridor without attacking.");
            return false;
        }
        if (slot >= 36 && slot <= 44) index = slot - 36;
    }
    const stack = inv.getSlot(slot);
    if (!leaf) {
        const tier = itemId(stack).slice("minecraft:".length, -"_axe".length);
        const enchantment = stack.getEnchantment("Efficiency");
        const efficiency = enchantment == null ? 0 : enchantment.getLevel() ** 2 + 1;
        breakTime = Math.ceil(60 / (axeSpeeds[tier] + efficiency)) + 6;
    }
    if (slot !== 36 + index || inv.getSelectedHotbarSlotIndex() !== index) {
        log("DEBUG", () => `Selected ${itemId(stack)} for ${kind}.`);
    }
    if (slot !== 36 + index) inv.swapHotbar(slot, index);
    inv.setSelectedHotbarSlotIndex(index);
    return true;
}

/**
 * Replace an ineligible/worn attack tool without losing its intended role.
 */
function maintainAttackTool() {
    const slot = 36 + inv.getSelectedHotbarSlotIndex();
    const stack = inv.getSlot(slot);
    if (returningToRowEntry && activeTool !== "axe" && itemId(stack) === "minecraft:air") return;
    if (usableTool(stack, attackToolIds(activeTool))) return;
    setKey("key.attack", false);
    log(
        "DEBUG",
        () => `Retired ${itemId(stack)} at ${stack.getMaxDamage() - stack.getDamage()} durability.`,
    );
    if (selectAttackTool(activeTool)) setKey("key.attack", true);
}

// ============================================================================
// 09. Route guards, movement and precision centering
// ============================================================================

/**
 * Print physical world X/Y/Z even when internal route axes are rotated.
 */
function location() {
    const [x, z] = toWorldPoint(p.getX(), p.getZ());
    return `X=${x.toFixed(2)} Y=${p.getY().toFixed(2)} Z=${z.toFixed(2)}`;
}

/**
 * Test that route-block X lies on an exact mapped row.
 */
function isRowX(x) {
    return x >= firstRowX && x <= xEast && (x - firstRowX) % rowSpace === 0;
}

/**
 * Test that route-block Z lies on an exact mapped tree position.
 */
function isTreeZ(z) {
    const firstTreeZ = zNorth + firstTreeDist;
    return z >= firstTreeZ && z <= zSouth - firstTreeDist && (z - firstTreeZ) % treeSpace === 0;
}

/**
 * Test that feet Y is one of the configured harvest floors.
 */
function isFarmFloor(y) {
    const offset = y - firstLevel;
    return offset >= 0 && offset < farmNumberLevel * levelSpace && offset % levelSpace === 0;
}

/** Accept the configured farm rectangle and narrow entry/elevator corridor with pane-edge padding. */
function inFarmFootprint(x, z) {
    return Number.isFinite(x) && Number.isFinite(z) && FARM_REGIONS.some(([west, east, near, far]) =>
        x >= west && x <= east && z >= near && z <= far);
}

/** Identify the elevator block and a small edge margin before sending incidental Shift. */
function onElevatorFootprint(x = p.getX(), z = p.getZ()) {
    const blockX = Math.floor(lodestoneX + 0.5), blockZ = Math.floor(lodeStoneZ + 0.5);
    return Math.abs(x - blockX - 0.5) <= 0.7 && Math.abs(z - blockZ - 0.5) <= 0.7;
}

/** Stop outside the farm or active floor; only a centered, requested adjacent transfer may cross Y. */
function checkFarmPosition(player = routePlayer(Player.getPlayer())) {
    if (player == null) { releaseInputs(); throw new FatalRunError("Player is unavailable"); }
    const x = player.getX(), y = player.getY(), z = player.getZ();
    if (!inFarmFootprint(x, z)) {
        releaseInputs();
        throw new FatalRunError("Player is outside the configured farm boundary; movement stopped.");
    }
    const transit = elevatorTargetY !== null && !workingRow && isFarmFloor(currentY) &&
        isFarmFloor(elevatorTargetY) && Math.abs(elevatorTargetY - currentY) <= levelSpace &&
        Math.abs(x - lodestoneX - 0.5) <= ELEVATOR_XZ_TOLERANCE &&
        Math.abs(z - lodeStoneZ - 0.5) <= ELEVATOR_XZ_TOLERANCE &&
        y >= Math.min(currentY, elevatorTargetY) - ELEVATOR_Y_TOLERANCE &&
        y <= Math.max(currentY, elevatorTargetY) + ELEVATOR_Y_TOLERANCE;
    if (!Number.isFinite(y) || (!transit && (!isFarmFloor(Math.floor(y)) ||
        (currentY !== undefined && Math.floor(y) !== currentY)))) {
        releaseInputs();
        throw new FatalRunError(`Player left the active farm floor Y=${currentY}; movement stopped at Y=${y}.`);
    }
}

/** Reject exterior destinations or a straight leg cutting through an unconfigured exterior lane. */
function checkFarmTarget(x, z) {
    checkFarmPosition();
    const reject = () => { releaseInputs(); throw new FatalRunError("Movement target or route is outside the configured farm boundary."); };
    if (!inFarmFootprint(x, z)) reject();
    const startX = p.getX(), startZ = p.getZ(), dx = x - startX, dz = z - startZ;
    const cuts = [0, 1];
    for (const [west, east, near, far] of FARM_REGIONS) {
        for (const edge of [west, east]) if (dx !== 0) { const t = (edge - startX) / dx; if (t > 0 && t < 1) cuts.push(t); }
        for (const edge of [near, far]) if (dz !== 0) { const t = (edge - startZ) / dz; if (t > 0 && t < 1) cuts.push(t); }
    }
    cuts.sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
        const t = (cuts[i - 1] + cuts[i]) / 2;
        if (!inFarmFootprint(startX + dx * t, startZ + dz * t)) reject();
    }
}

/**
 * Require a valid active floor and the player still standing on that floor.
 */
function checkFarmFloor() {
    checkFarmPosition();
    if (!isFarmFloor(currentY)) {
        const floors = Array.from(
            { length: farmNumberLevel },
            (_, index) => firstLevel + index * levelSpace,
        );
        throw new FatalRunError(
            `Y=${currentY} is outside the configured farm floors (${floors.join(", ")}). Player Y=${p.getY()}`,
        );
    }
    if (Math.floor(p.getY()) !== currentY) {
        throw new FatalRunError(`Player left the active farm floor Y=${currentY}. Player Y=${p.getY()}`);
    }
}

/**
 * Check per-axis route X/Z error against the supplied center tolerance.
 */
function atBlockCenter(x, z, tolerance) {
    return (
        Math.abs(p.getX() - (x + 0.5)) <= tolerance && Math.abs(p.getZ() - (z + 0.5)) <= tolerance
    );
}

/**
 * Require a valid floor, mapped tree and accepted action center.
 */
function checkTreeCenter(z) {
    checkFarmFloor();
    if (!isRowX(currentRow) || !isTreeZ(z) || !atBlockCenter(currentRow, z, treeCenterTolerance)) {
        throw new Error(
            `Expected tree center at X=${currentRow + 0.5}, Y=${currentY}, Z=${z + 0.5}`,
        );
    }
}

/**
 * Move to the mapped center only when needed, then verify the action guard.
 */
function ensureTreeCenter(z) {
    checkFarmFloor();
    if (!isRowX(currentRow) || !isTreeZ(z)) {
        throw new FatalRunError(`Tree is outside the farm grid at X=${currentRow}, Z=${z}`);
    }
    if (!atBlockCenter(currentRow, z, treeCenterTolerance)) {
        releaseInputs();
        log(
            "DEBUG",
            () => `Adjusting to tree center X=${currentRow + 0.5}, Y=${currentY}, Z=${z + 0.5}.`,
        );
        walkTo(currentRow, z, true);
    }
    checkTreeCenter(z);
}

/**
 * Aim at a route block center through the position-target lookAt overload.
 */
function lookAtCenter(x, z) {
    // Look at the center of a block
    p.lookAt(x + 0.5, p.getY() + 1.5, z + 0.5);
}

/**
 * Release movement, settle cardinal yaw and verify yaw/pitch before proceeding.
 */
function snapToCardinal(yaw) {
    setKey("key.forward", false);
    setKey("key.sprint", false);
    setKey("key.attack", false);
    for (let tick = 0; tick < CARDINAL_SNAP_TICKS; tick++) {
        p.lookAt(yaw, 0);
        waitTicks();
    }
    checkFarmFloor();
    const error = ((((p.getYaw() - yaw) % 360) + 540) % 360) - 180;
    if (
        !Number.isFinite(error) ||
        !Number.isFinite(p.getPitch()) ||
        Math.abs(error) > 0.1 ||
        Math.abs(p.getPitch()) > 0.1
    ) {
        throw new Error(
            `Cardinal heading did not settle. Expected yaw=${yaw}, pitch=0; actual yaw=${p.getYaw()}, pitch=${p.getPitch()}.`,
        );
    }
    log("DEBUG", () => `Snapped to cardinal yaw=${yaw}, pitch=0 before row movement.`);
}

/**
 * Use bounded one-tick correction taps and released-input settling. Preserve row aim,
 * tolerance-dependent crouch and finally-based cleanup.
 */
function walkToTreeCenter(x, z, tolerance = treeCenterTolerance) {
    checkFarmTarget(x + 0.5, z + 0.5);
    const y = Math.floor(p.getY());
    const targetX = x + 0.5,
        targetZ = z + 0.5;
    const maxTicks = 600; // Thirty seconds of active correction/settle ticks, excluding pause.
    let elapsed = 0,
        noProgress = 0,
        step = 0;
    const remaining = () => Math.max(Math.abs(targetX - p.getX()), Math.abs(targetZ - p.getZ()));
    // Measure actual coasting; never choose the opposite correction from a moving sample.
    const settle = () => {
        let stable = 0,
            lastX = p.getX(),
            lastZ = p.getZ();
        for (let tick = 0; tick < 120; tick++) {
            waitTicks();
            elapsed++;
            checkFarmFloor();
            if (Math.floor(p.getY()) !== y)
                throw new FatalRunError("Centering left its starting floor at " + location());
            const dx = p.getX() - lastX,
                dz = p.getZ() - lastZ;
            stable = Math.max(Math.abs(dx), Math.abs(dz)) <= 0.002 ? stable + 1 : 0;
            lastX = p.getX();
            lastZ = p.getZ();
            if (elapsed >= maxTicks)
                throw new Error(
                    "Centering time budget exhausted at " +
                        location() +
                        "; error=" +
                        remaining().toFixed(3),
                );
            if (tick + 1 >= TREE_SETTLE_TICKS && stable >= 3) return;
        }
        throw new Error("Centering could not settle movement at " + location());
    };
    releaseInputs();
    try {
        // Slow down BEFORE the first braking period, rather than on the first tap.
        setKey("key.sneak", tolerance < treeCenterTolerance);
        settle();
        if (atBlockCenter(x, z, tolerance)) return;
        snapToCardinal(dir * 180);
        settle();
        while (!atBlockCenter(x, z, tolerance)) {
            checkFarmFloor();
            const dx = targetX - p.getX(),
                dz = targetZ - p.getZ(),
                before = remaining();
            const alongRow = 1 - 2 * dir;
            const key =
                Math.abs(dz) >= Math.abs(dx)
                    ? dz * alongRow > 0
                        ? "key.forward"
                        : "key.back"
                    : dx * alongRow > 0
                      ? "key.left"
                      : "key.right";
            setKey(key, true);
            try {
                waitTicks(TREE_STEP_TICKS);
                elapsed += TREE_STEP_TICKS;
            } finally {
                setKey(key, false);
            }
            settle();
            const after = remaining();
            log(
                "DEBUG",
                () =>
                    "Center correction " +
                    ++step +
                    ": target route=" +
                    targetX +
                    "," +
                    targetZ +
                    "; before=" +
                    before.toFixed(4) +
                    "; after=" +
                    after.toFixed(4) +
                    "; key=" +
                    key +
                    "; ticks=" +
                    elapsed +
                    "; world=" +
                    location(),
            );
            if (after < before - 0.002) noProgress = 0;
            else noProgress++;
            if (noProgress >= 6 && !atBlockCenter(x, z, tolerance))
                throw new Error(
                    "Centering blocked or oscillating after " +
                        noProgress +
                        " non-improving taps at " +
                        location() +
                        "; target route=" +
                        targetX +
                        "," +
                        targetZ +
                        "; error=" +
                        after.toFixed(4),
                );
        }
        checkFarmFloor();
    } finally {
        releaseInputs();
    }
}

/**
 * Apply stricter row-start centering at a mapped row end or tree.
 */
function centerRowStart() {
    checkFarmFloor();
    const z = Math.floor(p.getZ());
    if (!isRowX(currentRow) || !(z === zNorth || z === zSouth || isTreeZ(z))) {
        throw new Error(
            `Invalid row-start centering position at ${location()}. Start from a mapped row end or tree.`,
        );
    }
    log(
        "DEBUG",
        () =>
            `Row-start recentering to X=${currentRow + 0.5}, Z=${z + 0.5}, tolerance +/-${ROW_START_CENTER_TOLERANCE} on X/Z.`,
    );
    walkToTreeCenter(currentRow, z, ROW_START_CENTER_TOLERANCE);
    checkFarmFloor();
    if (!atBlockCenter(currentRow, z, ROW_START_CENTER_TOLERANCE)) {
        throw new Error(`Row-start centering failed at ${location()}`);
    }
    log("DEBUG", () => `Row-start recentering complete at ${location()}.`);
}

/**
 * Walk a bounded coordinate route with optional precision, sprinting and bridge-leaf clearing.
 * Preserve floor/time guards, transition correction handoff and cleanup.
 */
function walkTo(x, z, precise = false, clearBridgeLeaves = false, sprint = false, clearedRow = false) {
    checkFarmTarget(x + 0.5, z + 0.5);
    if (precise && isRowX(x) && isTreeZ(z)) return walkToTreeCenter(x, z);
    const tolerance = 0.2;
    const y = Math.floor(p.getY());
    const distance = Math.hypot(p.getX() - (x + 0.5), p.getZ() - (z + 0.5));
    const maxTicks = 60 + Math.ceil(distance * (precise ? 24 : 8)) + (clearBridgeLeaves ? 100 : 0);
    let ticks = 0;
    let moving = false;
    let clearing = false;
    let bridgeAttack = false;
    let progressZ = p.getZ();
    let progressTick = 0;
    setKey("key.sprint", false);
    try {
        setKey("key.sneak", false);
        while (!atBlockCenter(x, z, tolerance)) {
            if (levelShiftActive && Math.hypot(p.getX() - (x + 0.5), p.getZ() - (z + 0.5)) <= 1.5) {
                logLevelShift(
                    "DEBUG",
                    "Near transition destination: switching to bounded settled correction taps",
                    currentY,
                    currentY + levelSpace,
                );
                walkToTreeCenter(x, z, tolerance);
                return;
            }
            if (ticks >= maxTicks || Math.floor(p.getY()) !== y) {
                throw new Error(`Could not reach X=${x}, Z=${z} on Y=${y}`);
            }
            const rowYaw =
                isRowX(x) &&
                Math.abs(p.getX() - (x + 0.5)) <= tolerance &&
                Math.abs(p.getZ() - (z + 0.5)) > tolerance
                    ? z + 0.5 > p.getZ()
                        ? 0
                        : 180
                    : null;
            const bridgeGap =
                clearBridgeLeaves &&
                isRowX(x) &&
                (z === zNorth || z === zSouth) &&
                Math.abs(p.getX() - (x + 0.5)) <= 0.7 &&
                Math.abs(p.getZ() - (z + 0.5)) <= firstTreeDist + 0.2;
            if (bridgeGap) {
                if (!clearing) {
                    setKey("key.forward", false);
                    moving = false;
                    inv = Player.openInventory();
                    bridgeAttack = selectAttackTool("canopy");
                    waitTicks(2);
                    ticks += 2;
                    clearing = true;
                    log(
                        "DEBUG",
                        () =>
                            `Clearing leaves toward the ${z === zNorth ? "north" : "south"} bridge at row X=${x}.`,
                    );
                }
                const yaw =
                    rowYaw === null
                        ? (Math.atan2(-(x + 0.5 - p.getX()), z + 0.5 - p.getZ()) * 180) / Math.PI
                        : rowYaw;
                const pitch = ticks % 12 >= 6 ? 35 : 0;
                p.lookAt(yaw, pitch);
                setKey("key.attack", bridgeAttack);
            } else {
                if (clearing) setKey("key.attack", false);
                clearing = false;
                if (rowYaw !== null) p.lookAt(rowYaw, 0);
                else lookAtCenter(x, z);
            }
            if (!moving) {
                if (rowYaw !== null) {
                    snapToCardinal(rowYaw);
                    ticks += CARDINAL_SNAP_TICKS;
                    if (bridgeGap) setKey("key.attack", bridgeAttack);
                }
                setKey("key.forward", true);
                moving = true;
            }
            if (sprint)
                setKey("key.sprint", Math.hypot(p.getX() - (x + 0.5), p.getZ() - (z + 0.5)) > 1.5);
            if (levelShiftActive)
                logLevelShift(
                    "DEBUG",
                    `walkTo tick ${ticks}/${maxTicks}: destination=${x + 0.5},${z + 0.5}; distance=${Math.hypot(p.getX() - (x + 0.5), p.getZ() - (z + 0.5)).toFixed(3)}; forward=${heldKeys.has("key.forward")}`,
                    currentY,
                    elevatorTargetY === null ? currentY + levelSpace : elevatorTargetY,
                );
            waitTicks();
            ticks++;
            if (clearedRow) {
                if (Math.abs(p.getZ() - progressZ) >= 0.05) {
                    progressZ = p.getZ();
                    progressTick = ticks;
                } else if (!atBlockCenter(x, z, tolerance) && ticks - progressTick >= CLEARED_ROW_STALL_TICKS) {
                    throw new ClearedRowBlockedError("Cleared-row walk stalled at " + location() + "; target row=" + x + ", Z=" + z);
                }
            }
            if (atBlockCenter(x, z, tolerance)) {
                setKey("key.forward", false);
                setKey("key.sprint", false);
                if (clearBridgeLeaves) setKey("key.attack", false);
                moving = false;
                waitTicks(3);
                ticks += 3;
            }
        }
    } finally {
        setKey("key.forward", false);
        setKey("key.sneak", false);
        setKey("key.sprint", false);
        if (clearBridgeLeaves) setKey("key.attack", false);
    }
}

// ============================================================================
// 10. Planting, cutting, canopy and row-entry recovery
// ============================================================================

/**
 * Keep/load only the configured planting species in hotbar slot 2.
 */
function saplingSwitch() {
    if (saplingIds.includes(itemId(inv.getSlot(37))) && inv.getSlot(37).getCount() > 0) {
        return true;
    }
    for (const id of saplingIds) {
        const slots = inv.findItem(id);
        if (slots.length > 0) {
            inv.swapHotbar(slots[0], 1);
            return true;
        }
    }
    return false;
}

/**
 * Perform one guarded empty-hand sapling-removal tick, then restore inventory/slot. Refuse an
 * unverified empty hand and never sustain mining into the soil.
 */
function resetUnconfirmedPlant(z) {
    // One empty-hand attack tick can remove a sapling without sustaining mining into its dirt.
    releaseInputs();
    walkToTreeCenter(currentRow, z, PERIODIC_CENTER_TOLERANCE);
    inv = Player.openInventory();
    const selected = inv.getSelectedHotbarSlotIndex();
    const emptySlot = carriedSlots(inv, false).find(
        (slot) =>
            slot !== 37 &&
            itemId(inv.getSlot(slot)) === "minecraft:air" &&
            inv.getSlot(slot).getCount() === 0,
    );
    if (emptySlot === undefined) {
        throw new Error(
            `Cannot safely reset unconfirmed planting at ${location()}: no empty inventory slot for an empty hand.`,
        );
    }
    const temporarySlot = 3;
    const temporaryInventorySlot = 36 + temporarySlot;
    const swapped = emptySlot !== temporaryInventorySlot;
    if (swapped) inv.swapHotbar(emptySlot, temporarySlot);
    try {
        inv.setSelectedHotbarSlotIndex(temporarySlot);
        waitTicks(3);
        inv = Player.openInventory();
        if (
            inv.getSelectedHotbarSlotIndex() !== temporarySlot ||
            itemId(inv.getSlot(temporaryInventorySlot)) !== "minecraft:air"
        ) {
            throw new Error(
                "Empty hand did not settle; refusing planting recovery attack.",
            );
        }
        p.lookAt(dir * 180, 90);
        waitTicks(3);
        checkTreeCenter(z);
        if (
            Player.openInventory().getSelectedHotbarSlotIndex() !== temporarySlot ||
            itemId(Player.openInventory().getSlot(temporaryInventorySlot)) !== "minecraft:air"
        ) {
            throw new Error(
                "Recovery hand changed while aiming; refusing planting recovery attack.",
            );
        }
        log(
            "INFO",
            `Planting unconfirmed at X=${currentRow}, Z=${z}. Removing a possible existing sapling with one empty-hand tick, then replanting once more.`,
        );
        setKey("key.attack", true);
        try {
            waitTicks();
        } finally {
            setKey("key.attack", false);
        }
        waitTicks(lagTick);
    } finally {
        releaseInputs();
        inv = Player.openInventory();
        if (swapped) inv.swapHotbar(emptySlot, temporarySlot);
        inv.setSelectedHotbarSlotIndex(selected);
    }
}

/**
 * Plant only at a guarded mapped center and confirm inventory consumption. Preserve delayed
 * updates, optional occupied spots, deduplication and one bounded reset/replant.
 */
function plantSapling(z, required = true, allowRecovery = true) {
    const spot = `${currentRow},${currentY},${z}`;
    if (plantedTreeSpots.has(spot)) {
        log("DEBUG", () => `Planting already confirmed at ${spot} during this run.`);
        return true;
    }
    for (let attempt = 1; attempt <= PLANT_ATTEMPTS; attempt++) {
        releaseInputs();
        ensureTreeCenter(z);
        inv = Player.openInventory();
        if (!saplingSwitch()) throw new SupplyNeededError("saplings", "Out of saplings");
        inv.setSelectedHotbarSlotIndex(1);
        waitTicks(3);
        p.lookAt(dir * 180, 90);
        waitTicks(3);
        checkTreeCenter(z);
        const before = Player.openInventory().getSlot(37);
        const id = itemId(before);
        const count = before.getCount();
        if (
            !saplingIds.includes(id) ||
            count <= 0 ||
            Player.openInventory().getSelectedHotbarSlotIndex() !== 1
        ) {
            throw new Error("Planting slot did not settle with a supported sapling selected.");
        }
        log(
            "DEBUG",
            () =>
                `Plant attempt ${attempt}/${PLANT_ATTEMPTS} at ${spot}, item=${id}, count=${count}, pitch=90.`,
        );
        let placed = false;
        setKey("key.use", true);
        try {
            for (let tick = 0; tick < PLANT_USE_TICKS; tick++) {
                checkTreeCenter(z);
                p.lookAt(dir * 180, 90);
                waitTicks();
                const after = Player.openInventory().getSlot(37);
                if (itemId(after) !== id || after.getCount() < count) break;
            }
        } finally {
            setKey("key.use", false);
            // Continue observing with use released; never issue another placement during this wait.
            for (let tick = 0; tick < PLANT_CONFIRM_TICKS; tick++) {
                const stack = Player.openInventory().getSlot(37);
                if (
                    (itemId(stack) === id && stack.getCount() < count) ||
                    (itemId(stack) === "minecraft:air" && stack.getCount() === 0)
                )
                    break;
                waitTicks();
            }
            const after = Player.openInventory().getSlot(37);
            placed =
                (itemId(after) === id && after.getCount() < count) ||
                (itemId(after) === "minecraft:air" && after.getCount() === 0);
            if (placed) {
                plantedTreeSpots.add(spot);
                plantedSapling++;
                log(
                    "DEBUG",
                    () =>
                        `Planting confirmed at ${spot}: ${id} count ${count} â†’ ${after.getCount()}.`,
                );
            }
        }
        if (placed) return true;
        if (!required) {
            log(
                "DEBUG",
                `No trunk was cut at ${spot} and planting consumed no sapling. The spot may already be planted; continuing without counting a new planting.`,
            );
            return false;
        }
        log(
            "INFO",
            `Plant attempt ${attempt} did not consume a sapling at ${spot}. Re-aiming straight down and retrying.`,
        );
        waitTicks(lagTick);
    }
    if (required && allowRecovery) {
        resetUnconfirmedPlant(z);
        return plantSapling(z, true, false); // One recovery per call; subsequent failure remains strict.
    }
    throw new Error(
        `Planting was not confirmed at ${spot} after ${PLANT_ATTEMPTS} attempts${allowRecovery ? "" : " following one empty-hand reset"}. The spot may be occupied or placement may be blocked.`,
    );
}

/**
 * Clear approach leaves and infer a trunk through movement/collision without block-state reads.
 */
function reachLog(z) {
    // Clear leaves and infer a trunk from movement near the block edge.
    const edge = z + dir;
    const sign = 1 - 2 * dir;
    if ((edge - p.getZ()) * sign <= 0.15) {
        return false;
    }
    const clearLeaves = selectAttackTool("leaf");

    snapToCardinal(dir * 180);
    setKey("key.attack", clearLeaves);
    setKey("key.forward", true);
    try {
        if (clearLeaves) {
            setKey("key.sprint", true);
            waitTicks();
            setKey("key.sprint", false);
        }
        for (let ticks = 0; (edge - p.getZ()) * sign > 0.35; ticks++) {
            checkFarmFloor();
            if (ticks >= 100) {
                throw new ApproachBlockedError(
                    `Could not approach tree at X=${currentRow}, Z=${z}`,
                );
            }
            waitTicks();
        }
        // One final tick is the middle ground between the old overshoot and immediate braking.
        waitTicks(TREE_APPROACH_FINISH_TICKS);
    } finally {
        setKey("key.forward", false);
        setKey("key.attack", false);
        setKey("key.sprint", false);
    }
    waitTicks(3);
    return (edge - p.getZ()) * sign > 0.15;
}

/**
 * Retreat within the mapped row before bounded shallow obstruction clearing.
 */
function clearApproachObstruction(z) {
    releaseInputs();
    try {
        checkFarmFloor();
        const sign = 1 - 2 * dir;
        const edge = z + dir;
        const gap = (edge - p.getZ()) * sign;
        const retreatZ = p.getZ() - sign * OBSTRUCTION_RETREAT;
        if (
            !isRowX(currentRow) ||
            !isTreeZ(z) ||
            gap <= 0.35 ||
            gap > treeSpace + 0.5 ||
            Math.abs(p.getX() - (currentRow + 0.5)) > treeCenterTolerance ||
            retreatZ < zNorth + 0.5 ||
            retreatZ > zSouth + 0.5
        ) {
            throw new FatalRunError(
                `Cannot safely clear early obstruction for tree Z=${z} at ${location()}. Inspect the row manually.`,
            );
        }
        log(
            "INFO",
            `Early obstruction before tree Z=${z} at ${location()}. Backing up ${OBSTRUCTION_RETREAT} blocks for bounded axe clearing.`,
        );
        walkTo(currentRow, retreatZ - 0.5);
        releaseInputs();
        const anchorX = p.getX(),
            anchorZ = p.getZ();
        inv = Player.openInventory();
        selectAttackTool("axe");
        const cutTicks = Math.min(120, Math.ceil(breakTime * 2));
        for (const pitch of [OBSTRUCTION_LOW_PITCH, 0]) {
            p.lookAt(dir * 180, pitch);
            waitTicks(3);
            setKey("key.attack", true);
            try {
                for (let tick = 0; tick < cutTicks; tick++) {
                    checkFarmFloor();
                    if (Math.hypot(p.getX() - anchorX, p.getZ() - anchorZ) > 0.3) {
                        throw new FatalRunError(
                            `Displaced during obstruction clearing at ${location()}. Inspect the row manually.`,
                        );
                    }
                    p.lookAt(dir * 180, pitch);
                    waitTicks();
                }
            } finally {
                setKey("key.attack", false);
            }
        }
        log(
            "INFO",
            `Bounded obstruction clearing finished for tree Z=${z}; retrying the approach to check passage.`,
        );
    } finally {
        releaseInputs();
    }
}

/**
 * Wait the selected axe duration for a log count, checking tree center when requested.
 */
function cutFor(logs, z) {
    for (let work = 0; work < logs; work += 1 / breakTime) {
        if (z !== undefined) checkTreeCenter(z);
        waitTicks();
    }
    if (z !== undefined) checkTreeCenter(z);
}

/**
 * Retain the angled lower-trunk cut and exact inherited duration.
 */
function cutLowerLogs() {
    selectAttackTool("axe");
    p.lookAt(dir * 180 + 6, 35); // Offset the aim to avoid the glass pane.
    setKey("key.attack", true);
    cutFor(2);
    setKey("key.attack", false);
}

/**
 * Walk continuously into the freshly cut trunk gap and settle before precise actions.
 */
function advanceIntoCutTree(z) {
    // Collision leaves the player about 0.8 blocks before the center. Once the
    // lower logs are cut, cover that gap in one walk instead of stop/start taps.
    // Empty spots never enter this path; lateral/reverse corrections stay in ensureTreeCenter.
    const sign = 1 - 2 * dir;
    if (
        atBlockCenter(currentRow, z, treeCenterTolerance) ||
        Math.abs(p.getX() - (currentRow + 0.5)) > treeCenterTolerance ||
        (z + 0.5 - p.getZ()) * sign <= treeCenterTolerance
    )
        return;
    const y = Math.floor(p.getY());
    releaseInputs();
    try {
        snapToCardinal(dir * 180);
        setKey("key.forward", true);
        let ticks = 0;
        do {
            checkFarmFloor();
            if (
                ticks >= CUT_TREE_ADVANCE_MAX_TICKS ||
                Math.floor(p.getY()) !== y ||
                Math.abs(p.getX() - (currentRow + 0.5)) > treeCenterTolerance
            ) {
                throw new Error(
                    `Could not advance into cut tree X=${currentRow}, Z=${z} on Y=${y}`,
                );
            }
            waitTicks();
            ticks++;
        } while ((z + 0.5 - p.getZ()) * sign > treeCenterTolerance + CUT_TREE_BRAKE_MARGIN);
        setKey("key.forward", false);
        waitTicks(TREE_SETTLE_TICKS);
        checkFarmFloor();
    } finally {
        releaseInputs();
    }
}

/**
 * Cut upward for the species-specific axe-scaled duration with center guards and finally release.
 */
function cutUpperLogs(z) {
    selectAttackTool("axe");
    ensureTreeCenter(z);
    p.lookAt(dir * 180, -90);
    setKey("key.attack", true);
    try {
        cutFor(UPPER_LOG_DURATIONS, z);
    } finally {
        setKey("key.attack", false);
    }
}

/**
 * Run a timed canopy pass at fixed pitch, optionally spinning while centered.
 */
function attackCanopy(ticks, treeZ, pitch, spin) {
    releaseInputs();
    ensureTreeCenter(treeZ);
    inv = Player.openInventory();
    if (!selectAttackTool("canopy")) return;
    waitTicks(2);
    try {
        for (let tick = 0; tick < ticks; tick++) {
            checkTreeCenter(treeZ);
            const yaw = (dir * 180 + (spin ? tick * CANOPY_SPIN_DEGREES_PER_TICK : 0)) % 360;
            p.lookAt(yaw, pitch);
            setKey("key.attack", true);
            if (spin && tick % Math.ceil(360 / CANOPY_SPIN_DEGREES_PER_TICK) === 0) {
                log(
                    "DEBUG",
                    () => `Canopy spin at Z=${treeZ}, pitch=${pitch}, tick=${tick}/${ticks}.`,
                );
            }
            waitTicks();
        }
        checkTreeCenter(treeZ);
    } finally {
        setKey("key.attack", false);
    }
}

/**
 * Run the existing multi-pitch leaf passes and restore cardinal row aim.
 */
function clearCanopy(z) {
    log(
        "DEBUG",
        () =>
            `Starting fast overhead leaf spin at X=${currentRow}, Y=${currentY}, Z=${z}. Leaf goal=${LEAF_GOAL}; ${LEAF_GOAL === "leaf_blocks" ? "Silk Touch tools take priority" : "available hoes take priority"}.`,
    );
    attackCanopy(CANOPY_OVERHEAD_TICKS, z, -90, false);
    const ticks = Math.ceil((360 * CANOPY_SPIN_TURNS) / CANOPY_SPIN_DEGREES_PER_TICK);
    for (const pitch of [-70, -45]) {
        attackCanopy(ticks, z, pitch, true);
    }
    attackCanopy(Math.ceil(360 / CANOPY_SPIN_DEGREES_PER_TICK), z, CANOPY_FINAL_PITCH, true);
    snapToCardinal(dir * 180);
    checkTreeCenter(z);
    log("DEBUG", () => `Completed overhead leaf spin at X=${currentRow}, Y=${currentY}, Z=${z}.`);
}

/** Harvest/replant one mapped regrowth candidate using the direction of this return walk. */
function harvestRegrownTree(row, z, travelDir) {
    const savedRow = currentRow, savedDir = dir, savedNext = nextLog, savedWorking = workingRow;
    const key = `${row},${currentY},${z}`;
    releaseInputs();
    try {
        currentRow = row;
        dir = travelDir;
        workingRow = true;
        checkFarmFloor();
        if (!isRowX(row) || !isTreeZ(z) || Math.abs(p.getX() - row - 0.5) > treeCenterTolerance)
            throw new FatalRunError("Return-tree recovery is outside its mapped row at " + location());
        inv = Player.openInventory();
        let work = regrownTreeWork.get(key);
        if (work === undefined) {
            if (!reachLog(z)) {
                // Clearing approach leaves may be enough. Do not assume a trunk or replant an empty spot.
                ensureTreeCenter(z);
                return false;
            }
            work = { lower: false, upper: false, canopy: LEAF_GOAL === "logs" };
            regrownTreeWork.set(key, work);
            plantedTreeSpots.delete(key);
        }
        if (!work.lower) {
            cutLowerLogs();
            work.lower = true;
        }
        advanceIntoCutTree(z);
        ensureTreeCenter(z);
        if (!work.upper) {
            cutUpperLogs(z);
            work.upper = true;
        }
        if (!work.canopy) {
            clearCanopy(z);
            work.canopy = true;
        }
        plantSapling(z, true);
        checkTreeCenter(z);
        regrownTreeWork.delete(key);
        log("INFO", `Harvested and replanted return-path tree X=${row}, Y=${currentY}, Z=${z}; continuing the saved walk.`);
        return true;
    } finally {
        releaseInputs();
        currentRow = savedRow;
        dir = savedDir;
        nextLog = savedNext;
        workingRow = savedWorking;
    }
}

/** Walk a previously harvested row; after two retries, recover only the next mapped blockage. */
function walkClearedRow(row, targetZ, sprint = false) {
    releaseInputs();
    checkFarmFloor();
    if (!isRowX(row) || Math.abs(p.getX() - row - 0.5) > treeCenterTolerance ||
        p.getZ() < zNorth + 0.5 - treeCenterTolerance || p.getZ() > zSouth + 0.5 + treeCenterTolerance ||
        targetZ < zNorth || targetZ > zSouth)
        throw new FatalRunError("Cleared-row return is not aligned with a configured corridor at " + location());
    const sign = targetZ + 0.5 >= p.getZ() ? 1 : -1;
    const travelDir = sign === 1 ? 0 : 1;
    let failures = 0;
    const recover = (z) => {
        for (let attempt = 1; attempt <= TREE_RETRY_LIMIT; attempt++) {
            try {
                harvestRegrownTree(row, z, travelDir);
                return;
            } catch (error) {
                releaseInputs();
                if (isRunInterruption(error) || error instanceof SupplyNeededError) throw error;
                if (attempt === TREE_RETRY_LIMIT)
                    throw new Error("Return-path tree recovery failed after " + attempt + " attempts at " + location() + ": " + error);
                log("INFO", `Retrying unfinished return-path tree at Z=${z}: ${error}.`);
                waitTicks(ROW_RESTART_TICKS);
            }
        }
    };
    try {
        while (true) {
            const pending = Array.from(regrownTreeWork.keys()).map((key) => key.split(",").map(Number))
                .filter(([x, y, z]) => x === row && y === currentY &&
                    (z + 0.5 - p.getZ()) * sign >= -treeCenterTolerance && (z - targetZ) * sign <= treeCenterTolerance)
                .sort((a, b) => (a[2] - b[2]) * sign)[0];
            const destination = pending === undefined ? targetZ : pending[2];
            try {
                walkTo(row, destination, false, destination === zNorth || destination === zSouth, sprint, true);
                if (!atBlockCenter(row, destination, treeCenterTolerance)) throw new Error("Cleared-row destination was not verified.");
                if (pending !== undefined) {
                    recover(destination);
                    failures = 0;
                    continue;
                }
                return;
            } catch (error) {
                releaseInputs();
                if (isRunInterruption(error) || error instanceof SupplyNeededError) throw error;
                if (!(error instanceof ClearedRowBlockedError)) throw error;
                if (++failures < CLEARED_ROW_WALK_ATTEMPTS) {
                    log("INFO", `Cleared-row blockage: retry ${failures}/2 before possible tree recovery at ${location()}.`);
                    waitTicks(ROW_RESTART_TICKS);
                    continue;
                }
            }
            checkFarmFloor();
            const z = zNorth + firstTreeDist + Math.round((p.getZ() - 0.5 - zNorth - firstTreeDist) / treeSpace) * treeSpace;
            if (!isTreeZ(z) || Math.abs(p.getX() - row - 0.5) > treeCenterTolerance ||
                Math.abs(z + 0.5 - p.getZ()) > 1.5 || (z + 0.5 - p.getZ()) * sign < -treeCenterTolerance ||
                (z - targetZ) * sign > treeCenterTolerance)
                throw new FatalRunError("Cleared-row blockage does not match a tree spot; refusing to mine the walkway at " + location());
            log("INFO", `Cleared-row walk failed after two retries; checking mapped tree X=${row}, Z=${z} for regrowth.`);
            recover(z);
            failures = 0; // Each later blockage gets its own retries; empty spots stay ordinary walking.
        }
    } finally {
        releaseInputs();
    }
}

/** Retrace the interrupted row in its original direction of arrival, with bounded return attempts. */
function recoverTreePosition() {
    const entryZ = dir === 0 ? zNorth : zSouth;
    returningToRowEntry = true;
    try {
        closeOpenScreen();
        for (let attempt = 1; attempt <= TREE_RETRY_LIMIT; attempt++) {
            releaseInputs();
            try {
                checkFarmFloor();
                // Inventory disposal can leave us beside the row on its entry bridge.
                // Align there first; never cut diagonally across the growing rows.
                if (Math.abs(p.getX() - (currentRow + 0.5)) > 0.8) {
                    if (Math.abs(p.getZ() - (entryZ + 0.5)) > treeCenterTolerance)
                        throw new FatalRunError("Cannot retrace an interrupted row from outside its cleared corridor at " + location());
                    walkTo(currentRow, entryZ);
                } else if (Math.abs(p.getX() - currentRow - 0.5) > treeCenterTolerance) {
                    walkToTreeCenter(currentRow, p.getZ() - 0.5);
                }
                walkClearedRow(currentRow, entryZ);
                if (!atBlockCenter(currentRow, entryZ, treeCenterTolerance))
                    throw new Error("Row entry was not reached at " + location());
                inventoryDropTrip = null;
                log("INFO", `Returned to row entry X=${currentRow}, Z=${entryZ}.`);
                return;
            } catch (error) {
                releaseInputs();
                if (isRunInterruption(error)) throw error;
                if (attempt === TREE_RETRY_LIMIT)
                    throw new FatalRunError("Could not return to the row entry after " + attempt + " attempts: " + error);
                log("INFO", `Row-entry return attempt ${attempt} failed: ${error}. Retrying return.`);
                waitTicks(ROW_RESTART_TICKS);
            }
        }
    } finally {
        returningToRowEntry = false;
        releaseInputs();
    }
}

/**
 * Count each spot once, performing periodic recentering before recording completion.
 */
function completeTreeSpot(z) {
    const key = `${currentRow},${currentY},${z}`;
    if (completedTreeSpotKeys.has(key)) return;
    if ((completedTreeSpots + 1) % RECENTER_EVERY_SPOTS === 0) {
        log(
            "DEBUG",
            () =>
                `Recentering at tree spot ${completedTreeSpots + 1} (harvested or empty), tolerance +/-${PERIODIC_CENTER_TOLERANCE} on X/Z.`,
        );
        walkToTreeCenter(currentRow, z, PERIODIC_CENTER_TOLERANCE);
        checkFarmFloor();
        if (!atBlockCenter(currentRow, z, PERIODIC_CENTER_TOLERANCE)) {
            throw new Error(
                `Expected periodic center +/-${PERIODIC_CENTER_TOLERANCE} at X=${currentRow + 0.5}, Z=${z + 0.5}`,
            );
        }
        log(
            "DEBUG",
            () =>
                `Recentered after ${completedTreeSpots + 1} tree spots to +/-${PERIODIC_CENTER_TOLERANCE} on X/Z at ${location()}.`,
        );
    }
    completedTreeSpotKeys.add(key);
    completedTreeSpots++;
}

// ============================================================================
// 11. Resumable inventory bridge disposal and cleared-route return
// ============================================================================

/**
 * Require the active floor and saved bridge center before discarding.
 */
function checkInventoryDropSpot() {
    checkFarmFloor();
    if (
        inventoryDropTrip === null ||
        !atBlockCenter(inventoryDropTrip.x, inventoryDropTrip.z, treeCenterTolerance)
    ) {
        throw new Error("Player left the inventory drop spot on the entry-side bridge.");
    }
}

/**
 * Settle eye-level aim, drop a stack/item and confirm the inventory change.
 */
function dropInventoryItem(slot, wholeStack) {
    checkInventoryDropSpot();
    releaseInputs();
    for (let tick = 0; tick < DROP_AIM_SETTLE_TICKS; tick++) {
        p.lookAt(inventoryDropTrip.dropYaw, 0);
        waitTicks();
        checkInventoryDropSpot();
    }
    const yawError = ((p.getYaw() - inventoryDropTrip.dropYaw + 540) % 360) - 180;
    if (Math.abs(p.getPitch()) > 1 || Math.abs(yawError) > 1) {
        throw new Error(
            `Discard aim did not settle at eye level. Yaw=${p.getYaw()}, pitch=${p.getPitch()}.`,
        );
    }
    observeInventory();
    const inventory = Player.openInventory();
    const id = itemId(inventory.getSlot(slot));
    const count = inventory.getSlot(slot).getCount();
    inventory.dropSlot(slot, wholeStack);
    for (let tick = 0; tick < 20; tick++) {
        waitTicks();
        checkInventoryDropSpot();
        const stack = Player.openInventory().getSlot(slot);
        if (itemId(stack) !== id || stack.getCount() < count) {
            log("DEBUG", () => `Dropped ${wholeStack ? count : 1} ${id} from slot ${slot}.`);
            return;
        }
    }
    throw new Error(`Drop was not confirmed for ${id} in slot ${slot}.`);
}

/**
 * Discard logs, goal-appropriate leaf blocks, excess apples and saplings in order.
 * Retired tools stay aboard for return to the supply chest.
 */
function discardInventoryItems() {
    let inventory = Player.openInventory();
    for (const slot of carriedSlots(inventory)) {
        if (isLog(itemId(inventory.getSlot(slot)))) dropInventoryItem(slot, true);
    }
    if (LEAF_GOAL === "leaf_blocks") {
        inventory = Player.openInventory();
        for (const slot of carriedSlots(inventory)) {
            if (/^minecraft:[a-z_]+_leaves$/.test(itemId(inventory.getSlot(slot))))
                dropInventoryItem(slot, true);
        }
    }

    inventory = Player.openInventory();
    const appleSlots = carriedSlots(inventory)
        .filter((slot) => itemId(inventory.getSlot(slot)) === "minecraft:apple")
        .sort((a, b) => inventory.getSlot(b).getCount() - inventory.getSlot(a).getCount());
    let appleReserve = APPLES_TO_KEEP;
    for (const slot of appleSlots) {
        const count = Player.openInventory().getSlot(slot).getCount();
        const keep = Math.min(appleReserve, count);
        appleReserve -= keep;
        if (keep === 0) {
            dropInventoryItem(slot, true);
        } else {
            for (let excess = count - keep; excess > 0; excess--) dropInventoryItem(slot, false);
        }
    }

    inventory = Player.openInventory();
    const saplingSlots = carriedSlots(inventory, false)
        .filter((slot) => saplingIds.includes(itemId(inventory.getSlot(slot))))
        .sort((a, b) => inventory.getSlot(a).getCount() - inventory.getSlot(b).getCount());
    for (const slot of saplingSlots) {
        if (freeInventorySlots(Player.openInventory()) >= FREE_SLOTS_AFTER_CLEANUP) break;
        dropInventoryItem(slot, true);
    }
    const free = freeInventorySlots(Player.openInventory());
    inventoryWasFull = free === 0;
    log("INFO", `Inventory cleanup complete. Free slots=${free}. ${sessionCollectionSummary()}.`);
    if (free < FREE_SLOTS_AFTER_CLEANUP) {
        throw new Error(
            `Cleanup left only ${free} free slots. Need ${FREE_SLOTS_AFTER_CLEANUP}; no more permitted saplings to discard.`,
        );
    }
}

/**
 * Retrace one saved return axis with the existing bounds, alignment and cleanup.
 */
function walkInventoryReturnAxis(axis, target) {
    checkFarmTarget(axis === "x" ? target : p.getX(), axis === "z" ? target : p.getZ());
    if (axis === "z" && isRowX(currentRow) && Math.abs(p.getX() - currentRow - 0.5) <= treeCenterTolerance)
        return walkClearedRow(currentRow, target - 0.5);
    // One continuous cardinal walk per return leg. Never dispatch to tree-centering taps.
    releaseInputs();
    try {
        waitTicks(TREE_SETTLE_TICKS);
        checkFarmFloor();
        const read = () => (axis === "x" ? p.getX() : p.getZ());
        const side = () => (axis === "x" ? p.getZ() : p.getX());
        const anchor = side();
        const delta = target - read();
        if (Math.abs(delta) <= treeCenterTolerance) return;
        const sign = delta > 0 ? 1 : -1;
        const yaw = axis === "x" ? (sign > 0 ? -90 : 90) : sign > 0 ? 0 : 180;
        const maxTicks = 60 + Math.ceil(Math.abs(delta) * 12);
        snapToCardinal(yaw);
        setKey("key.forward", true);
        for (let ticks = 0; (target - read()) * sign > treeCenterTolerance; ticks++) {
            checkFarmFloor();
            if (ticks >= maxTicks || Math.abs(side() - anchor) > treeCenterTolerance) {
                throw new Error(
                    `Inventory return ${axis.toUpperCase()} leg blocked or displaced at ${location()}; target=${target}. Inspect the route before restarting.`,
                );
            }
            waitTicks();
        }
        setKey("key.forward", false);
        waitTicks(TREE_SETTLE_TICKS);
        checkFarmFloor();
        if (
            Math.abs(target - read()) > treeCenterTolerance ||
            Math.abs(side() - anchor) > treeCenterTolerance
        ) {
            throw new Error(
                `Inventory return did not settle at ${axis.toUpperCase()}=${target}: ${location()}. Inspect the route before restarting.`,
            );
        }
    } finally {
        releaseInputs();
    }
}

/** Dump farm logs from the completed row's exit bridge, then rejoin that row end. */
function dumpRowLogs() {
    if (countCarriedLogs(Player.openInventory()) === 0) return;
    const exitZ = dir === 0 ? zSouth : zNorth;
    checkFarmFloor();
    if (inventoryDropTrip !== null || !atBlockCenter(currentRow, exitZ, treeCenterTolerance))
        throw new Error("Row-end log dump requires the completed row's exit center and no pending inventory trip.");
    inventoryDropTrip = {
        x: currentRow + (currentRow === firstRowX ? rowSpace / 2 : -rowSpace / 2),
        z: exitZ,
        dropYaw: dir === 0 ? 180 : 0,
        phase: "row-end logs",
    };
    let interrupted = false;
    try {
        releaseInputs();
        walkTo(inventoryDropTrip.x, exitZ, true, false, true);
        checkInventoryDropSpot();
        log("INFO", `Dumping logs after row X=${currentRow}, Y=${currentY} from its exit-side bridge.`);
        // Confirm all matching stacks are gone; delayed/partial drops get bounded retries.
        for (let attempt = 1; attempt <= INVENTORY_TRIP_RETRY_LIMIT; attempt++) {
            for (const slot of carriedSlots(Player.openInventory())) {
                if (isLog(itemId(Player.openInventory().getSlot(slot)))) dropInventoryItem(slot, true);
            }
            if (countCarriedLogs(Player.openInventory()) === 0) {
                inventoryWasFull = freeInventorySlots(Player.openInventory()) === 0;
                log("INFO", `Row-end log dump confirmed. ${sessionCollectionSummary()}.`);
                return;
            }
        }
        throw new Error("Row-end log dump still has farm logs after three passes.");
    } catch (error) {
        interrupted = isRunInterruption(error);
        throw error;
    } finally {
        releaseInputs();
        try {
            // Recover ordinary drop failures from the row end, not between growing rows.
            // Reset/fatal interruptions must never send new movement from this cleanup.
            if (!interrupted) {
                try {
                    walkTo(currentRow, exitZ, true, false, true);
                    if (!atBlockCenter(currentRow, exitZ, treeCenterTolerance))
                        throw new Error("Row-end return did not reach its row center.");
                } catch (error) {
                    if (isRunInterruption(error)) throw error;
                    throw new FatalRunError("Could not return from the row-end log bridge: " + error);
                }
            }
        } finally {
            inventoryDropTrip = null;
            releaseInputs();
        }
    }
}

/**
 * Run/retry saved entry-bridge discard and cleared-route return phases. Retain the saved
 * tree/phase across interruptions; never choose the nearest uncleared exit.
 */
function cleanupInventory(treeZ) {
    if (inventoryDropTrip === null) {
        if (!inventoryWasFull && freeInventorySlots(Player.openInventory()) > 0) return;
        ensureTreeCenter(treeZ);
        releaseInputs();
        eat();
        inventoryDropTrip = {
            // Retrace the harvested part of this row to its entry side, never the nearest end.
            x: currentRow + (currentRow === firstRowX ? rowSpace / 2 : -rowSpace / 2),
            z: dir === 0 ? zNorth : zSouth,
            dropYaw: dir * 180,
            failures: 0,
            treeZ,
            phase: "entry",
        };
        log(
            "INFO",
            `Inventory full. Retracing cleared row to ${dir === 0 ? "north" : "south"} entry-side bridge: X=${inventoryDropTrip.x + 0.5}, Z=${inventoryDropTrip.z + 0.5}.`,
        );
    }
    while (inventoryDropTrip !== null) {
        try {
            checkFarmFloor();
            const trip = inventoryDropTrip;
            if (trip.phase === "entry") {
                walkClearedRow(currentRow, trip.z, true);
                trip.phase = "discard";
            }
            if (trip.phase === "discard") {
                walkTo(trip.x, trip.z, true, false, true);
                releaseInputs();
                checkInventoryDropSpot();
                p.lookAt(trip.dropYaw, 0);
                log("DEBUG", "At entry-side bridge drop spot, facing into the farm at eye level.");
                discardInventoryItems();
                trip.phase = "return to row";
            }
            if (trip.phase === "return to row") {
                // Retrace the bridge leg, then the cleared row to the saved tree.
                walkInventoryReturnAxis("z", trip.z + 0.5);
                walkInventoryReturnAxis("x", currentRow + 0.5);
                if (!atBlockCenter(currentRow, trip.z, treeCenterTolerance)) {
                    throw new Error(
                        `Inventory return is not aligned with row X=${currentRow + 0.5} at ${location()}.`,
                    );
                }
                trip.phase = "return to tree";
            }
            if (trip.phase === "return to tree") {
                if (Math.abs(p.getX() - (currentRow + 0.5)) > treeCenterTolerance) {
                    throw new Error(
                        `Inventory return left row X=${currentRow + 0.5} at ${location()}.`,
                    );
                }
                walkInventoryReturnAxis("z", trip.treeZ + 0.5);
                checkTreeCenter(trip.treeZ);
                inventoryDropTrip = null;
                log("DEBUG", `Returned to tree Z=${trip.treeZ} after inventory cleanup.`);
            }
        } catch (error) {
            releaseInputs();
            if (isRunInterruption(error)) throw error;
            if (++inventoryDropTrip.failures >= INVENTORY_TRIP_RETRY_LIMIT) {
                throw new Error(
                    `Inventory trip failed ${inventoryDropTrip.failures} times during ${inventoryDropTrip.phase} at ${location()}: ${error}. Inspect the cleared return route before restarting.`,
                );
            }
            log(
                "INFO",
                `Inventory trip interrupted during ${inventoryDropTrip.phase}: ${error}. Retrying this step.`,
            );
            workingRow = false;
            try {
                waitTicks(rowRetryTicks);
            } finally {
                workingRow = true;
            }
        }
    }
}

// ============================================================================
// 12. Supply-chest transfer and accounting rebasing
// ============================================================================

/** Read player-carried stacks, including a fresh offhand when chest menus omit that section. */
function supplyCarriedStacks(inventory) {
    const stacks = carriedSlots(inventory).map((slot) => inventory.getSlot(slot));
    if (Array.from(inventory.getSlots("offhand")).length === 0) {
        const player = Player.getPlayer();
        if (player != null && typeof player.getOffHand === "function") stacks.push(player.getOffHand());
    }
    return stacks;
}

/** Expected usable block breaks, reserving ten raw durability separately on every tool. */
function effectiveToolUses(stack, ids) {
    if (!usableTool(stack, ids) || stack.getCount() <= 0) return 0;
    const enchantment = stack.getEnchantment("Unbreaking");
    const level = enchantment == null ? 0 : Number(enchantment.getLevel());
    if (!Number.isFinite(level) || level < 0) throw new Error("Cannot read tool Unbreaking level.");
    return Math.floor((stack.getMaxDamage() - stack.getDamage() - MIN_DURABILITY) * (Math.floor(level) + 1));
}

/** Sum each carried axe/leaf tool's own durability and Unbreaking contribution. */
function readToolCapacity(inventory) {
    const capacity = { axes: 0, leafTools: 0 };
    for (const stack of supplyCarriedStacks(inventory)) {
        capacity.axes += effectiveToolUses(stack, axeIds);
        capacity.leafTools += effectiveToolUses(stack, LEAF_PRIORITY);
    }
    return capacity;
}

/** Estimate all mapped tree spots on this floor and the next existing floor, if any. */
function floorToolBudget() {
    checkFarmFloor();
    const treeSpots = ROW_COUNT * TREES_PER_ROW;
    const logsThisFloor = treeSpots * ESTIMATED_LOGS_PER_TREE;
    const topY = firstLevel + (farmNumberLevel - 1) * levelSpace;
    const logsNextFloor = currentY < topY ? logsThisFloor : 0;
    return { treeSpots, logsThisFloor, logsNextFloor, uses: logsThisFloor + logsNextFloor };
}

/** Identify axes/leaf tools retired at or below the shared ten-durability threshold. */
function isRetiredTool(stack) {
    return stack.getCount() > 0 && (axeIds.includes(itemId(stack)) || LEAF_PRIORITY.includes(itemId(stack))) &&
        stack.getMaxDamage() - stack.getDamage() <= MIN_DURABILITY;
}

/** Quick-move worn tools into the chest, confirming loss from the player's carried slots. */
function returnRetiredTools(chestType) {
    let chest = Player.openInventory();
    const confirmChest = () => {
        chest = Player.openInventory();
        if (String(chest.getType()) !== chestType) throw new Error("Supply chest closed during worn-tool return.");
    };
    const returnSlot = (slot) => {
        confirmChest();
        if (!isRetiredTool(chest.getSlot(slot))) return;
        const id = itemId(chest.getSlot(slot));
        const count = supplyCarriedStacks(chest).filter(isRetiredTool).length;
        chest.quick(slot);
        for (let tick = 0; tick < 10; tick++) {
            waitTicks();
            confirmChest();
            if (supplyCarriedStacks(chest).filter(isRetiredTool).length < count) {
                log("INFO", "Returned retired " + id + " to the floor chest.");
                return;
            }
        }
        log("INFO", "Floor chest did not accept retired " + id + "; keeping it carried and continuing the supply check.");
    };
    for (const slot of carriedSlots(chest)) returnSlot(slot);
    // The chest menu usually has no offhand slot. Swap it into a mapped hotbar slot first.
    const player = Player.getPlayer();
    if (Array.from(chest.getSlots("offhand")).length === 0 && player != null &&
        typeof player.getOffHand === "function" && isRetiredTool(player.getOffHand())) {
        const slot = Array.from(chest.getSlots("hotbar"))[3];
        if (slot === undefined) throw new Error("No mapped hotbar slot for retired offhand tool.");
        chest.swapHotbar(slot, 40);
        waitTicks(3);
        confirmChest();
        if (!isRetiredTool(chest.getSlot(slot))) throw new Error("Offhand tool return swap was not confirmed.");
        returnSlot(slot);
    }
}

/** Count actual carried stock, using mapped player slots even while a chest is open. */
function readSupplyStock(inventory) {
    const stock = { saplings: 0, leafTools: 0, axes: 0, food: 0 };
    for (const stack of supplyCarriedStacks(inventory)) {
        const id = itemId(stack);
        if (saplingIds.includes(id)) stock.saplings += stack.getCount();
        if (usableTool(stack, LEAF_PRIORITY)) stock.leafTools++;
        if (usableTool(stack, axeIds)) stock.axes++;
        if (FOOD_RANK.has(id)) stock.food += stack.getCount();
    }
    return stock;
}

/** Desired reserves are refill goals; only zero usable carried stock requires emergency service. */
function floorStockTargets(budget = floorToolBudget()) {
    return { saplings: saplingStack * 64, leafTools: budget.uses, axes: budget.uses, food: FOOD_TO_KEEP };
}

/** Report unmet refill goals without ending the run or repeating the same floor's preflight. */
function reportStockGoals(stock, capacity, targets) {
    const short = Object.keys(targets).filter((kind) => (kind === "axes" || kind === "leafTools" ? capacity[kind] : stock[kind]) < targets[kind]);
    if (short.length) log("INFO", "Stock goals not met on floor Y=" + currentY + ": " + short.map((kind) =>
        `${kind}=${kind === "axes" || kind === "leafTools" ? capacity[kind] : stock[kind]}/${targets[kind]}`).join(", ") +
        ". Continuing with available supplies; reserve goals are advisory.");
}

/** Count usable replacement stock in the chest itself, excluding retired tools and other species. */
function readChestSupplies(chest, size) {
    const stock = { saplings: 0, leafTools: 0, axes: 0, food: 0 };
    for (let slot = 0; slot < size; slot++) {
        const stack = chest.getSlot(slot), id = itemId(stack);
        if (stack.getCount() <= 0) continue;
        if (saplingIds.includes(id)) stock.saplings += stack.getCount();
        if (usableTool(stack, LEAF_PRIORITY)) stock.leafTools++;
        if (usableTool(stack, axeIds)) stock.axes++;
        if (FOOD_RANK.has(id)) stock.food += stack.getCount();
    }
    return stock;
}

/** Sum usable raw durability and Unbreaking-adjusted capacity remaining in the chest. */
function readChestDurability(chest, size) {
    const capacity = { axes: 0, leafTools: 0 };
    const usableDurability = { axes: 0, leafTools: 0 };
    for (let slot = 0; slot < size; slot++) {
        const stack = chest.getSlot(slot);
        if (stack.getCount() <= 0) continue;
        for (const [kind, ids] of [["axes", axeIds], ["leafTools", LEAF_PRIORITY]]) {
            if (!usableTool(stack, ids)) continue;
            usableDurability[kind] += stack.getMaxDamage() - stack.getDamage() - MIN_DURABILITY;
            capacity[kind] += effectiveToolUses(stack, ids);
        }
    }
    return { capacity, usableDurability };
}

/** Save a detached post-transfer snapshot; failed inspections preserve older values as unconfirmed. */
function indexFloorChest(report) {
    if (report == null || !isFarmFloor(report.floorY)) return null;
    const previous = floorChestIndex.get(report.floorY);
    const confirmed = report.inspected === true && report.available != null;
    const lastKnown = (field) => previous == null || previous[field] == null ? null : { ...previous[field] };
    const entry = {
        floorY: report.floorY,
        floorNumber: Math.round((report.floorY - firstLevel) / levelSpace) + 1,
        checkedAt: Date.now(),
        lastConfirmedAt: confirmed ? Date.now() : previous == null ? null : previous.lastConfirmedAt,
        inspected: confirmed,
        available: report.available == null ? lastKnown("available") : { ...report.available },
        capacity: report.capacity == null ? confirmed ? null : lastKnown("capacity") : { ...report.capacity },
        usableDurability: report.usableDurability == null ? confirmed ? null : lastKnown("usableDurability") : { ...report.usableDurability },
        unconfirmed: Array.from(report.unconfirmed || []),
    };
    floorChestIndex.set(entry.floorY, entry);
    if (confirmed) {
        log("INFO", `Chest index floor ${entry.floorNumber} (Y=${entry.floorY}): axes=${entry.available.axes}` +
            ` (${entry.capacity == null ? "unknown" : entry.capacity.axes} expected uses), leaf tools=${entry.available.leafTools}` +
            ` (${entry.capacity == null ? "unknown" : entry.capacity.leafTools} expected uses), food=${entry.available.food}, saplings=${entry.available.saplings}.`);
    } else {
        log("INFO", `Chest index at Y=${entry.floorY} is unconfirmed; older values are not evidence of current stock or emptiness.`);
    }
    return entry;
}

/** Return a confirmed replacement amount, or null when a menu/withdrawal remains uncertain. */
function indexedSupplyAmount(entry, kind) {
    if (entry == null || !entry.inspected || entry.available == null || (entry.unconfirmed || []).includes(kind)) return null;
    if ((kind === "axes" || kind === "leafTools") && entry.capacity != null) return entry.capacity[kind];
    return entry.available[kind];
}

/** Prefer nearest known stock at/below the interrupted floor, then unknown lower chests, then explore upward. */
function chooseSupplyFloor(floors, originY, kinds, checked) {
    if (kinds.length === 0) return null;
    const pending = floors.filter((y) => !checked.has(y));
    const hasStock = (y) => kinds.some((kind) => indexedSupplyAmount(floorChestIndex.get(y), kind) > 0);
    const unknown = (y) => kinds.some((kind) => indexedSupplyAmount(floorChestIndex.get(y), kind) == null);
    const nearest = (a, b) => Math.abs(a - currentY) - Math.abs(b - currentY) || b - a;
    const knownBelow = pending.filter((y) => y <= originY && hasStock(y)).sort(nearest);
    if (knownBelow.length) return knownBelow[0];
    const unknownBelow = pending.filter((y) => y <= originY && unknown(y)).sort(nearest);
    if (unknownBelow.length) return unknownBelow[0];
    const above = pending.filter((y) => y > originY && (hasStock(y) || unknown(y))).sort((a, b) => a - b);
    if (above.length) return above[0];
    // Cached empty values accelerate successful trips, but every floor must be rechecked before logout.
    return pending.length ? pending.sort((a, b) => a - b)[0] : null;
}

/** Detect depletion before the next tree, including food while hunger is still full. */
function requireCarriedSupplies() {
    inv = Player.openInventory();
    const stock = readSupplyStock(inv);
    for (const kind of ["saplings", "leafTools", "axes", "food"]) {
        if (stock[kind] <= 0) throw new SupplyNeededError(kind, "Out of " + kind);
    }
    // Reserves and an empty chest index never justify leaving productive work.
}

/** Retry a local chest check without treating an unopened or rejected menu as an empty chest. */
function checkFloorSupplyChest() {
    let report;
    for (let attempt = 1; attempt <= TREE_RETRY_LIMIT; attempt++) {
        report = refillSapling();
        if (report != null && report.inspected) return report;
        log("INFO", `Floor Y=${currentY} chest inspection not confirmed (attempt ${attempt}/${TREE_RETRY_LIMIT}); no empty-stock conclusion.`);
        if (attempt < TREE_RETRY_LIMIT) waitTicks(ROW_RESTART_TICKS);
    }
    return report || { floorY: currentY, inspected: false, available: null };
}

/** Move one verified adjacent floor at a time; supply detours never change row progress. */
function travelToSupplyFloor(targetY) {
    while (currentY !== targetY) {
        const nextY = currentY + Math.sign(targetY - currentY) * levelSpace;
        levelShiftStage = `supply search: elevator from Y=${currentY} to Y=${nextY}`;
        takeElevator(nextY);
    }
}

/** Use the chest index for depleted stock; return on success, or finish verified exhaustion at the top. */
function ensureMinimumSuppliesAtElevator(initialReport) {
    const originY = currentY;
    const savedWorking = workingRow, savedShift = levelShiftActive, savedStage = levelShiftStage;
    const floors = Array.from({ length: farmNumberLevel }, (_, index) => firstLevel + index * levelSpace);
    const missing = () => {
        const stock = readSupplyStock(Player.openInventory());
        return Object.keys(stock).filter((kind) => stock[kind] <= 0);
    };
    if (missing().length === 0) return;
    workingRow = false;
    levelShiftActive = true;
    let firstReport = initialReport;
    const resumeWithSupplies = () => {
        if (currentY !== originY) travelToSupplyFloor(originY);
        toolBudgetFloors.add(originY);
        levelShiftStage = savedStage;
        log("INFO", `Usable supplies confirmed; resuming the saved row at Y=${originY}.`);
    };
    try {
        while (true) {
            if (missing().length === 0) { resumeWithSupplies(); return; }
            const reports = new Map();
            if (firstReport != null && firstReport.floorY === originY) {
                reports.set(originY, indexFloorChest(firstReport));
            }
            log("INFO", "Completely out of " + missing().join(", ") + "; using the floor-chest index for the nearest known stock at or below Y=" + originY + ", then exploring upward.");
            while (true) {
                const needed = missing();
                if (needed.length === 0) { resumeWithSupplies(); return; }
                const floorY = chooseSupplyFloor(floors, originY, needed, reports);
                if (floorY === null) break;
                travelToSupplyFloor(floorY);
                reports.set(floorY, indexFloorChest(checkFloorSupplyChest()));
                if (missing().length === 0) {
                    travelToSupplyFloor(originY);
                    toolBudgetFloors.add(originY); // A successful rescue must not immediately chase advisory reserves again.
                    levelShiftStage = savedStage;
                    log("INFO", `Found usable supplies on another floor; returned to Y=${originY} to resume the saved row.`);
                    return;
                }
            }
            const exhausted = missing().filter((kind) => floors.every((y) => {
                const report = reports.get(y);
                return report != null && report.floorY === y && indexedSupplyAmount(report, kind) === 0;
            }));
            if (exhausted.length) {
                travelToSupplyFloor(floors[floors.length - 1]);
                throw new SupplyExhaustedError("Completely out of " + exhausted.join(", ") +
                    "; all " + floors.length + " floor chests were inspected and contain no usable replacements for those supplies. Reached the top floor; logging out");
            }
            travelToSupplyFloor(originY);
            // An item we cannot withdraw, or a chest we cannot inspect, is not evidence of emptiness.
            releaseInputs();
            log("INFO", "Still missing " + missing().join(", ") +
                ", but all-floor emptiness is not confirmed. Keeping the run active at the elevator; free inventory/access if needed. Retrying in 20 seconds.");
            waitTicks(SUPPLY_RECHECK_TICKS);
            firstReport = null; // Retry routing from the updated index instead of always reopening this chest.
        }
    } finally {
        releaseInputs();
        closeOpenScreen();
        workingRow = savedWorking;
        levelShiftActive = savedShift;
    }
}

/** Visit the current floor's elevator chest and return to this row's original entry. */
function resupplyFromRowEntry(reason) {
    const missing = Object.entries(readSupplyStock(Player.openInventory())).filter(([, amount]) => amount <= 0);
    if (missing.length === 0) return; // Revalidate stale or former goal-only requests before moving.
    const entryZ = dir === 0 ? zNorth : zSouth;
    let crossingRow = currentRow;
    if (entryZ === zSouth) {
        // The preceding completed row is the proven corridor to the elevator-side lane.
        crossingRow = null;
        for (let row = currentRow - rowSpace; row >= firstRowX; row -= rowSpace) {
            if (clearedSupplyRows.has(`${row},${currentY}`)) {
                crossingRow = row;
                break;
            }
        }
        if (crossingRow === null)
            throw new FatalRunError("At far row entry with no previously harvested crossing to the elevator. Start a fresh pass from the elevator-side row end.");
    }
    log("INFO", `Checking the floor Y=${currentY} supply chest for ${reason.kind}; returning afterward to row X=${currentRow}.`);
    returningToRowEntry = true;
    try {
        // Axis-aligned legs follow the entry walkway and an already cleared row.
        walkTo(crossingRow, entryZ);
        if (entryZ !== zNorth) walkClearedRow(crossingRow, zNorth);
        walkTo(lodestoneX, zNorth);
        walkTo(lodestoneX, lodeStoneZ);
        releaseInputs();
        const stock = readSupplyStock(Player.openInventory());
        const report = Object.values(stock).every((amount) => amount > 0) ? checkFloorSupplyChest() : undefined;
        ensureMinimumSuppliesAtElevator(report);
        inv = Player.openInventory();
        inventoryWasFull = freeInventorySlots(inv) === 0;
        walkTo(lodestoneX, zNorth);
        walkTo(crossingRow, zNorth);
        if (entryZ !== zNorth) walkClearedRow(crossingRow, entryZ);
        walkTo(currentRow, entryZ);
        checkFarmFloor();
        if (!atBlockCenter(currentRow, entryZ, treeCenterTolerance))
            throw new Error("Did not reach the row entry after resupply at " + location());
        try {
            eat(); // The returned row entry is clear of the elevator's Shift activation.
        } catch (error) {
            if (!(error instanceof SupplyNeededError)) throw error;
            log("INFO", "Meal used the last food; the next row check will request real replacements.");
        }
    } catch (error) {
        if (isRunInterruption(error)) throw error;
        throw new FatalRunError("Supply route could not finish at " + location() + ": " + error);
    } finally {
        releaseInputs();
        closeOpenScreen();
        returningToRowEntry = false;
    }
}

/**
 * Mark refill accounting, transfer supplies and rebase counts even after partial failure.
 */
function refillSapling() {
    observeInventory();
    refillingSaplings = true;
    try {
        return refillSupplies();
    } finally {
        try {
            // Rebase after supply transfers, including a partially completed refill.
            observeInventory();
        } finally {
            refillingSaplings = false;
        }
    }
}

/**
 * Aim at the existing floor chest and replenish all four stocks. Credit only observed
 * inventory increases; rejected/partial quick-moves cannot falsely satisfy a target.
 */
function refillSupplies() {
    releaseInputs();
    const budget = floorToolBudget();
    const carried = readToolCapacity(Player.openInventory());
    log("INFO", `Tool budget at Y=${currentY}: ${budget.treeSpots} tree spots, ~${budget.logsThisFloor} logs this floor + ~${budget.logsNextFloor} next floor = ${budget.uses} expected uses per tool group. Carried axes=${carried.axes}, leaf tools=${carried.leafTools}; ten durability reserved per tool.`);
    log("INFO", `Checking saplings, leaf tools, axes and food at ${location()}.`);
    waitTicks(10);
    const [chestX, chestZ] = toRoutePoint(farm.supplyAim.x, farm.supplyAim.z);
    p.lookAt(chestX, p.getY() + farm.supplyAim.yOffset, chestZ);
    waitTicks(lagTick);
    const targets = floorStockTargets(budget);
    const report = { floorY: currentY, inspected: false, available: null, unconfirmed: [] };
    let chest;
    try {
        p.interact();
        waitTicks(lagTick);
        chest = Player.openInventory();
        const size = { "3 Row Chest": 27, "6 Row Chest": 54 }[String(chest.getType())];
        if (!size) throw new Error("Supply chest did not open at the lodestone.");
        const chestType = String(chest.getType());
        returnRetiredTools(chestType);
        chest = Player.openInventory();
        // Prefer larger tool contributions so a good carried tool replaces several weak spares.
        const chestSlots = Array.from({ length: size }, (_, slot) => slot).sort((a, b) => {
            const uses = (slot) => effectiveToolUses(chest.getSlot(slot), axeIds) + effectiveToolUses(chest.getSlot(slot), LEAF_PRIORITY);
            return uses(b) - uses(a) || a - b;
        });
        for (const slot of chestSlots) {
            chest = Player.openInventory();
            if (String(chest.getType()) !== (size === 27 ? "3 Row Chest" : "6 Row Chest"))
                throw new Error("Supply chest closed before transfer finished.");
            const stack = chest.getSlot(slot);
            const id = itemId(stack);
            const kind = saplingIds.includes(id) ? "saplings"
                : usableTool(stack, LEAF_PRIORITY) ? "leafTools"
                : usableTool(stack, axeIds) ? "axes"
                : FOOD_RANK.has(id) ? "food" : null;
            if (kind === null || stack.getCount() <= 0) continue;
            const readAmount = () => kind === "axes" || kind === "leafTools"
                ? readToolCapacity(Player.openInventory())[kind] : readSupplyStock(Player.openInventory())[kind];
            const before = readAmount();
            if (before >= targets[kind]) continue;
            chest.quick(slot);
            let increased = false;
            for (let tick = 0; tick < 10; tick++) {
                waitTicks();
                chest = Player.openInventory();
                if (String(chest.getType()) !== (size === 27 ? "3 Row Chest" : "6 Row Chest"))
                    throw new Error("Supply chest closed while confirming a withdrawal.");
                if (readAmount() > before) {
                    increased = true;
                    break;
                }
            }
            if (!increased) {
                report.unconfirmed.push(kind);
                log("INFO", `No confirmed ${kind} withdrawal from chest slot ${slot}; checking remaining stock.`);
            }
        }
        const stock = readSupplyStock(Player.openInventory());
        const capacity = readToolCapacity(Player.openInventory());
        log(
            "INFO",
            `Chest check finished: saplings=${stock.saplings}, leaf tools=${stock.leafTools} (${capacity.leafTools} expected uses), axes=${stock.axes} (${capacity.axes} expected uses), food=${stock.food}.`,
        );
        reportStockGoals(stock, capacity, targets);
        report.available = readChestSupplies(Player.openInventory(), size);
        const remainingTools = readChestDurability(Player.openInventory(), size);
        report.capacity = remainingTools.capacity;
        report.usableDurability = remainingTools.usableDurability;
        report.inspected = true;
    } catch (error) {
        if (isRunInterruption(error)) throw error;
        log("INFO", `Floor Y=${currentY} chest check could not finish: ${error}. Continuing with carried stock or searching other floors if depleted.`);
    } finally {
        closeOpenScreen();
    }
    indexFloorChest(report);
    toolBudgetFloors.add(currentY); // Even a short/failed reserve top-up must not loop every tree.
    waitTicks(lagTick);
    inv = Player.openInventory();
    return report;
}

// ============================================================================
// 13. Serpentine rows and floor traversal
// ============================================================================

/**
 * Identify the terminal mapped tree in the current row direction.
 */
function lineFinished() {
    // Return true if a line is finished, false otherwise
    if (dir == 1) {
        return nextLog == zNorth + firstTreeDist;
    } else {
        return nextLog == zSouth - firstTreeDist;
    }
}

/**
 * Process/replay a row; the caller retains pending cuts and mandatory planting across restarts.
 * Completed positions are traversed without cutting/replanting/counting twice.
 */
function farmLine(pendingUpperCuts, replantRequired = new Set(), blockedApproaches = new Set()) {
    checkFarmFloor();
    currentZ = Math.floor(p.getZ());
    if (currentZ == zNorth || currentZ == zSouth) {
        //Check if you are on the edge of the farm or not
        nextLog = currentZ + firstTreeDist * (1 - 2 * dir);
    } else {
        nextLog = currentZ;
    }
    while (true) {
        if (!isRowX(currentRow) || !isTreeZ(nextLog)) {
            throw new FatalRunError(`Tree is outside the farm grid at X=${currentRow}, Z=${nextLog}`);
        }
        try {
            requireCarriedSupplies();
            if (completedTreeSpotKeys.has(`${currentRow},${currentY},${nextLog}`)) {
                // Retrace completed spots after a row restart without cutting/replanting/counting twice.
                walkClearedRow(currentRow, nextLog);
                checkTreeCenter(nextLog);
                if (lineFinished()) break;
                nextLog += treeSpace * (1 - 2 * dir);
                continue;
            }
            let grown;
            try {
                grown = reachLog(nextLog);
            } catch (error) {
                // First return to the row entry. If the replay hits the same early obstruction,
                // retain the existing bounded shallow clearing rather than retry forever.
                if (!(error instanceof ApproachBlockedError) || !blockedApproaches.has(nextLog))
                    throw error;
                clearApproachObstruction(nextLog);
                grown = reachLog(nextLog);
                blockedApproaches.delete(nextLog);
            }
            if (grown || pendingUpperCuts.has(nextLog)) replantRequired.add(nextLog);
            log(
                "DEBUG",
                () =>
                    `Tree X=${currentRow} Y=${currentY} Z=${nextLog}: ${grown ? "trunk detected" : "no trunk detected"}.`,
            );
            if (grown) {
                waitTicks(lagTick);
                checkFarmFloor();
                pendingUpperCuts.add(nextLog);
                plantedTreeSpots.delete(`${currentRow},${currentY},${nextLog}`);
                cutLowerLogs();
                advanceIntoCutTree(nextLog);
            }
            ensureTreeCenter(nextLog);
            if (pendingUpperCuts.has(nextLog)) {
                cutUpperLogs(nextLog);
                cleanupInventory(nextLog);
                if (LEAF_GOAL !== "logs") clearCanopy(nextLog);
                pendingUpperCuts.delete(nextLog);
            }
            cleanupInventory(nextLog);
            if (plantSapling(nextLog, replantRequired.has(nextLog)))
                replantRequired.delete(nextLog);
            cleanupInventory(nextLog);
            checkTreeCenter(nextLog);
            completeTreeSpot(nextLog);
        } catch (error) {
            releaseInputs();
            throw error; // farmLevel always returns to the original row entry before replay.
        }
        if (lineFinished()) {
            break;
        }
        nextLog = nextLog + treeSpace * (1 - 2 * dir);
    }
}

/**
 * Restart interrupted rows from their original entry after a one-second pause. Keep completed
 * work, unfinished upper cuts and mandatory planting; continue the remaining rows/floors.
 */
function farmLevel(startX) {
    for (currentRow = startX; currentRow <= xEast; currentRow += rowSpace) {
        const rowStartZ = dir === 0 ? zNorth : zSouth;
        const pendingUpperCuts = new Set();
        const replantRequired = new Set();
        const blockedApproaches = new Set();
        let returnToStart = currentRow !== startX;
        let harvested = false;
        let rowCentered = false;
        let beganAtEntry = returnToStart || Math.floor(p.getZ()) === rowStartZ;
        while (true) {
            try {
                workingRow = true;
                checkFarmFloor();
                if (returnToStart) {
                    walkTo(currentRow, rowStartZ);
                    returnToStart = false;
                }
                if (!rowCentered) {
                    centerRowStart();
                    rowCentered = true;
                }
                log(
                    "INFO",
                    `Working row X=${currentRow}, Y=${currentY}, heading ${dir === 0 ? "south" : "north"}.`,
                );
                if (!harvested) {
                    eat(); // Meet low hunger at the safe row start, without a chest/index detour.
                    farmLine(pendingUpperCuts, replantRequired, blockedApproaches);
                    harvested = true;
                }
                if (currentRow === xEast) {
                    levelShiftActive = true;
                    levelShiftStage = "last-row completion travel";
                    logLevelShift(
                        "DEBUG",
                        "Last-row harvest returned; starting final walkway/return travel before floor completion",
                        currentY,
                        currentY + levelSpace,
                    );
                }
                walkTo(currentRow, dir === 0 ? zSouth : zNorth, false, true);
                dumpRowLogs();
                eat();
                // Return along the last harvested row before taking the north walkway to the lodestone.
                if (currentRow === xEast && dir === 0) {
                    walkClearedRow(currentRow, zNorth);
                }
                log(
                    "INFO",
                    `Completed row X=${currentRow}, Y=${currentY}. ${rowStatisticsSummary()}.`,
                );
                if (beganAtEntry) clearedSupplyRows.add(`${currentRow},${currentY}`);
                break;
            } catch (error) {
                releaseInputs();
                if (isRunInterruption(error)) throw error;
                log(
                    "INFO",
                    `Row X=${currentRow} interrupted at ${location()}: ${error}. Returning to its original entry and restarting this row.`,
                );
                levelShiftActive = false;
                if (error instanceof ApproachBlockedError) blockedApproaches.add(nextLog);
                recoverTreePosition();
                if (error instanceof SupplyNeededError) resupplyFromRowEntry(error);
                // A replay must begin at the entry, even if the error was during row exit/eating.
                harvested = false;
                rowCentered = false;
                returnToStart = false;
                beganAtEntry = true;
                // A mid-row start becomes a complete-row replay; include the added spots in ETA.
                const completedEarlier = Array.from(completedTreeSpotKeys).filter((key) => {
                    const [x, y] = key.split(",").map(Number);
                    return y === currentY && x < currentRow;
                }).length;
                plannedLevelSpots.set(currentY, Math.max(
                    plannedLevelSpots.get(currentY) || 0,
                    completedEarlier + (Math.round((xEast - currentRow) / rowSpace) + 1) * TREES_PER_ROW,
                ));
                releaseInputs();
                log("INFO", "Pausing one second at the row entry before restart.");
                waitTicks(ROW_RESTART_TICKS);
            } finally {
                workingRow = false;
                levelShiftActive = false;
            }
        }
        dir = (dir + 1) % 2;
    }
    log("INFO", `Completed floor Y=${currentY}.`);
}

// ============================================================================
// 14. Floor-transition diagnostics and the separate direct-elevator pipeline
// ============================================================================

/**
 * Keep INFO transition/retry summaries concise. Read detailed, failure-tolerant metadata
 * only for DEBUG; suppressed diagnostics perform no extra player/inventory reads.
 */
function logLevelShift(level, event, sourceY, targetY) {
    if (level === "ERROR" && !runStopped) level = "INFO";
    if (!LOG_LEVELS[level]) return; // Suppressed diagnostics perform no API reads.
    // INFO keeps a concise phase/retry summary; only DEBUG reads full metadata.
    if (level !== "DEBUG") {
        log(level, "Level shift: " + event + "; sourceY=" + sourceY + ", targetY=" + targetY + ".");
        return;
    }
    // Diagnostic reads must not hide the original failure when a player/API disappears.
    const read = (fn) => {
        try {
            return fn();
        } catch (_) {
            return "unavailable";
        }
    };
    const y = read(() => p.getY().toFixed(3));
    const dx = read(() => (p.getX() - (lodestoneX + 0.5)).toFixed(3));
    const dz = read(() => (p.getZ() - (lodeStoneZ + 0.5)).toFixed(3));
    log(
        level,
        `Level shift [${levelShiftStage}] ${event}; sourceY=${sourceY}, targetY=${targetY}, measuredY=${y}, deltaY=${read(() => (p.getY() - sourceY).toFixed(3))}, X/Z offset=${dx}/${dz}, centered=${read(() => atBlockCenter(lodestoneX, lodeStoneZ, ELEVATOR_XZ_TOLERANCE))}, atTarget=${read(() => Math.abs(p.getY() - targetY) <= ELEVATOR_Y_TOLERANCE)}, jumpRequested=${heldKeys.has("key.jump")}, workingRow=${workingRow}, screenOpen=${read(() => Hud.getOpenScreen() != null)}, inventoryType=${read(() => String(Player.openInventory().getType()))}, yaw/pitch=${read(() => p.getYaw().toFixed(1))}/${read(() => p.getPitch().toFixed(1))}.`,
    );
}

/**
 * Obtain a fresh route-frame player and reject disconnect, death or open screens.
 */
function elevatorPlayer() {
    // Match space-y-test-v1.1: fresh player, explicit health/screen checks.
    const player = routePlayer(Player.getPlayer());
    if (player == null) throw new FatalRunError("Elevator: no player (disconnected).");
    if (player.getHealth() <= 0) throw new FatalRunError("Elevator: player died.");
    checkFarmPosition(player);
    if (Hud.getOpenScreen() != null) throw new Error("Elevator: a screen is open; no jump sent.");
    return player;
}

/**
 * Keep the separate direct-elevator tick pipeline with reset/pause and fresh-player checks.
 * Merging ordinary waits here would change Space timing and safety behavior.
 */
function elevatorTick() {
    checkReset();
    if (KeyBind.getPressedKeys().contains(PAUSE_KEY)) pauseRun();
    elevatorPlayer();
    Client.waitTick(1); // Deliberately bypass the general inventory/tool/Discord wait pipeline.
    checkReset();
    return elevatorPlayer();
}

/**
 * Send a direct Space request and synchronize the key cache even when it already agrees.
 */
function elevatorJump(down) {
    // Force the direct key request, even if the cached held state disagrees.
    KeyBind.keyBind("key.jump", down);
    if (down) heldKeys.add("key.jump");
    else heldKeys.delete("key.jump");
}

/**
 * Try Space-up/Shift-down twice, then down-look/attack or down-look/use clicks.
 * Keep bounded settling, release on any Y change and confirm the expected adjacent floor.
 */
function takeElevator(targetY) {
    const sourceY = currentY;
    if (!isFarmFloor(targetY) || (targetY !== sourceY && Math.abs(targetY - sourceY) !== levelSpace))
        throw new FatalRunError("Elevator target must be this floor or the adjacent configured floor.");
    const descending = targetY < sourceY;
    let controlName = descending ? "Shift" : "Space";
    let controlKey = descending ? "key.sneak" : "key.jump";
    const pulse = (down) => {
        if (controlKey === "key.jump") return elevatorJump(down);
        KeyBind.keyBind(controlKey, down);
        if (down) heldKeys.add(controlKey);
        else heldKeys.delete(controlKey);
    };
    let attempt = 0,
        held = 0;
    let primaryPulses = 0, fallbackAim = null;
    const trace = (level, message) => logLevelShift(level, message, sourceY, targetY);
    const readY = () => elevatorPlayer().getY();
    const arrived = () => {
        if (Math.abs(readY() - targetY) > ELEVATOR_Y_TOLERANCE) return false;
        if (!centered()) throw new FatalRunError("Left elevator X/Z at arrival; refusing further pulses.");
        pulse(false);
        currentY = targetY;
        trace(
            "INFO",
            `CORRECT FLOOR confirmed; ${descending ? "descent" : "jump"} attempt=${attempt}, completed hold=${held}; no more pulses`,
        );
        return true;
    };
    const centered = () => {
        const q = elevatorPlayer();
        return (
            Math.abs(q.getX() - (lodestoneX + 0.5)) <= ELEVATOR_XZ_TOLERANCE &&
            Math.abs(q.getZ() - (lodeStoneZ + 0.5)) <= ELEVATOR_XZ_TOLERANCE
        );
    };
    elevatorTargetY = targetY;
    try {
        releaseInputs();
        for (attempt = 1; attempt <= ELEVATOR_MAX_ATTEMPTS; attempt++) {
            const fallback = primaryPulses >= ELEVATOR_PRIMARY_ATTEMPTS;
            controlKey = fallback ? (descending ? "key.use" : "key.attack") : (descending ? "key.sneak" : "key.jump");
            controlName = fallback ? (descending ? "look down/right click" : "look down/left click") : (descending ? "Shift" : "Space");
            held = 0;
            levelShiftStage = `elevator attempt ${attempt}/${ELEVATOR_MAX_ATTEMPTS}: prepare`;
            trace(
                "INFO",
                `BEGIN attempt: ${controlName}; primary pulses sent=${primaryPulses}/${ELEVATOR_PRIMARY_ATTEMPTS}`,
            );
            try {
                if (arrived()) return;
                if (Math.abs(readY() - sourceY) > ELEVATOR_Y_TOLERANCE)
                    throw new FatalRunError(
                        `Unexpected elevator Y=${readY()}; expected source ${sourceY} or target ${targetY}. No further jumps.`,
                    );
                if (!centered()) throw new Error("Elevator center check failed before jump.");
                pulse(false);
                if (fallback) {
                    const player = elevatorPlayer();
                    if (fallbackAim === null) fallbackAim = [player.getYaw(), player.getPitch()];
                    player.lookAt(fallbackAim[0], 90);
                }
                // Primary controls preserve the approach view; fallback settles its vertical aim.
                const jumpAt = Date.now() + ELEVATOR_SETTLE_MS;
                let settle = 0;
                while (Date.now() < jumpAt) {
                    elevatorTick();
                    trace("DEBUG", `Half-second settle tick ${++settle}; ${controlName} released`);
                    if (arrived()) return;
                }
                if (!centered()) throw new Error("Drifted off elevator center during settle.");
                if (Math.abs(readY() - sourceY) > ELEVATOR_Y_TOLERANCE)
                    throw new FatalRunError(`Unexpected Y=${readY()} before ${controlName} DOWN.`);
                const baselineY = readY();
                if (fallback) {
                    const pitch = elevatorPlayer().getPitch();
                    if (!Number.isFinite(pitch) || Math.abs(pitch - 90) > 1)
                        throw new Error("Elevator click aim is not vertical; no click sent.");
                }
                const holdTicks = fallback ? ELEVATOR_CLICK_HOLD_TICKS :
                    ELEVATOR_JUMP_HOLD_TICKS + (attempt - 1) * ELEVATOR_JUMP_HOLD_INCREMENT_TICKS;
                let changed = false;
                const changedY = (stage) => {
                    const y = readY();
                    if (Math.abs(y - baselineY) <= 0.001) return false;
                    pulse(false);
                    trace(
                        "DEBUG",
                        `Y CHANGED during ${stage}: baseline=${baselineY.toFixed(6)}, actual=${y.toFixed(6)}, delta=${(y - baselineY).toFixed(6)}; hold requested/completed=${holdTicks}/${held}; releasing ${controlName} and verifying target floor`,
                    );
                    return true;
                };
                levelShiftStage = `elevator attempt ${attempt}: direct ${controlName} DOWN`;
                trace(
                    "DEBUG",
                    `TRY ${attempt}/6: ${controlName} DOWN for up to ${holdTicks} ticks; baselineY=${baselineY.toFixed(6)}`,
                );
                pulse(true);
                if (!fallback) primaryPulses++;
                try {
                    for (let tick = 0; tick < holdTicks; tick++) {
                        elevatorTick();
                        held++;
                        trace("DEBUG", `HOLD tick ${held}/${holdTicks}`);
                        if (changedY("hold tick " + held)) {
                            changed = true;
                            break;
                        }
                        if (!heldKeys.has(controlKey)) break; // Pause must not replay either elevator pulse.
                    }
                } finally {
                    pulse(false);
                    trace("DEBUG", `${controlName} UP after ${held} completed ticks`);
                }
                if (arrived()) return;
                // Stop on any Y change and verify the expected adjacent floor in either direction.
                for (let tick = 1; tick <= ELEVATOR_WAIT_TICKS; tick++) {
                    levelShiftStage = `elevator attempt ${attempt}: response ${tick}/${ELEVATOR_WAIT_TICKS}`;
                    elevatorTick();
                    trace("DEBUG", "RESPONSE tick: checking Y change and expected next floor");
                    if (!changed) changed = changedY("response tick " + tick);
                    if (arrived()) return;
                    if (!centered())
                        throw new FatalRunError(
                            "Left elevator X/Z while waiting for arrival; refusing another jump.",
                        );
                }
                if (Math.abs(readY() - sourceY) > ELEVATOR_Y_TOLERANCE)
                    throw new FatalRunError(
                        `Elevator settled at unexpected Y=${readY()}; expected ${targetY}. No further jumps.`,
                    );
                throw new Error(
                    `${descending ? "Descent" : "Jump"} did not reach Y=${targetY}; anyYChange=${changed}, requested/completed hold=${holdTicks}/${held}`,
                );
            } catch (error) {
                pulse(false);
                trace("INFO", `FAILED attempt ${attempt}/6: ${error}; completed hold=${held}`);
                if (isRunInterruption(error)) throw error;
                if (attempt === ELEVATOR_MAX_ATTEMPTS)
                    throw new FatalRunError(
                        `Elevator failed after six attempts, including click fallback after two primary pulses: ${error}`,
                    );
                trace("INFO", `RETRY ${attempt}/5 queued; ${primaryPulses >= ELEVATOR_PRIMARY_ATTEMPTS ? "using click fallback" : "trying primary control again"}`);
            }
        }
    } finally {
        try {
            pulse(false);
            releaseInputs();
            if (fallbackAim !== null) {
                const player = routePlayer(Player.getPlayer());
                if (player !== null && player.getHealth() > 0) player.lookAt(fallbackAim[0], fallbackAim[1]);
            }
        } finally {
            elevatorTargetY = null;
            trace("DEBUG", "Elevator cleanup complete");
        }
    }
}

/**
 * Retry a transition phase up to six times; reset/fatal failures escape immediately.
 */
function retryLevelShiftStep(label, action, sourceY, targetY) {
    for (let attempt = 1; attempt <= 6; attempt++) {
        levelShiftStage = label + " attempt " + attempt + "/6";
        logLevelShift("DEBUG", "BEGIN step: " + label, sourceY, targetY);
        try {
            action();
            logLevelShift("DEBUG", "DONE step: " + label, sourceY, targetY);
            return;
        } catch (error) {
            releaseInputs();
            logLevelShift("INFO", "FAILED step: " + error, sourceY, targetY);
            if (isRunInterruption(error)) throw error;
            if (attempt === 6)
                throw new FatalRunError(
                    label + " failed after initial attempt and five retries: " + error,
                );
            logLevelShift("INFO", "RETRY " + attempt + "/5: " + label, sourceY, targetY);
            waitTicks(10);
        }
    }
}

/**
 * Approach, elevate, refill and enter the next row as separate retry phases. After confirmed
 * arrival, later failures never repeat the jump.
 */
function moveToNextFloor(targetY) {
    const sourceY = currentY;
    if (!isFarmFloor(targetY)) throw new FatalRunError("Next floor is outside the configured farm.");
    const arrivingPlayer = routePlayer(Player.getPlayer());
    if (arrivingPlayer != null && Math.abs(arrivingPlayer.getY() - targetY) <= ELEVATOR_Y_TOLERANCE)
        currentY = targetY; // Accept an explicitly requested, already completed arrival before strict checks.
    const savedWorkingRow = workingRow;
    workingRow = false;
    levelShiftActive = true;
    try {
        if (Math.abs(elevatorPlayer().getY() - targetY) > ELEVATOR_Y_TOLERANCE) {
            retryLevelShiftStep(
                "travel to elevator",
                () => walkTo(lodestoneX, lodeStoneZ),
                sourceY,
                targetY,
            );
            takeElevator(targetY);
        } else {
            currentY = targetY;
            logLevelShift("INFO", "Already at target floor; skip jump", sourceY, targetY);
        }
        // Retry these individually: never repeat an elevator jump after arrival.
        let report;
        const stock = readSupplyStock(Player.openInventory()), capacity = readToolCapacity(Player.openInventory());
        const targets = floorStockTargets();
        if (Object.keys(stock).some((kind) => (kind === "axes" || kind === "leafTools" ? capacity[kind] : stock[kind]) < targets[kind]))
            retryLevelShiftStep("refill after arrival", () => { report = refillSapling(); }, sourceY, targetY);
        ensureMinimumSuppliesAtElevator(report);
        dir = 0;
        retryLevelShiftStep("enter next floor", () => walkTo(firstRowX, zNorth), sourceY, targetY);
        checkFarmFloor();
        logLevelShift(
            "INFO",
            "NEXT FLOOR READY: returning to farmMain to start harvesting",
            sourceY,
            targetY,
        );
    } finally {
        levelShiftActive = false;
        workingRow = savedWorkingRow;
    }
}

// ============================================================================
// 15. Startup, full-farm loop and shared ownership lifecycle
// ============================================================================

/**
 * Validate the start, initialize all per-run state and choose supplies/tools before harvesting.
 */
function start() {
    let x = Math.floor(p.getX());
    let z = Math.floor(p.getZ());
    currentY = Math.floor(p.getY());
    checkFarmFloor();
    // A pane-edge center can floor to the adjacent block. Resolve only that outer
    // harvest margin, then physically center before the normal plan/row detection.
    if (p.getX() >= firstRowX - FARM_BOUNDARY_PADDING && p.getX() <= xEast + 1 + FARM_BOUNDARY_PADDING &&
        p.getZ() >= zNorth - FARM_BOUNDARY_PADDING && p.getZ() <= zSouth + 1 + FARM_BOUNDARY_PADDING) {
        x = Math.max(firstRowX, Math.min(xEast, x));
        z = Math.max(zNorth, Math.min(zSouth, z));
    }
    const atEntry = x === xWest && z === zNorth;
    if (!atEntry && (!isRowX(x) || !(isTreeZ(z) || z === zNorth || z === zSouth))) {
        throw new Error("Start at the northwest entry, a tree spot, or either end of a farm row.");
    }
    if (!["saplings", "leaf_blocks", "logs"].includes(LEAF_GOAL)) {
        throw new Error("LEAF_GOAL must be saplings, leaf_blocks, or logs.");
    }
    dir = z === zNorth ? 0 : z === zSouth ? 1 : Math.floor((p.getYaw() + 450) / 180) % 2;
    startTime = Date.now();
    plantedSapling = 0;
    plantedTreeSpots.clear();
    completedTreeSpots = 0;
    completedTreeSpotKeys.clear();
    inv = Player.openInventory();
    const initialInventory = readInventorySnapshot(inv);
    sessionLogs = 0;
    previousLogCount = initialInventory.logs;
    sessionSaplings = 0;
    previousSaplingCount = initialInventory.saplings;
    sessionLeaves = 0;
    previousLeafCount = initialInventory.leaves;
    if (x !== Math.floor(p.getX()) || z !== Math.floor(p.getZ()))
        walkToTreeCenter(x, z, ROW_START_CENTER_TOLERANCE);
    initializeCompletionPlan(z);
    refillingSaplings = false;
    inventoryWasFull = initialInventory.freeSlots === 0;
    inventoryDropTrip = null;
    clearedSupplyRows.clear();
    toolBudgetFloors.clear();
    floorChestIndex.clear();
    regrownTreeWork.clear();
    returningToRowEntry = false;
    // Supply checks belong inside the row boundary, so even an empty startup kit can resupply.
    log("INFO", `Run started at ${location()}. Leaf goal: ${LEAF_GOAL}.`);
    if (atEntry) walkTo(firstRowX, zNorth);
    farmMain();
}

/**
 * Harvest upward from the selected floor and retain final statistics and /logout.
 */
function farmMain() {
    const topY = firstLevel + (farmNumberLevel - 1) * levelSpace;
    while (true) {
        currentY = Math.floor(p.getY());
        checkFarmFloor();
        log("INFO", `Starting floor Y=${currentY}.`);
        levelShiftStage = "harvesting floor";
        logLevelShift(
            "DEBUG",
            "Starting farmLevel; next transition starts only after it returns",
            currentY,
            currentY + levelSpace,
        );
        farmLevel(Math.floor(p.getX()));
        levelShiftStage = "floor complete: top-floor decision";
        logLevelShift(
            "DEBUG",
            `farmLevel returned; topY=${topY}; isFinalFloor=${currentY === topY}`,
            currentY,
            currentY + levelSpace,
        );
        if (currentY === topY) {
            log(
                "DEBUG",
                `Level-shift decision: currentY=${currentY} equals topY=${topY}; final-floor completion selects logout instead of another jump.`,
            );
            break;
        }
        log("INFO", `Returning to the lodestone for floor Y=${currentY + levelSpace}.`);
        moveToNextFloor(currentY + levelSpace);
    }
    const seconds = Math.floor((Date.now() - startTime) / 1000);
    log(
        "INFO",
        `Farm complete after ${seconds}s. Planted ${plantedSapling} saplings. ${sessionCollectionSummary()}. Logging out.`,
    );
    releaseInputs();
    flushDiscord();
    levelShiftStage = "final-floor logout";
    log(
        "DEBUG",
        `Sending /logout after final-floor completion: currentY=${currentY}, measuredY=${p.getY()}, topY=${topY}.`,
    );
    Chat.say("/logout");
}

/**
 * Claim the shared Oak-family lock atomically, preserving live owners and clearing stale ones.
 * Check known live contexts before replacing legacy Boolean flags.
 */
function claimRunLock(lock, owner) {
    const registry = GlobalVars.getRaw();
    while (true) {
        const previous = registry.putIfAbsent(lock, owner);
        if (previous == null) return true;
        let live;
        if (typeof previous.getMainThread === "function") {
            const thread = previous.getMainThread();
            live = thread != null && thread.isAlive();
        } else {
            // Older versions stored only a Boolean. Check their actual script contexts before replacing it.
            const file = owner.getFile();
            live = Array.from(JsMacros.getOpenContexts()).some((other) => {
                if (other.equals(owner)) return false;
                const thread = other.getMainThread();
                const otherFile = other.getFile();
                const oakVersion =
                    otherFile != null &&
                    [
                        "tree-farm-v6.9.js",
                        "tree-farm-v6.8.js",
                        "tree-farm-v6.7.js",
                        "tree-farm-v6.6.js",
                        "tree-farm-v6.5.js",
                        "tree-farm-v6.4.js",
                        "oak-v10.js",
                        "spruce-oak-combo-v1.2.js",
                        "spruce-oak-combo-v1.1.js",
                        "spruce-oak-combo-v1.js",
                        "oak-gaia-v6.3.js",
                        "oak-gaia-v6.2.js",
                        "oak-gaia-v6.1.js",
                        "oak-gaia-v6.0.js",
                        "oak-gaia-v5.1.js",
                        "oak-gaia-v5.js",
                        "oak-gaia-v4.js",
                        "oak-gaia-v3.js",
                        "oak-gaia-v2.js",
                        "oak-v5.5.js",
                        "oak-v5.4.js",
                        "oak-v5.3.js",
                        "oak-v5.2.js",
                        "oak-v5.1.js",
                        "oak-v5.js",
                    ].includes(String(otherFile.getName()).toLowerCase());
                return (
                    ((file != null && file.equals(otherFile)) || oakVersion) &&
                    thread != null &&
                    thread.isAlive()
                );
            });
        }
        if (live) return false;
        if (registry.replace(lock, previous, owner)) {
            log(
                "INFO",
                "Cleared a stale running flag from a stopped instance. Starting a new run.",
            );
            return true;
        }
    }
}

/**
 * Coordinate ownership, resume/reset and the full run. Record terminal failures, attempt
 * every input/screen/ownership cleanup, then emit one terminal ERROR and optional mention.
 * Success and explicit reset finish with unpinged INFO; retries never reach this reporter.
 */
function run() {
    log(
        "INFO",
        "Starting " +
            VERSION +
            ": minimum log level=" +
            MIN_LOG_LEVEL +
            ". Shared Gaia V6.3 behavior; route diagnostics use internal axes.",
    );
    const lock = "oakGaiaV2Running";
    log(
        "INFO",
        `Farm=${farm.id}; tree=${TREE_TYPE}; goal=${LEAF_GOAL}; world elevator CENTER X=${toWorldPoint(lodestoneX + 0.5, lodeStoneZ + 0.5)[0]}, Z=${toWorldPoint(lodestoneX + 0.5, lodeStoneZ + 0.5)[1]}; bottom feet Y=${firstLevel}; next-floor rise=${levelSpace}.`,
    );
    const owner = context.getCtx();
    if (!claimRunLock(lock, owner)) {
        const active = GlobalVars.getRaw().get(lock);
        const sameProfile =
            active != null &&
            typeof active.getFile === "function" &&
            owner.getFile() != null &&
            owner.getFile().equals(active.getFile()) &&
            String(GlobalVars.getRaw().get(lock + ".profile")) === RUN_PROFILE;
        if (!sameProfile) {
            log(
                "INFO",
                "Another tree farm or configuration is active. Stop it in JsMacros before switching farms, goals, tree types or log levels.",
            );
        } else if (KeyBind.getPressedKeys().contains(RESET_KEY)) {
            GlobalVars.putBoolean(CONTROL_STATE + ".reset", true);
        } else if (GlobalVars.getBoolean(CONTROL_STATE + ".paused")) {
            GlobalVars.putBoolean(CONTROL_STATE + ".resume", true);
        } else {
            log("INFO", "Already running. Hold F9 to pause; F7+F8 resets.");
        }
        flushDiscord();
        return;
    }
    GlobalVars.getRaw().put(lock + ".profile", RUN_PROFILE);
    runStopped = false;
    stopReported = false;
    clearControlFlags();
    startTime = Date.now();
    let finishReason = "complete";
    let terminalFailure = null;
    let logoutForSupplyExhaustion = false;
    // Cleanup problems also stop the run, without preventing later cleanup attempts.
    const recordFailure = (error) => {
        finishReason = "error";
        terminalFailure =
            terminalFailure === null
                ? error
                : new Error(String(terminalFailure) + "; cleanup also failed: " + error);
    };
    try {
        observeDamage();
        start();
    } catch (error) {
        if (error === restartRun) {
            finishReason = "reset";
            log(
                "INFO",
                "Pass reset. Press F8 from any valid row end or tree spot on a valid farm floor to start again.",
            );
        } else {
            logoutForSupplyExhaustion = error instanceof SupplyExhaustedError;
            recordFailure(error); // Report only after gameplay and cleanup have ended.
        }
    } finally {
        try {
            releaseInputs();
        } catch (error) {
            recordFailure(error);
        }
        try {
            closeOpenScreen();
        } catch (error) {
            recordFailure(error);
        }
        try {
            finalRunSummary(finishReason);
        } catch (_) {
            /* Summary failure must not prevent cleanup. */
        }
        // Attempt every ownership cleanup even if an earlier cleanup API failed.
        for (const action of [
            clearControlFlags,
            () => GlobalVars.getRaw().remove(lock + ".profile", RUN_PROFILE),
            () => GlobalVars.getRaw().remove(lock, owner),
        ]) {
            try {
                action();
            } catch (error) {
                recordFailure(error);
            }
        }
        runStopped = true;
        try {
            if (terminalFailure !== null) reportStoppedRun(terminalFailure);
            flushDiscord();
        } finally {
            if (logoutForSupplyExhaustion) {
                levelShiftStage = "supply-exhaustion logout";
                try {
                    Chat.say("/logout");
                } catch (error) {
                    log("INFO", "Could not send the requested supply-exhaustion logout command: " + error);
                    flushDiscord();
                }
            }
        }
    }
}

/**
 * Emit the one terminal ERROR/ping after the run ends and cleanup is attempted.
 * Completion, reset, recovery, retries and delivery failures never call this.
 */
function reportStoppedRun(error) {
    if (!runStopped || stopReported) return;
    stopReported = true;
    log("ERROR", "Run stopped during stage [" + levelShiftStage + "]: " + error + ".", true);
}

// All declarations, helpers and error classes are initialized before taking ownership.
run();
