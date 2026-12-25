/**
 * ONEVINE V1.13 — correct pickup end-cap walking cycles beside the elevator.
 * Start Melon-Salerno.js or Melon-Gaia.js; never bind this shared trunk.
 * Original farm/compactor and row pattern: Zalvvv, salernoMelonFarm.js.
 * Support source: OneTree V6.20. See README.md for exact reuse/adaptations.
 * No Node, world/block/entity/chat-history reads or automatic public messages.
 * F8 starts/resumes, held F9 pauses, F7+F8 resets the active run.
 */
if (typeof event === "undefined" || event == null || typeof event.getString !== "function")
    throw new Error("Launch Melon-Salerno.js or Melon-Gaia.js instead of the OneVine engine.");
const farm = JSON.parse(String(event.getString("coordinates")));
const MIN_LOG_LEVEL = parseLogLevel(event.getString("logLevel"));
const DISCORD_USER_ID = readDiscordParameter("discordUserId");
const DISCORD_WEBHOOK_URL = readDiscordParameter("discordWebhookUrl");
validateFarm(farm);
const VERSION = "OneVine V1.13";
const PAIRED_FLOORS = farm.layout === "paired-floors";
// Keep the OneTree formatter byte-for-byte; its species field identifies this crop.
const TREE_TYPE = "melon";
const RUN_PROFILE = JSON.stringify([farm, MIN_LOG_LEVEL, DISCORD_USER_ID, DISCORD_WEBHOOK_URL]);
const LOG_LEVELS = {
    DEBUG: MIN_LOG_LEVEL === "DEBUG",
    INFO: MIN_LOG_LEVEL === "DEBUG" || MIN_LOG_LEVEL === "INFO",
    ERROR: MIN_LOG_LEVEL !== "OFF",
};
const DISCORD = { ENABLED: true, PING: true, WEBHOOK_URL: DISCORD_WEBHOOK_URL, USER_ID: DISCORD_USER_ID };
const PAUSE_KEY = "key.keyboard.f9", RESET_KEY = "key.keyboard.f7";
const CONTROL_STATE = "oneVineV1_13." + farm.id + ".control";
const CONTROLLED_KEYS = ["forward", "back", "left", "right", "attack", "use", "sprint", "sneak", "jump"].map(key => "key." + key);
const PAUSE_SETTLE_TICKS = 25, MIN_DURABILITY = 10, lagTick = 8;
const INVENTORY_TRIP_RETRY_LIMIT = 3;
// Position-only collision recovery: keep mining one close face until movement resumes.
const HARVEST_CLOSE_AIM_TICKS = 6, HARVEST_CLOSE_PITCH = 70;
// Pair pickup weaves inside both cleared columns. Interior turns stay
// sprinting; end caps settle before bounded alignment movements.
const PICKUP_HALF_WIDTH = 0.12, PICKUP_Z_STEP = 1.5;
const PICKUP_PAIR_Z_STEP = 3.0, PICKUP_PAIR_INSET = 0.20;
const PICKUP_LANE_MARGIN = 0.30, PICKUP_TURN_RADIUS = 0.10;
const PICKUP_TURN_LOOKAHEAD = 0.45, PICKUP_REST_SPEED = 0.01;
const PICKUP_CROUCH_SETTLE_TICKS = 2;
// Use the same radius to begin braking and confirm settled waypoint arrival.
const WALK_ARRIVAL_RADIUS = 0.14;
const ELEVATOR_APPROACH_DISTANCE = 2.5;
const WALK_APPROACH_DISTANCE = 2.5, WALK_BRAKE_LOOKAHEAD_TICKS = 12;

const AXE_PRIORITY = ["netherite", "diamond", "iron", "copper", "stone", "golden", "wooden"];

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

const FOOD_RANK = new Map(FOOD_PRIORITY.map((id, index) => [id, index]));
const axeIds = AXE_PRIORITY.map(tier => "minecraft:" + tier + "_axe");
const p = Player.getPlayer();
var inv;
let currentY, startTime, previousHealth, previousAbsorption;
let inventoryWasFull = false, previousMelonCount, sessionMelons = 0;
let completedRows = 0, rowPlan = [], rowIndex = 0;
const heldKeys = new Set();
const restartRun = new Error("Restart requested");
const discordQueue = [];
let discordClient = null, discordFuture = null, discordBatch = null, sendAfter = 0;
let discordFailed = false, runStopped = false, stopReported = false;
let levelShiftStage = "startup";
let depotPhase = false;
let elevatorTargetY = null, workingRow = false;
let completedRowsOnFloor = 0, plannedRowsTotal = 0;
let manualUnloadInProgress = false;
let pairedStartSquare = null;
let pickupState = null;
const clearedHarvestRows = new Set();
const lodestoneX = PAIRED_FLOORS ? farm.elevator.x : NaN;
const lodeStoneZ = PAIRED_FLOORS ? farm.elevator.z : NaN;
const ELEVATOR_XZ_TOLERANCE = 0.2, ELEVATOR_Y_TOLERANCE = 0.3;
const ELEVATOR_SETTLE_MS = 500, ELEVATOR_WAIT_TICKS = 60;
const ELEVATOR_MAX_ATTEMPTS = 6, ELEVATOR_PRIMARY_ATTEMPTS = 2;
const ELEVATOR_CLICK_HOLD_TICKS = 1, ELEVATOR_JUMP_HOLD_TICKS = 1;
const ELEVATOR_JUMP_HOLD_INCREMENT_TICKS = 1;
class FatalRunError extends Error {}
class SupplyNeededError extends Error {
    constructor(kind, message) { super(message); this.kind = kind; }
}

// OneTree V6.20 support routines, copied without body changes.
function readDiscordParameter(name) {
    const value = event.getString(name);
    if (value == null || String(value).trim() === "") throw new Error(name + " is required.");
    return String(value).trim();
}

function parseLogLevel(value) {
    const level = String(value).trim().toUpperCase();
    if (!["DEBUG", "INFO", "ERROR", "OFF"].includes(level))
        throw new Error("logLevel must be DEBUG, INFO, ERROR, or OFF.");
    return level;
}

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

function discordFailure(message) {
    discordFailed = true;
    discordQueue.length = 0;
    log("INFO", "Discord delivery: " + message);
}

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

function flushDiscord() {
    // The run calls this only after releasing its controlled inputs.
    for (let n = 0; n < 220 && !discordFailed && (discordFuture || discordQueue.length); n++) {
        pumpDiscord();
        if (discordFuture || discordQueue.length) Client.waitTick(1);
    }
    if (!discordFailed && (discordFuture || discordQueue.length))
        discordFailure("Timed out with diagnostics still queued.");
}

function releaseInputs() {
    for (const key of CONTROLLED_KEYS) {
        setKey(key, false);
    }
}

function closeOpenScreen() {
    const screen = Hud.getOpenScreen();
    if (screen != null) screen.close();
}

function clearControlFlags() {
    GlobalVars.putBoolean(CONTROL_STATE + ".paused", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".reset", false);
}

function isRunInterruption(error) {
    return error === restartRun || error instanceof FatalRunError;
}

function checkReset() {
    if (GlobalVars.getBoolean(CONTROL_STATE + ".reset")) {
        throw restartRun;
    }
}

function pausedTick() {
    checkReset();
    observeRunState();
    pumpDiscord();
    Client.waitTick();
}

function itemId(stack) {
    return String(stack.getItemID());
}

function carriedSlots(inventory, includeOffhand = true) {
    return Array.from(
        inventory.getSlots(
            ...(includeOffhand ? ["main", "hotbar", "offhand"] : ["main", "hotbar"]),
        ),
    );
}

function countCarriedItems(inventory, matches) {
    return carriedSlots(inventory).reduce((total, slot) => {
        const stack = inventory.getSlot(slot);
        return total + (matches(itemId(stack)) ? stack.getCount() : 0);
    }, 0);
}

function freeInventorySlots(inventory) {
    return carriedSlots(inventory, false).filter((slot) => inventory.getSlot(slot).getCount() === 0)
        .length;
}

function formatRemainingTime(ms) {
    if (!Number.isFinite(ms)) return "estimating";
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m ${seconds % 60}s`;
}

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

function usableTool(stack, ids) {
    return ids.includes(itemId(stack)) && stack.getMaxDamage() - stack.getDamage() > MIN_DURABILITY;
}

function reportStoppedRun(error) {
    if (!runStopped || stopReported) return;
    stopReported = true;
    log("ERROR", "Run stopped during stage [" + levelShiftStage + "]: " + error + ".", true);
}

// Melon geometry, safety and inventory adapters.
function validateFarm(c) {
    if (!c || !/^[a-z][a-z0-9-]*$/.test(c.id)) throw new Error("Farm needs a lowercase id.");
    if (c.layout === "paired-floors") return validatePairedFarm(c);
    if (c.layout != null) throw new Error("Unknown farm layout.");
    for (const key of ["xEast", "xWest", "zNorth", "zSouth", "rowOffset", "rowPeriod", "plotsPerCompact"])
        if (!Number.isInteger(c[key])) throw new Error("Farm " + key + " must be an integer.");
    if (c.xWest > c.xEast || c.zNorth >= c.zSouth || c.rowPeriod !== 9 || c.plotsPerCompact <= 0)
        throw new Error("Invalid farm bounds, row period or compaction interval.");
    for (const key of ["compactorStand", "compactorChest", "compactorFurnace"])
        if (!c[key] || !Number.isInteger(c[key].x) || !Number.isInteger(c[key].z))
            throw new Error("Farm " + key + " needs integer block x/z.");
    if (c.compactorStand.x < c.xWest || c.compactorStand.x > c.xEast || c.compactorStand.z < c.zSouth + 1)
        throw new Error("Compactor stand must connect to the south walkway.");
    for (const key of ["compactorChest", "compactorFurnace"])
        if (Math.hypot(c[key].x - c.compactorStand.x, c[key].z - c.compactorStand.z) > 4)
            throw new Error("Compactor targets must be reachable from its stand.");
}

function mod(value, divisor) { return ((value % divisor) + divisor) % divisor; }

function validStartRow(x) {
    if (PAIRED_FLOORS) return x >= farm.firstRow && x <= farm.lastRow &&
        [0, 1].includes(mod(x - farm.firstRow, farm.rowPairSpacing));
    return x >= farm.xWest && x <= farm.xEast &&
        [1, 5].includes(mod(x + farm.rowOffset, farm.rowPeriod));
}

// Reproduce the original x++ / south x+=2 / water x++ pattern.
function buildRowPlan(startX, firstNorth = true, pairedPickup = false) {
    if (!validStartRow(startX)) throw new Error(PAIRED_FLOORS
        ? "Start outside a valid harvest lane, not a stem or glass strip."
        : "Start east of a stem row on a valid northbound melon lane.");
    const rows = [];
    if (PAIRED_FLOORS) {
        if (pairedPickup) {
            const firstPair = farm.firstRow + Math.floor((startX - farm.firstRow) / farm.rowPairSpacing) * farm.rowPairSpacing;
            let north = firstNorth;
            for (let pair = firstPair; pair <= farm.lastRow; pair += farm.rowPairSpacing) {
                const first = pair === firstPair ? startX : pair;
                const second = first === pair ? pair + 1 : pair;
                rows.push({ x: first, north }, { x: second, north: !north });
                // Harvest out/back, then pickup travels out across both cleared
                // columns. The next pair starts inward from that sweep's exit.
                north = !north;
            }
            return rows;
        }
        let north = firstNorth;
        for (let x = farm.firstRow; x <= farm.lastRow; x++) {
            if (x < startX || !validStartRow(x)) continue;
            rows.push({ x, north });
            north = !north;
        }
        return rows;
    }
    let north = true;
    for (let x = startX; x <= farm.xEast; x++) {
        if (mod(x + farm.rowOffset, farm.rowPeriod) === 0) x++;
        if (x > farm.xEast) break;
        rows.push({ x, north });
        if (!north) x += 2;
        north = !north;
    }
    return rows;
}

function location() {
    const player = Player.getPlayer();
    return player == null ? "player unavailable" :
        `X=${player.getX().toFixed(2)} Y=${player.getY().toFixed(2)} Z=${player.getZ().toFixed(2)}`;
}

// OneTree's meal routine defers Shift/use near a configured elevator.
function onElevatorFootprint() {
    return PAIRED_FLOORS && Math.abs(p.getX() - (lodestoneX + 0.5)) <= 0.7 &&
        Math.abs(p.getZ() - (lodeStoneZ + 0.5)) <= 0.7;
}

function onAllowedRoute(x, z, margin = 0.35) {
    if (PAIRED_FLOORS) return pairedAllowedRoute(x, z, margin);
    const inside = x >= farm.xWest + 0.5 - margin && x <= farm.xEast + 0.5 + margin &&
        z >= farm.zNorth + 0.5 - margin && z <= farm.zSouth + 1.5 + margin;
    const corridor = depotPhase && Math.abs(x - (farm.compactorStand.x + 0.5)) <= margin &&
        z >= farm.zSouth + 1.5 - margin && z <= farm.compactorStand.z + 0.5 + margin;
    return inside || corridor;
}

function checkFarmPosition(player = Player.getPlayer()) {
    if (player == null) throw new FatalRunError("Player is unavailable");
    // This is an explicit human handoff with every script input released. Permit
    // manual travel to unload; pauseRun still requires return to its saved XYZ.
    // observeDamage continues to check health/death/disconnect during the handoff.
    if (manualUnloadInProgress && GlobalVars.getBoolean(CONTROL_STATE + ".paused")) return;
    if (PAIRED_FLOORS && elevatorTargetY !== null) {
        const y = player.getY();
        if (Math.abs(player.getX() - (lodestoneX + 0.5)) > ELEVATOR_XZ_TOLERANCE ||
            Math.abs(player.getZ() - (lodeStoneZ + 0.5)) > ELEVATOR_XZ_TOLERANCE ||
            y < Math.min(currentY, elevatorTargetY) - ELEVATOR_Y_TOLERANCE ||
            y > Math.max(currentY, elevatorTargetY) + ELEVATOR_Y_TOLERANCE)
            throw new FatalRunError("Outside the requested centered elevator transfer at " + location());
        return;
    }
    if (Number.isFinite(currentY) && Math.abs(player.getY() - currentY) > 0.6)
        throw new FatalRunError("Unexpected feet height at " + location());
    if (!onAllowedRoute(player.getX(), player.getZ()))
        throw new FatalRunError("Outside the farm/depot route at " + location());
}

function setKey(key, down) {
    if (down) checkFarmPosition();
    if (down && key === "key.sneak" && elevatorTargetY === null && onElevatorFootprint()) return;
    if (down === heldKeys.has(key)) return;
    if (down) heldKeys.add(key); else heldKeys.delete(key);
    KeyBind.keyBind(key, down);
}

function observeDamage() {
    const player = Player.getPlayer();
    if (player == null) throw new FatalRunError("Player is unavailable");
    const health = player.getHealth();
    const absorption = typeof player.getAbsorptionHealth === "function" ? player.getAbsorptionHealth() : 0;
    if (previousHealth !== undefined && (health < previousHealth || absorption < previousAbsorption))
        log("INFO", `Damage/absorption loss at ${location()}; health=${health}, absorption=${absorption}.`);
    previousHealth = health;
    previousAbsorption = absorption;
    if (health <= 0) throw new FatalRunError("Player died");
    checkFarmPosition(player);
}

function countMelons(inventory) {
    let total = countCarriedItems(inventory, id => id === "minecraft:melon");
    // As in OneTree's supply scans: chest wrappers may omit the offhand slot.
    if (Array.from(inventory.getSlots("offhand")).length === 0) {
        const player = Player.getPlayer();
        if (player != null && typeof player.getOffHand === "function") {
            const stack = player.getOffHand();
            if (itemId(stack) === "minecraft:melon") total += stack.getCount();
        }
    }
    return total;
}

function observeInventory() {
    if (previousMelonCount === undefined) return;
    const inventory = Player.openInventory();
    const total = countMelons(inventory);
    sessionMelons += Math.max(0, total - previousMelonCount);
    previousMelonCount = total;
    if (freeInventorySlots(inventory) === 0) inventoryWasFull = true;
}

function observeRunState() { observeDamage(); observeInventory(); }

function waitTicks(count = 1) {
    for (let i = 0; i < count; i++) {
        checkReset();
        if (KeyBind.getPressedKeys().contains(PAUSE_KEY)) pauseRun();
        observeRunState();
        if (heldKeys.has("key.attack")) maintainAttackTool();
        pumpDiscord();
        Client.waitTick();
        observeRunState();
    }
}

function pauseRun() {
    const savedKeys = Array.from(heldKeys);
    const savedSlot = Player.openInventory().getSelectedHotbarSlotIndex();
    const yaw = p.getYaw(), pitch = p.getPitch();
    const type = String(Player.openInventory().getType());
    const reopenChest = ["3 Row Chest", "6 Row Chest"].includes(type);
    releaseInputs();
    closeOpenScreen();
    GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".paused", true);
    for (let tick = 0; tick < PAUSE_SETTLE_TICKS; tick++) pausedTick();
    const anchor = [p.getX(), p.getY(), p.getZ()];
    log("INFO", `Paused at ${location()}. Release F9 and press F8 to resume; F7+F8 resets.`);
    while (true) {
        pausedTick();
        if (!GlobalVars.getBoolean(CONTROL_STATE + ".resume") || KeyBind.getPressedKeys().contains(PAUSE_KEY)) continue;
        const validY = Math.abs(p.getY() - anchor[1]) <= 0.3 ||
            (elevatorTargetY !== null && Math.abs(p.getY() - elevatorTargetY) <= 0.3);
        if (Math.hypot(p.getX() - anchor[0], p.getZ() - anchor[2]) > 0.3 || !validY) {
            GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
            log("INFO", "Return to the paused position, then press F8 again.");
            continue;
        }
        break;
    }
    releaseInputs();
    Player.openInventory().setSelectedHotbarSlotIndex(savedSlot);
    p.lookAt(yaw, pitch);
    if (reopenChest) openCompactorChest();
    for (const key of savedKeys) {
        if (elevatorTargetY !== null && ["key.jump", "key.sneak", "key.use", "key.attack"].includes(key)) continue;
        setKey(key, true);
    }
    GlobalVars.putBoolean(CONTROL_STATE + ".paused", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
    log("INFO", "Resuming in place at " + location());
}

function usableMelonAxe(stack) {
    return usableTool(stack, axeIds) && stack.getCount() > 0 && stack.getEnchantment("Silk Touch") != null;
}

function selectAttackTool() {
    inv = Player.openInventory();
    if (Hud.getOpenScreen() != null) throw new Error("Close the menu before selecting a harvest axe.");
    // OneTree's material preference, stable first-slot ties and hotbar slot 1.
    const slots = Array.from(inv.getSlots("hotbar", "main", "offhand"));
    const candidates = slots.filter(slot => usableMelonAxe(inv.getSlot(slot)));
    candidates.sort((a, b) => axeIds.indexOf(itemId(inv.getSlot(a))) - axeIds.indexOf(itemId(inv.getSlot(b))));
    const slot = candidates[0];
    if (slot === undefined) throw new SupplyNeededError("axes", "No Silk Touch axe above 10 durability. Bring a replacement.");
    if (slot !== 36) inv.swapHotbar(slot, 0);
    inv.setSelectedHotbarSlotIndex(0);
    let ready = false;
    for (let tick = 0; tick < 10; tick++) {
        inv = Player.openInventory();
        if (inv.getSelectedHotbarSlotIndex() === 0 && usableMelonAxe(inv.getSlot(36))) { ready = true; break; }
        waitTicks();
    }
    if (!ready) throw new Error("Harvest axe swap/selection was not confirmed.");
    log("DEBUG", () => "Selected " + itemId(inv.getSlot(36)) + " for melons.");
}

function maintainAttackTool() {
    inv = Player.openInventory();
    if (inv.getSelectedHotbarSlotIndex() === 0 && usableMelonAxe(inv.getSlot(36))) return;
    setKey("key.attack", false);
    // Stop movement while replacing or reporting an exhausted axe.
    const moving = heldKeys.has("key.forward"), sprinting = heldKeys.has("key.sprint");
    setKey("key.forward", false); setKey("key.sprint", false);
    log("DEBUG", "Replacing worn or unselected harvest axe.");
    selectAttackTool();
    setKey("key.attack", true);
    if (sprinting) setKey("key.sprint", true);
    if (moving) setKey("key.forward", true);
}

function equipStick() {
    inv = Player.openInventory();
    if (Hud.getOpenScreen() != null) throw new Error("Compactor stick requires the player inventory map.");
    const slot = carriedSlots(inv).find(slot => itemId(inv.getSlot(slot)) === "minecraft:stick" && inv.getSlot(slot).getCount() > 0);
    if (slot === undefined) throw new SupplyNeededError("stick", "Bring a stick for the compactor.");
    if (slot !== 37) inv.swapHotbar(slot, 1);
    inv.setSelectedHotbarSlotIndex(1);
    for (let tick = 0; tick < 10; tick++) {
        inv = Player.openInventory();
        if (itemId(inv.getSlot(37)) === "minecraft:stick" && inv.getSelectedHotbarSlotIndex() === 1) return;
        waitTicks();
    }
    throw new Error("Compactor stick selection was not confirmed.");
}

function maintainFood() {
    if (p.getFoodLevel() >= 16) return;
    // Exact OneTree meal function: stationary, unchanged aim, below 16 trigger/target.
    eat();
    selectAttackTool();
}

function aimAtBlock(block) {
    p.lookAt(block.x + 0.5, (block.y === undefined ? currentY : block.y) + 0.5, block.z + 0.5);
}

// A coarse walking pulse can repeatedly cross the arrival circle. Change its
// heading within the original cleared corridor, then remeasure before moving.
function elevatorApproachCorrection(tx, tz, step, contains) {
    const x = p.getX(), z = p.getZ(), distance = Math.hypot(tx - x, tz - z);
    if (!Number.isFinite(step) || step <= 0 || distance <= WALK_ARRIVAL_RADIUS) return null;
    const ux = (tx - x) / distance, uz = (tz - z) / distance;
    let best = null, bestRemaining = distance - 0.015;
    for (let degrees = 15; degrees <= 180; degrees += 15) {
        for (const side of [-1, 1]) {
            const angle = side * degrees * Math.PI / 180;
            const dx = (ux * Math.cos(angle) - uz * Math.sin(angle)) * step;
            const dz = (ux * Math.sin(angle) + uz * Math.cos(angle)) * step;
            const qx = x + dx, qz = z + dz;
            const remaining = Math.hypot(tx - qx, tz - qz);
            if (remaining <= WALK_ARRIVAL_RADIUS || remaining > 1.0) continue;
            const ex = qx + (tx - qx) * step / remaining;
            const ez = qz + (tz - qz) * step / remaining;
            const predicted = Math.hypot(tx - ex, tz - ez);
            if (predicted >= bestRemaining || !contains(qx, qz) || !contains(ex, ez)) continue;
            best = { x: qx, z: qz }; bestRemaining = predicted;
        }
    }
    return best;
}

// Crouch is deliberately unavailable on the elevator. Brake before entering
// that footprint, then use separate walking ticks with measured rest between.
function alignElevatorApproach(tx, tz, checkRoutePosition, contains) {
    return alignWalkingApproach(tx, tz, checkRoutePosition, contains, false);
}

// Ordinary arrivals use the same measured pulses, with stationary crouch
// preparation off the elevator. Never carry cruise movement into a final tap.
function alignWalkingApproach(tx, tz, checkRoutePosition, contains, allowCrouch = true) {
    const label = allowCrouch ? "Movement" : "Elevator approach";
    log("DEBUG", allowCrouch ? "Braking before cleared-route alignment; measuring rest between steps." :
        "Braking before the elevator approach; no crouch or sprint during alignment.");
    let closest = Infinity, stale = 0;
    let pulseOrigin = null, measuredStep = 0, correctedLastPulse = false;
    for (let attempt = 0; attempt < 160; attempt++) {
        releaseInputs();
        let quietTicks = 0;
        for (let tick = 0; tick < (allowCrouch ? 60 : 40); tick++) {
            const beforeX = p.getX(), beforeZ = p.getZ();
            waitTicks(); checkRoutePosition();
            const step = Math.hypot(p.getX() - beforeX, p.getZ() - beforeZ);
            quietTicks = step <= PICKUP_REST_SPEED ? quietTicks + 1 : 0;
            if (quietTicks >= 3) break;
        }
        if (quietTicks < 3) throw new Error(allowCrouch ? "Movement did not settle." : "Elevator approach movement did not settle.");
        if (pulseOrigin !== null) {
            measuredStep = Math.hypot(p.getX() - pulseOrigin.x, p.getZ() - pulseOrigin.z);
            pulseOrigin = null;
        }
        if (p.getFoodLevel() < 16 && !onElevatorFootprint()) maintainFood();
        if (Hud.getOpenScreen() != null) throw new Error("Unexpected screen during " + label.toLowerCase() + ".");
        const distance = Math.hypot(tx - p.getX(), tz - p.getZ());
        if (distance <= WALK_ARRIVAL_RADIUS) {
            for (let tick = 0; tick < 6; tick++) { waitTicks(); checkRoutePosition(); }
            if (Math.hypot(tx - p.getX(), tz - p.getZ()) <= WALK_ARRIVAL_RADIUS) return;
            continue;
        }
        if (distance < closest - 0.015) { closest = distance; stale = 0; }
        else if (++stale >= 20) throw new Error(label + " stalled at " + location());
        let aim = { x: tx, z: tz };
        const correcting = measuredStep > distance + WALK_ARRIVAL_RADIUS ||
            (!correctedLastPulse && stale >= 2 && measuredStep > WALK_ARRIVAL_RADIUS);
        if (correcting) {
            aim = elevatorApproachCorrection(tx, tz, measuredStep, contains);
            if (aim === null) throw new Error(label + " cannot align within the cleared route at " + location());
            log("DEBUG", (allowCrouch ? "Movement" : "Elevator") + " alignment correction after measured walking step " + measuredStep.toFixed(3) + ".");
        }
        correctedLastPulse = correcting;
        const crouch = allowCrouch && !onElevatorFootprint();
        if (crouch) {
            setKey("key.sneak", true);
            try {
                for (let tick = 0; tick < PICKUP_CROUCH_SETTLE_TICKS; tick++) { waitTicks(); checkRoutePosition(); }
                if (Hud.getOpenScreen() != null) throw new Error("Unexpected screen during movement preparation.");
                if (p.getFoodLevel() < 16) continue;
            } catch (error) { releaseInputs(); throw error; }
        }
        p.lookAt(aim.x, p.getY() + 1.62, aim.z);
        setKey("key.sprint", false); setKey("key.sneak", crouch); setKey("key.forward", true);
        pulseOrigin = { x: p.getX(), z: p.getZ() };
        try { waitTicks(); checkRoutePosition(); }
        finally { releaseInputs(); }
    }
    throw new Error(label + " timed out.");
}

// Movement only on a specified cleared lane/end walkway. Attack is always released.
function walkTo(x, z, returningToSavedPosition = false) {
    releaseInputs();
    const tx = x + 0.5, tz = z + 0.5;
    const sx = p.getX(), sz = p.getZ();
    // Normal waypoints remain strict. A paired depot return may restore its
    // recorded position within the same margin used to validate live movement.
    if (!onAllowedRoute(tx, tz, returningToSavedPosition ? 0.35 : 0.02)) throw new FatalRunError("Movement target outside the configured route.");
    const elevatorTarget = PAIRED_FLOORS && Math.abs(tx - (lodestoneX + 0.5)) <= 0.7 &&
        Math.abs(tz - (lodeStoneZ + 0.5)) <= 0.7;
    const approachContains = (x, z) => onAllowedRoute(x, z, 0.30) &&
        pointSegmentDistance(x, z, { x: sx, z: sz }, { x: tx, z: tz }) <= 0.30;
    const checkRoutePosition = () => {
        checkFarmPosition();
        // Retain the original segment corridor, including its endpoint bounds.
        const dx = tx - sx, dz = tz - sz, length2 = dx * dx + dz * dz;
        const t = length2 === 0 ? 0 : Math.max(0, Math.min(1,
            ((p.getX() - sx) * dx + (p.getZ() - sz) * dz) / length2));
        if (Math.hypot(p.getX() - (sx + t * dx), p.getZ() - (sz + t * dz)) > 0.35)
            throw new FatalRunError("Movement displaced from the cleared route at " + location());
    };
    let stalled = 0, closest = Infinity, observedStep = 0;
    try {
        for (let tick = 0; tick < 1800; tick++) {
            checkRoutePosition();
            const distance = Math.hypot(tx - p.getX(), tz - p.getZ());
            if (elevatorTarget && distance <= ELEVATOR_APPROACH_DISTANCE) {
                alignElevatorApproach(tx, tz, checkRoutePosition, approachContains);
                return;
            }
            if (distance <= WALK_ARRIVAL_RADIUS) {
                releaseInputs();
                for (let tick = 0; tick < 6; tick++) { waitTicks(); checkRoutePosition(); }
                if (Math.hypot(tx - p.getX(), tz - p.getZ()) <= WALK_ARRIVAL_RADIUS) return;
            }
            if (!elevatorTarget && distance <= Math.max(WALK_APPROACH_DISTANCE, observedStep * WALK_BRAKE_LOOKAHEAD_TICKS)) {
                alignWalkingApproach(tx, tz, checkRoutePosition, approachContains);
                return;
            }
            if (distance < closest - 0.015) { closest = distance; stalled = 0; } else stalled++;
            if (stalled >= 100) throw new Error("Movement stalled toward " + tx + "," + tz + " at " + location());
            if (p.getFoodLevel() < 16) { maintainFood(); closest = Infinity; stalled = 0; }
            p.lookAt(tx, p.getY() + 1.62, tz);
            setKey("key.sprint", distance > 1.5);
            setKey("key.sneak", distance < 0.8);
            setKey("key.forward", true);
            const beforeX = p.getX(), beforeZ = p.getZ();
            waitTicks();
            observedStep = Math.hypot(p.getX() - beforeX, p.getZ() - beforeZ);
            if (distance < 0.8) { releaseInputs(); waitTicks(5); }
        }
        throw new Error("Movement timed out at " + location());
    } finally { releaseInputs(); }
}

function aimHarvest(row, closeRange = false) {
    if (closeRange) {
        // At a melon collision the front face is ~0.3 blocks away. The normal
        // shallow aim passes above it; 70 degrees hits its face at either eye height.
        p.lookAt(row.north ? 180 : 0, HARVEST_CLOSE_PITCH);
        return;
    }
    const dz = row.north ? -3.8 : 2.8;
    // Preserve the original block-center aim and exact north/south heading.
    p.lookAt(row.x + 0.5, currentY, p.getZ() + dz + 0.5);
    p.lookAt(row.north ? 180 : 0, p.getPitch());
}

function rowEntry(row) {
    return PAIRED_FLOORS ? (row.north ? farm.southLane : farm.northLane) :
        (row.north ? farm.zSouth + 1 : farm.zNorth);
}
function rowExit(row) {
    return PAIRED_FLOORS ? (row.north ? farm.northCrop : farm.southCrop) :
        (row.north ? farm.zNorth : farm.zSouth);
}

// Retrace only the cleared part of this lane. Southbound rows cross north->south
// on the completed preceding northbound lane, never diagonally through stems.
function depotRoute(row, index, savedX = p.getX(), savedZ = p.getZ()) {
    const route = [{ x: savedX - 0.5, z: savedZ - 0.5 }];
    if (row.north || index < completedRows) route.push({ x: row.x, z: farm.zSouth + 1 });
    else {
        const previous = rowPlan[index - 1];
        if (!previous || !previous.north) throw new FatalRunError("No cleared northbound row for depot access.");
        route.push({ x: row.x, z: farm.zNorth });
        route.push({ x: previous.x, z: farm.zNorth });
        route.push({ x: previous.x, z: farm.zSouth + 1 });
    }
    route.push({ x: farm.compactorStand.x, z: farm.zSouth + 1 });
    route.push({ x: farm.compactorStand.x, z: farm.compactorStand.z });
    return route;
}

function walkRoute(route) {
    for (const point of route) walkTo(point.x, point.z);
}

function chestType() {
    const type = String(Player.openInventory().getType());
    if (!["3 Row Chest", "6 Row Chest"].includes(type)) throw new Error("Compactor chest is not open.");
    return type;
}

function openCompactorChest() {
    releaseInputs(); closeOpenScreen();
    aimAtBlock(PAIRED_FLOORS ? farm.depot.chest : farm.compactorChest); waitTicks(lagTick);
    p.interact(); waitTicks(lagTick);
    return chestType();
}

function depositMelons() {
    const type = chestType();
    const confirmChest = () => {
        if (String(Player.openInventory().getType()) !== type) throw new Error("Compactor chest closed during deposit.");
    };
    const depositSlot = slot => {
        confirmChest();
        let inventory = Player.openInventory();
        if (itemId(inventory.getSlot(slot)) !== "minecraft:melon") return;
        // Confirm actual carried loss; partial/rejected quick moves cannot imply success.
        while (itemId(inventory.getSlot(slot)) === "minecraft:melon" && inventory.getSlot(slot).getCount() > 0) {
            const before = countMelons(inventory);
            inventory.quick(slot);
            let decreased = false;
            for (let tick = 0; tick < 10; tick++) {
                waitTicks(); confirmChest();
                inventory = Player.openInventory();
                if (countMelons(inventory) < before) { decreased = true; break; }
            }
            if (!decreased) throw new Error("No confirmed melon deposit; compactor input may be full.");
        }
    };
    for (const slot of carriedSlots(Player.openInventory())) depositSlot(slot);
    // OneTree's offhand-to-mapped-hotbar technique, adapted to melon deposits.
    let inventory = Player.openInventory();
    const player = Player.getPlayer();
    if (Array.from(inventory.getSlots("offhand")).length === 0 && player != null &&
        typeof player.getOffHand === "function" && itemId(player.getOffHand()) === "minecraft:melon") {
        const slot = Array.from(inventory.getSlots("hotbar"))[3];
        if (slot === undefined) throw new Error("No mapped hotbar slot for offhand melons.");
        inventory.swapHotbar(slot, 40); waitTicks(3); confirmChest();
        if (itemId(Player.openInventory().getSlot(slot)) !== "minecraft:melon") throw new Error("Offhand melon swap was not confirmed.");
        depositSlot(slot);
    }
    if (countMelons(Player.openInventory()) !== 0) throw new Error("Melons remain after deposit.");
    log("INFO", "Confirmed melon deposit. Food, sticks, tools and other carried items retained.");
}

function activateCompactor() {
    releaseInputs(); closeOpenScreen(); waitTicks(lagTick);
    equipStick(); aimAtBlock(PAIRED_FLOORS ? farm.depot.activation : farm.compactorFurnace); waitTicks(lagTick);
    // Original one-tick attack pulse; do not run harvest axe maintenance on this pulse.
    // Once a pulse is attempted, its server outcome is ambiguous on interruption.
    // Never toggle the factory a second time just because the acknowledgement wait failed.
    try {
        setKey("key.attack", true);
        try { pausedTick(); } finally { setKey("key.attack", false); }
        waitTicks(lagTick);
    } catch (error) {
        if (isRunInterruption(error)) throw error;
        throw new FatalRunError("Compactor pulse was attempted; stopped without repeating it: " + error);
    }
    Player.openInventory().setSelectedHotbarSlotIndex(0);
    log("INFO", "Compactor activation sent; factory output is not inspected.");
}

function compactTrip(row, index, returnToWork = true) {
    if (PAIRED_FLOORS) return pairedCompactTrip(row, index, returnToWork);
    releaseInputs();
    const route = depotRoute(row, index);
    const savedYaw = p.getYaw(), savedPitch = p.getPitch();
    depotPhase = true;
    levelShiftStage = "compactor outward route";
    walkRoute(route.slice(1));
    let phase = "deposit";
    for (let attempt = 1; ; attempt++) {
        try {
            if (phase === "deposit") {
                levelShiftStage = "compactor deposit";
                openCompactorChest();
                depositMelons();
                closeOpenScreen();
                phase = "activate";
            }
            levelShiftStage = "compactor activation";
            activateCompactor();
            break;
        } catch (error) {
            releaseInputs(); closeOpenScreen();
            if (isRunInterruption(error) || error instanceof SupplyNeededError || attempt >= INVENTORY_TRIP_RETRY_LIMIT) throw error;
            log("INFO", `Compactor ${phase} retry ${attempt}/${INVENTORY_TRIP_RETRY_LIMIT}: ${error}`);
            waitTicks(40); walkTo(farm.compactorStand.x, farm.compactorStand.z);
        }
    }
    if (freeInventorySlots(Player.openInventory()) === 0)
        throw new Error("No free cargo slots after depositing melons. Clear unrelated cargo before restarting.");
    inventoryWasFull = false;
    if (returnToWork) {
        levelShiftStage = "compactor saved-position return";
        walkRoute(route.slice(0, -1).reverse());
        p.lookAt(savedYaw, savedPitch);
        selectAttackTool();
        depotPhase = false;
    }
}

function harvestRow(row, index) {
    levelShiftStage = "harvest row " + (index + 1);
    selectAttackTool();
    maintainFood();
    aimHarvest(row);
    let bestZ = p.getZ(), stalled = 0, closeRangeAim = false;
    const target = rowExit(row) + 0.5;
    try {
        for (let tick = 0; ; tick++) {
            if (Math.abs(p.getX() - (row.x + 0.5)) > 0.30)
                throw new FatalRunError("Harvest lane drift at " + location());
            if (row.north ? p.getZ() <= target : p.getZ() >= target) break;
            if (tick >= 12000) throw new Error("Harvest row timed out.");
            if (inventoryWasFull) {
                compactTrip(row, index);
                aimHarvest(row); bestZ = p.getZ(); stalled = 0; closeRangeAim = false;
            }
            if (p.getFoodLevel() < 16) {
                maintainFood(); aimHarvest(row);
                bestZ = p.getZ(); stalled = 0; closeRangeAim = false;
            }
            if (Hud.getOpenScreen() != null) throw new Error("Unexpected screen during harvesting.");
            const nearEnd = Math.abs(p.getZ() - target) < 1.1;
            setKey("key.attack", true); setKey("key.sprint", !nearEnd);
            setKey("key.sneak", nearEnd); setKey("key.forward", true);
            waitTicks();
            if ((row.north ? bestZ - p.getZ() : p.getZ() - bestZ) > 0.02) {
                bestZ = p.getZ(); stalled = 0;
                if (closeRangeAim) {
                    // Stop the steep attack immediately after advancing, before it
                    // can keep mining the support below the newly cleared space.
                    setKey("key.attack", false);
                    aimHarvest(row); closeRangeAim = false;
                }
            } else {
                stalled++;
                if (!closeRangeAim && stalled >= HARVEST_CLOSE_AIM_TICKS) {
                    setKey("key.attack", false);
                    aimHarvest(row, true); closeRangeAim = true;
                    log("DEBUG", "No harvest advance: lowering aim to the close melon face.");
                }
                if (stalled >= 100) throw new Error("Harvest movement stalled at " + location());
            }
        }
    } finally { releaseInputs(); }
    // Brake and settle back at the original endpoint before any lateral movement.
    walkTo(row.x, rowExit(row));
}

function pickupRoute(row, partner = null) {
    if (partner !== null) {
        if (!sameHarvestPair(row, partner)) throw new FatalRunError("Pickup columns must belong to the same valid pair.");
        const startZ = (row.north ? farm.northLane : farm.southLane) + 0.5;
        const endZ = rowEntry(row) + 0.5;
        const steps = Math.max(1, Math.ceil(Math.abs(endZ - startZ) / PICKUP_PAIR_Z_STEP));
        const xs = [row.x + 0.5, partner.x + 0.5];
        const middle = (xs[0] + xs[1]) / 2;
        // Inset interior turns within each column and allow a longer sprint leg.
        // Both end caps still visit the original column centers.
        const points = [{ x: xs[0], z: startZ }, { x: xs[1], z: startZ }];
        for (let step = 1; step <= steps; step++) {
            const x = xs[step % 2 === 1 ? 0 : 1];
            points.push({ x: step === steps ? x : x + Math.sign(middle - x) * PICKUP_PAIR_INSET,
                z: startZ + (endZ - startZ) * step / steps });
        }
        points.push({ x: xs[steps % 2 === 1 ? 1 : 0], z: endZ });
        return points;
    }
    const startZ = rowExit(row) + 0.5, endZ = rowEntry(row) + 0.5;
    const steps = Math.max(1, Math.ceil(Math.abs(endZ - startZ) / PICKUP_Z_STEP));
    const points = [];
    for (let step = 1; step < steps; step++) points.push({
        x: row.x + 0.5 + (step % 2 ? PICKUP_HALF_WIDTH : -PICKUP_HALF_WIDTH),
        z: startZ + (endZ - startZ) * step / steps,
    });
    points.push({ x: row.x + 0.5, z: endZ });
    return points;
}

function checkPickupPosition(row) {
    checkFarmPosition();
    if (!pickupState || currentY !== pickupState.floorY || Math.abs(p.getY() - pickupState.floorY) > 0.6)
        throw new FatalRunError("Pickup left its saved harvest floor.");
    if (p.getX() < pickupState.minX || p.getX() > pickupState.maxX ||
        p.getZ() < farm.northLane + 0.15 || p.getZ() > farm.southLane + 0.85)
        throw new FatalRunError("Pickup left the cleared melon lane/pair at " + location());
}

function pickupCapacityCheck(row, index) {
    if (!inventoryWasFull && freeInventorySlots(Player.openInventory()) > 0) return false;
    releaseInputs();
    log("INFO", `Pickup load full in lane X=${row.x}; unloading before the saved waypoint ${pickupState.waypoint + 1}.`);
    compactTrip(row, index);
    checkPickupPosition(row);
    pickupState.speed = 0;
    setKey("key.attack", false); setKey("key.use", false);
    return true;
}

// Turn before reaching the vertex using measured per-tick movement, rather
// than carrying sprint momentum past the outer lane center.
function pickupMoveTo(target, row, index) {
    let sx = p.getX(), sz = p.getZ(), best = Math.hypot(target.x - sx, target.z - sz), stale = 0;
    setKey("key.attack", false); setKey("key.use", false); setKey("key.sneak", false);
    for (let tick = 0; tick < 400; tick++) {
        checkPickupPosition(row);
        if (pickupCapacityCheck(row, index)) { sx = p.getX(); sz = p.getZ(); best = Math.hypot(target.x - sx, target.z - sz); stale = 0; pickupState.speed = 0; }
        if (p.getFoodLevel() < 16) {
            maintainFood();
            setKey("key.attack", false); setKey("key.use", false); setKey("key.sneak", false);
            best = Math.hypot(target.x - p.getX(), target.z - p.getZ()); stale = 0; pickupState.speed = 0;
        }
        if (Hud.getOpenScreen() != null) throw new Error("Unexpected screen during melon pickup.");
        const dx = target.x - sx, dz = target.z - sz, span = Math.hypot(dx, dz);
        const distance = Math.hypot(target.x - p.getX(), target.z - p.getZ());
        const passed = span > 0 && (p.getX() - target.x) * dx + (p.getZ() - target.z) * dz >= 0;
        const crossTrack = span > 0 ? Math.abs((p.getX() - sx) * dz - (p.getZ() - sz) * dx) / span : 0;
        const paired = pickupState.clearedIndices.length === 2;
        const turnRadius = paired ? Math.max(PICKUP_TURN_RADIUS,
            Math.min(PICKUP_TURN_LOOKAHEAD, pickupState.speed * 2)) : PICKUP_TURN_RADIUS;
        if (distance <= turnRadius || (!paired && passed && crossTrack <= 0.08 && distance <= 0.35)) return;
        if (distance > best + 3) throw new FatalRunError("Pickup displaced from its saved waypoint.");
        if (distance < best - 0.02) { best = distance; stale = 0; }
        else if (++stale >= 100) throw new Error("Pickup movement stalled; saved waypoint was not completed.");
        levelShiftStage = `Gaia pickup lane ${index + 1}, waypoint ${pickupState.waypoint + 1}`;
        p.lookAt(Math.atan2(-(target.x - p.getX()), target.z - p.getZ()) * 180 / Math.PI, 0);
        setKey("key.sprint", true); setKey("key.forward", true);
        const beforeX = p.getX(), beforeZ = p.getZ();
        waitTicks();
        pickupState.speed = Math.hypot(p.getX() - beforeX, p.getZ() - beforeZ);
        checkPickupPosition(row);
    }
    throw new Error("Pickup waypoint timed out.");
}

function settlePickupMotion(row) {
    releaseInputs();
    let quietTicks = 0;
    for (let tick = 0; tick < 40; tick++) {
        const beforeX = p.getX(), beforeZ = p.getZ();
        waitTicks(); checkPickupPosition(row);
        pickupState.speed = Math.hypot(p.getX() - beforeX, p.getZ() - beforeZ);
        quietTicks = pickupState.speed <= PICKUP_REST_SPEED ? quietTicks + 1 : 0;
        if (quietTicks >= 3) { pickupState.speed = 0; return; }
    }
    throw new Error("Pickup momentum did not settle before end-cap alignment.");
}

// Finish short end-cap legs with measured rest between walking bursts. Fine
// alignment waits for crouch, moves one tick and measures again before repeating.
function alignPickupEnd(target, row, index) {
    let closest = Infinity, stale = 0;
    let pulseOrigin = null, measuredStep = 0, correctedLastPulse = false;
    for (let attempt = 0; attempt < 160; attempt++) {
        settlePickupMotion(row);
        if (pulseOrigin !== null) {
            measuredStep = Math.hypot(p.getX() - pulseOrigin.x, p.getZ() - pulseOrigin.z);
            pulseOrigin = null;
        }
        if (pickupCapacityCheck(row, index)) {
            closest = Infinity; stale = 0; measuredStep = 0; correctedLastPulse = false;
        }
        if (p.getFoodLevel() < 16) maintainFood();
        if (Hud.getOpenScreen() != null) throw new Error("Unexpected screen during melon pickup alignment.");
        const distance = Math.hypot(target.x - p.getX(), target.z - p.getZ());
        if (distance <= WALK_ARRIVAL_RADIUS) {
            walkTo(target.x - 0.5, target.z - 0.5);
            checkPickupPosition(row);
            return;
        }
        if (distance < closest - 0.015) { closest = distance; stale = 0; }
        else if (++stale >= 20) throw new Error("Pickup end-cap alignment stalled at " + location());
        const precise = distance < 0.8;
        const ticks = precise ? 1 : Math.max(1, Math.min(8,
            Math.floor((distance - WALK_ARRIVAL_RADIUS) / 0.25)));
        let aim = target;
        // Beside the elevator, crouch is suppressed. A coarse walking pulse can
        // then cross the center forever; correct only that fine-alignment case.
        const correcting = precise && onElevatorFootprint() &&
            (measuredStep > distance + WALK_ARRIVAL_RADIUS ||
            (!correctedLastPulse && stale >= 2 && measuredStep > WALK_ARRIVAL_RADIUS));
        if (correcting) {
            const contains = (x, z) => x >= pickupState.minX + 0.03 && x <= pickupState.maxX - 0.03 &&
                Math.abs(z - target.z) <= 0.30 && onAllowedRoute(x, z, 0.30);
            aim = elevatorApproachCorrection(target.x, target.z, measuredStep, contains);
            if (aim === null) throw new Error("Pickup end-cap correction cannot fit inside the cleared pair at " + location());
            log("DEBUG", "Pickup elevator-end correction after measured walking step " + measuredStep.toFixed(3) + ".");
        }
        correctedLastPulse = correcting;
        levelShiftStage = `Gaia pickup end-cap lane ${index + 1}, waypoint ${pickupState.waypoint + 1}`;
        p.lookAt(Math.atan2(-(aim.x - p.getX()), aim.z - p.getZ()) * 180 / Math.PI, 0);
        setKey("key.sprint", false); setKey("key.sneak", precise);
        try {
            if (precise) {
                waitTicks(PICKUP_CROUCH_SETTLE_TICKS); checkPickupPosition(row);
                if (Hud.getOpenScreen() != null) throw new Error("Unexpected screen during melon pickup alignment.");
                if (inventoryWasFull || freeInventorySlots(Player.openInventory()) === 0 ||
                    (p.getFoodLevel() < 16 && !onElevatorFootprint())) continue;
            }
            const startX = p.getX(), startZ = p.getZ();
            const legX = target.x - startX, legZ = target.z - startZ;
            pulseOrigin = precise && onElevatorFootprint() ? { x: startX, z: startZ } : null;
            if (pulseOrigin === null) measuredStep = 0;
            setKey("key.forward", true);
            for (let tick = 0; tick < ticks; tick++) {
                const beforeX = p.getX(), beforeZ = p.getZ();
                waitTicks(); checkPickupPosition(row);
                if (inventoryWasFull || freeInventorySlots(Player.openInventory()) === 0 || p.getFoodLevel() < 16) break;
                if (Hud.getOpenScreen() != null) throw new Error("Unexpected screen during melon pickup alignment.");
                const remaining = Math.hypot(target.x - p.getX(), target.z - p.getZ());
                const step = Math.hypot(p.getX() - beforeX, p.getZ() - beforeZ);
                const passed = (p.getX() - target.x) * legX + (p.getZ() - target.z) * legZ >= 0;
                if (remaining <= WALK_ARRIVAL_RADIUS || passed || (!precise && remaining <= Math.max(0.35, step * 2))) break;
            }
        } finally { releaseInputs(); }
    }
    throw new Error("Pickup end-cap alignment timed out.");
}

function collectHarvestedRow(row, index, partner = null, partnerIndex = null) {
    releaseInputs();
    const before = sessionMelons;
    if (partner !== null && (!sameHarvestPair(row, partner) || !rowClearedForDepot(row, index) ||
        !rowClearedForDepot(partner, partnerIndex)))
        throw new FatalRunError("Harvest both columns before starting paired pickup.");
    const xs = partner === null ? [row.x + 0.5] : [row.x + 0.5, partner.x + 0.5];
    pickupState = { rowX: row.x, index, floorY: currentY, waypoint: 0, speed: 0,
        minX: Math.min(...xs) - PICKUP_LANE_MARGIN, maxX: Math.max(...xs) + PICKUP_LANE_MARGIN,
        clearedIndices: partner === null ? [index] : [index, partnerIndex], route: pickupRoute(row, partner) };
    log("INFO", `Sprint zigzag pickup through completed ${partner === null ? "lane" : "pair"} X=${partner === null ? row.x : Math.min(row.x, partner.x) + "/" + Math.max(row.x, partner.x)}, Y=${currentY}.`);
    try {
        while (pickupState.waypoint < pickupState.route.length) {
            checkPickupPosition(row);
            pickupCapacityCheck(row, index);
            const target = pickupState.route[pickupState.waypoint];
            if (target.z === farm.northLane + 0.5 || target.z === farm.southLane + 0.5) {
                if (pickupState.clearedIndices.length === 2) alignPickupEnd(target, row, index);
                else walkTo(target.x - 0.5, target.z - 0.5);
                pickupState.speed = 0;
            } else pickupMoveTo(target, row, index);
            checkPickupPosition(row);
            pickupCapacityCheck(row, index);
            pickupState.waypoint++;
        }
        log("INFO", `Pickup complete for ${partner === null ? "lane" : "pair"} X=${partner === null ? row.x : Math.min(row.x, partner.x) + "/" + Math.max(row.x, partner.x)}; observed additional melons=${sessionMelons - before}.`);
    } finally { releaseInputs(); pickupState = null; }
}

function sameHarvestPair(a, b) {
    return a != null && b != null && a.x !== b.x && Math.abs(a.x - b.x) === 1 &&
        Math.floor((a.x - farm.firstRow) / farm.rowPairSpacing) ===
        Math.floor((b.x - farm.firstRow) / farm.rowPairSpacing) && validStartRow(a.x) && validStartRow(b.x);
}

function finalRunSummary(reason) {
    let cached = false;
    try { observeInventory(); } catch (_) { cached = true; }
    const elapsed = Number.isFinite(startTime) ? Math.max(0, Date.now() - startTime) : 0;
    const minutes = Math.max(elapsed / 60000, 1 / 60000);
    log("INFO", `Final run summary (${reason}): rows=${completedRows}/${plannedRowsTotal || rowPlan.length}, total melons=${sessionMelons}, melons/min=${(sessionMelons / minutes).toFixed(1)}, elapsed=${formatRemainingTime(elapsed)}${cached ? "; last recorded totals" : ""}.`);
}

function start() {
    if (PAIRED_FLOORS) return startPairedFarm();
    releaseInputs(); closeOpenScreen();
    const player = Player.getPlayer();
    if (player == null) throw new FatalRunError("Player is unavailable");
    currentY = player.getY(); // No Y was supplied in the original script.
    checkFarmPosition(player);
    const startX = Math.floor(player.getX());
    rowPlan = buildRowPlan(startX);
    if (player.getZ() < farm.zNorth + 0.15 || player.getZ() > farm.zSouth + 1.85 ||
        Math.abs(player.getX() - (startX + 0.5)) > 0.35)
        throw new Error("Start centered in an untouched northbound lane, preferably its south end.");
    previousMelonCount = countMelons(Player.openInventory());
    inventoryWasFull = freeInventorySlots(Player.openInventory()) === 0;
    selectAttackTool(); equipStick(); selectAttackTool(); maintainFood();
    let plots = 0;
    log("INFO", `Starting ${rowPlan.length} rows at ${location()}; captured feet Y=${currentY}.`);
    for (rowIndex = 0; rowIndex < rowPlan.length; rowIndex++) {
        const row = rowPlan[rowIndex];
        if (rowIndex === 0) {
            // Retain original restart behavior: go back to the south entry first.
            walkTo(row.x, farm.zSouth + 1);
        } else {
            // Connect only along the north/south end walkway, with attack released.
            walkTo(row.x, rowEntry(row));
        }
        harvestRow(row, rowIndex);
        completedRows++;
        plots++;
        log("INFO", `Completed row ${completedRows}/${rowPlan.length}, X=${row.x}; melons=${sessionMelons}.`);
        if (plots >= farm.plotsPerCompact && rowIndex < rowPlan.length - 1) {
            compactTrip(row, rowIndex); plots = 0;
        }
    }
    compactTrip(rowPlan[rowPlan.length - 1], rowPlan.length - 1, false);
    log("INFO", "Melon pass complete.");
}

// Gaia uses explicit paired lanes, perimeter walkways and a verified list of elevator stops.
function validatePairedFarm(c) {
    for (const key of ["borderWest", "borderEast", "northLane", "southLane", "firstRow", "lastRow",
        "rowPairSpacing", "northCrop", "southCrop", "plotsPerCompact"])
        if (!Number.isInteger(c[key])) throw new Error("Paired farm " + key + " must be an integer.");
    if (c.borderWest >= c.firstRow || c.borderEast <= c.lastRow || c.firstRow >= c.lastRow ||
        c.rowPairSpacing < 3 || mod(c.lastRow - c.firstRow, c.rowPairSpacing) !== 1 ||
        c.northCrop !== c.northLane + 1 || c.southCrop !== c.southLane - 1 ||
        c.northCrop >= c.southCrop || c.plotsPerCompact < 1)
        throw new Error("Paired farm must describe complete two-lane pairs and exterior end walkways.");
    if (!Array.isArray(c.floorYs) || !c.floorYs.length || c.floorYs.some((y, i) =>
        !Number.isInteger(y) || (i > 0 && y <= c.floorYs[i - 1])))
        throw new Error("Paired farm floorYs must be strictly increasing integer feet heights.");
    const elevator = c.elevator;
    if (!elevator || !Number.isInteger(elevator.x) || !Number.isInteger(elevator.z) ||
        ![c.northLane, c.southLane].includes(elevator.z) ||
        elevator.x < c.borderWest || elevator.x > c.borderEast ||
        !Array.isArray(elevator.stopYs) || elevator.stopYs.some((y, i) =>
            !Number.isInteger(y) || (i > 0 && y <= elevator.stopYs[i - 1])) ||
        c.floorYs.some(y => !elevator.stopYs.includes(y)))
        throw new Error("Paired farm needs an end-walkway elevator and ordered stops covering every harvest floor.");
    if (!c.depot) throw new Error("Set Gaia depot mode to pause, or configure its compactor in Melon-Gaia.js.");
    const depot = c.depot;
    for (const key of (depot.mode === "chest" ? ["stand", "chest"] : ["stand", "chest", "activation"]))
        if (!depot[key] || ![depot[key].x, depot[key].y, depot[key].z].every(Number.isFinite))
            throw new Error("Gaia depot " + key + " needs finite world XYZ.");
    if (depot.mode === "pause") {
        if (!Array.isArray(depot.route) || depot.route.length !== 0)
            throw new Error("Paused Gaia depot must have no approach path.");
        return; // Placeholder coordinates must never become route/aim targets.
    }
    if (!["chest", "compactor"].includes(depot.mode)) throw new Error("Gaia depot mode must be pause, chest or compactor.");
    const targets = depot.mode === "chest" ? ["chest"] : ["chest", "activation"];
    for (const key of targets)
        if (![depot[key].x, depot[key].y, depot[key].z].every(Number.isInteger))
            throw new Error("Gaia depot " + key + " uses block XYZ, not an approximate aim.");
    if (!elevator.stopYs.includes(depot.stand.y)) throw new Error("Compactor stand must be on a configured elevator-stop floor.");
    if (depot.mode === "compactor" && depot.activationMode !== "stick-left-click")
        throw new Error("Confirm the compactor stick-left-click activation mode.");
    if (!Array.isArray(depot.route) || depot.route.length < 1 || depot.route.some(point =>
        !point || ![point.x, point.y, point.z].every(Number.isFinite) || Math.abs(point.y - depot.stand.y) > 0.01))
        throw new Error("Compactor route must contain exact, level feet XYZ points.");
    const first = depot.route[0], last = depot.route[depot.route.length - 1];
    if (Math.hypot(first.x - (elevator.x + 0.5), first.z - (elevator.z + 0.5)) > 0.01 ||
        Math.hypot(last.x - depot.stand.x, last.z - depot.stand.z) > 0.01)
        throw new Error("Compactor route must start at the elevator center and end at its standing point.");
    for (let i = 1; i < depot.route.length; i++) {
        const a = depot.route[i - 1], b = depot.route[i];
        if (Math.abs(a.x - b.x) > 0.01 && Math.abs(a.z - b.z) > 0.01)
            throw new Error("Compactor approach needs explicit straight X/Z legs, not diagonal shortcuts.");
    }
    for (const key of targets)
        if (Math.hypot(depot[key].x + 0.5 - depot.stand.x, depot[key].z + 0.5 - depot.stand.z,
            depot[key].y + 0.5 - (depot.stand.y + 1.62)) > 4.5)
            throw new Error("Compactor " + key + " is outside the configured stand's reach.");
}

function pointSegmentDistance(x, z, a, b) {
    const dx = b.x - a.x, dz = b.z - a.z, length2 = dx * dx + dz * dz;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / length2));
    return Math.hypot(x - (a.x + t * dx), z - (a.z + t * dz));
}

function pairedAllowedRoute(x, z, margin) {
    // Center a fresh start anywhere inside its valid outside square. This narrow
    // allowance disappears immediately after centering; ordinary route bounds stay.
    if (pairedStartSquare && currentY === pairedStartSquare.y &&
        x >= pairedStartSquare.x && x < pairedStartSquare.x + 1 &&
        z >= pairedStartSquare.z && z < pairedStartSquare.z + 1) return true;
    const atElevator = Math.abs(x - (lodestoneX + 0.5)) <= margin && Math.abs(z - (lodeStoneZ + 0.5)) <= margin;
    if (farm.floorYs.includes(currentY) && x >= farm.borderWest + 0.5 - margin &&
        x <= farm.borderEast + 0.5 + margin && z >= farm.northLane + 0.5 - margin &&
        z <= farm.southLane + 0.5 + margin) return true;
    if (atElevator && farm.elevator.stopYs.includes(currentY)) return true;
    if (farm.depot.mode === "pause" || !depotPhase || currentY !== farm.depot.stand.y) return false;
    const route = farm.depot.route;
    if (route.length === 1) return pointSegmentDistance(x, z, route[0], route[0]) <= margin;
    return route.some((point, i) => i > 0 && pointSegmentDistance(x, z, route[i - 1], point) <= margin);
}

function routePlayer(player) { return player; }
function isFarmFloor(y) { return PAIRED_FLOORS && farm.elevator.stopYs.includes(y); }
function adjacentElevatorStops(sourceY, targetY) {
    const stops = farm.elevator.stopYs;
    return Math.abs(stops.indexOf(sourceY) - stops.indexOf(targetY)) === 1 &&
        stops.includes(sourceY) && stops.includes(targetY);
}
function atBlockCenter(x, z, tolerance) {
    const player = Player.getPlayer();
    return player != null && Math.abs(player.getX() - (x + 0.5)) <= tolerance &&
        Math.abs(player.getZ() - (z + 0.5)) <= tolerance;
}

// OneTree V6.20 elevator controller; only the adjacent-stop predicate is adapted.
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

function elevatorPlayer() {
    // Match space-y-test-v1.1: fresh player, explicit health/screen checks.
    const player = routePlayer(Player.getPlayer());
    if (player == null) throw new FatalRunError("Elevator: no player (disconnected).");
    if (player.getHealth() <= 0) throw new FatalRunError("Elevator: player died.");
    checkFarmPosition(player);
    if (Hud.getOpenScreen() != null) throw new Error("Elevator: a screen is open; no jump sent.");
    return player;
}

function elevatorTick() {
    checkReset();
    if (KeyBind.getPressedKeys().contains(PAUSE_KEY)) pauseRun();
    elevatorPlayer();
    Client.waitTick(1); // Deliberately bypass the general inventory/tool/Discord wait pipeline.
    checkReset();
    return elevatorPlayer();
}

function elevatorJump(down) {
    // Force the direct key request, even if the cached held state disagrees.
    KeyBind.keyBind("key.jump", down);
    if (down) heldKeys.add("key.jump");
    else heldKeys.delete("key.jump");
}

function takeElevator(targetY) {
    const sourceY = currentY;
    if (!isFarmFloor(targetY) || (targetY !== sourceY && !adjacentElevatorStops(sourceY, targetY)))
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

function travelToStop(targetY) {
    if (!isFarmFloor(targetY)) throw new FatalRunError("Unconfigured elevator destination.");
    while (currentY !== targetY) {
        const stops = farm.elevator.stopYs, index = stops.indexOf(currentY);
        if (index < 0) throw new FatalRunError("Elevator source is not a configured stop.");
        takeElevator(stops[index + (targetY > currentY ? 1 : -1)]);
    }
}

// Block-coordinate waypoints; point zero records the exact interrupted position.
function pairedElevatorRoute(row, index) {
    const route = [{ x: p.getX() - 0.5, z: p.getZ() - 0.5 }];
    const northElevator = lodeStoneZ === farm.northLane;
    const oppositeLane = northElevator ? farm.southLane : farm.northLane;
    if (row.north !== northElevator || rowClearedForDepot(row, index)) route.push({ x: row.x, z: lodeStoneZ });
    else {
        const previous = rowPlan[index - 1];
        if (!previous || !rowClearedForDepot(previous, index - 1)) throw new FatalRunError("No cleared paired lane for the depot return.");
        route.push({ x: row.x, z: oppositeLane });
        route.push({ x: previous.x, z: oppositeLane });
        route.push({ x: previous.x, z: lodeStoneZ });
    }
    route.push({ x: lodestoneX, z: lodeStoneZ });
    return route;
}

function rowClearedForDepot(row, index) {
    return index < completedRowsOnFloor || clearedHarvestRows.has(index) ||
        (pickupState !== null && pickupState.clearedIndices.includes(index) && pickupState.floorY === currentY);
}

function walkExactRoute(points) {
    for (const point of points) walkTo(point.x - 0.5, point.z - 0.5);
}

function servicePairedCompactor() {
    let phase = "deposit";
    for (let attempt = 1; ; attempt++) {
        try {
            if (phase === "deposit") {
                levelShiftStage = "Gaia compactor deposit";
                openCompactorChest(); depositMelons(); closeOpenScreen();
                phase = "activate";
            }
            if (farm.depot.mode === "compactor") {
                levelShiftStage = "Gaia compactor activation";
                activateCompactor();
            }
            break;
        } catch (error) {
            releaseInputs(); closeOpenScreen();
            if (isRunInterruption(error) || error instanceof SupplyNeededError || attempt >= INVENTORY_TRIP_RETRY_LIMIT) throw error;
            log("INFO", `Gaia compactor ${phase} retry ${attempt}/${INVENTORY_TRIP_RETRY_LIMIT}: ${error}`);
            waitTicks(40); walkTo(farm.depot.stand.x - 0.5, farm.depot.stand.z - 0.5);
        }
    }
    if (freeInventorySlots(Player.openInventory()) === 0) throw new Error("No free cargo slots after the Gaia melon deposit.");
    inventoryWasFull = false;
}

function pairedCompactTrip(row, index, returnToWork) {
    if (farm.depot.mode === "pause") return pauseForGaiaUnload();
    if (row.north === (lodeStoneZ === farm.northLane) && index === 0 && !rowClearedForDepot(row, index)) {
        // A start away from the elevator has no completed return crossing yet.
        // Never walk through the untouched remainder of its first crop lane.
        log("INFO", "First lane has no cleared route to the configured elevator yet. Pausing here for manual unloading.");
        return pauseForGaiaUnload();
    }
    releaseInputs();
    const sourceY = currentY, route = pairedElevatorRoute(row, index);
    const savedYaw = p.getYaw(), savedPitch = p.getPitch();
    depotPhase = true;
    levelShiftStage = "Gaia cleared-lane depot route";
    walkRoute(route.slice(1));
    travelToStop(farm.depot.stand.y);
    walkExactRoute(farm.depot.route.slice(1));
    servicePairedCompactor();
    if (returnToWork) {
        levelShiftStage = "Gaia saved-position depot return";
        walkExactRoute(farm.depot.route.slice(0, -1).reverse());
        travelToStop(sourceY);
        levelShiftStage = "Gaia saved-position depot return";
        const returnRoute = route.slice(0, -1).reverse();
        walkRoute(returnRoute.slice(0, -1));
        const saved = returnRoute[returnRoute.length - 1];
        walkTo(saved.x, saved.z, true);
        p.lookAt(savedYaw, savedPitch); selectAttackTool();
        depotPhase = false;
    }
}

function pauseForGaiaUnload() {
    releaseInputs(); closeOpenScreen();
    levelShiftStage = "Gaia manual unload pause";
    log("INFO", "Gaia manual unload: depot is paused or no cleared elevator route exists. Pausing here without travel or clicks. Unload the carried melon blocks manually, return to this position, then press F8; F7+F8 resets.");
    manualUnloadInProgress = true;
    try {
        while (true) {
            pauseRun();
            closeOpenScreen(); waitTicks(2);
            const inventory = Player.openInventory();
            const remaining = countMelons(inventory);
            if (remaining === 0 && freeInventorySlots(inventory) > 0) {
                inventoryWasFull = false;
                log("INFO", "Manual unload confirmed from carried inventory; no compactor movement or activation was sent.");
                selectAttackTool();
                return;
            }
            log("INFO", `Still carrying ${remaining} melon blocks or no free cargo slots. Keeping the manual unload pause without depot travel.`);
        }
    } finally { manualUnloadInProgress = false; }
}

function detectPairedStart(player) {
    const x = Math.floor(player.getX()), z = Math.floor(player.getZ());
    if (x === lodestoneX && z === lodeStoneZ)
        return { x: farm.firstRow, north: lodeStoneZ === farm.southLane, square: { x, z, y: currentY } };
    if (!farm.floorYs.includes(currentY))
        throw new Error("From the depot level, start on the Gaia elevator square.");
    if (!validStartRow(x)) throw new Error("Start outside a valid melon lane, not a stem or glass strip.");
    if (z === farm.southLane || z === farm.northLane)
        return { x, north: z === farm.southLane, square: { x, z, y: currentY } };
    // Keep the previous first-column mid-lane restart for already-cleared paths.
    if (z > farm.northLane && z < farm.southLane &&
        mod(x - farm.firstRow, farm.rowPairSpacing) === 0 && Math.abs(player.getX() - (x + 0.5)) <= 0.35)
        return { x, north: true, square: null };
    throw new Error("Stand on the outside square at the north or south end of a valid melon lane.");
}

function startPairedFarm() {
    releaseInputs(); closeOpenScreen();
    const player = Player.getPlayer();
    if (player == null) throw new FatalRunError("Player is unavailable");
    const startStop = farm.elevator.stopYs.find(y => Math.abs(player.getY() - y) <= ELEVATOR_Y_TOLERANCE);
    if (startStop === undefined) throw new FatalRunError("Start on a configured Gaia harvest floor or its compactor/elevator stop.");
    currentY = startStop;
    const initialStart = detectPairedStart(player);
    let startX = initialStart.x;
    pairedStartSquare = initialStart.square;
    try {
        checkFarmPosition(player);
        if (pairedStartSquare) walkTo(pairedStartSquare.x, pairedStartSquare.z);
    } finally { pairedStartSquare = null; }
    previousMelonCount = countMelons(Player.openInventory());
    inventoryWasFull = freeInventorySlots(Player.openInventory()) === 0;
    selectAttackTool();
    if (farm.depot.mode === "compactor") { equipStick(); selectAttackTool(); }
    if (!farm.floorYs.includes(currentY)) {
        const next = farm.floorYs.find(y => y > currentY);
        if (next === undefined) throw new FatalRunError("No harvest floor above this depot stop.");
        travelToStop(next);
    }
    const startFloor = farm.floorYs.indexOf(currentY);
    plannedRowsTotal = buildRowPlan(startX, initialStart.north, true).length +
        (farm.floorYs.length - startFloor - 1) * buildRowPlan(farm.firstRow).length;
    for (let floorIndex = startFloor; floorIndex < farm.floorYs.length; floorIndex++) {
        rowPlan = buildRowPlan(floorIndex === startFloor ? startX : farm.firstRow,
            floorIndex === startFloor ? initialStart.north : lodeStoneZ === farm.southLane, true);
        completedRowsOnFloor = 0;
        clearedHarvestRows.clear();
        let pendingPartner = null;
        let plots = 0;
        log("INFO", `Gaia floor Y=${currentY}: ${rowPlan.length} lanes; ${completedRows}/${plannedRowsTotal} total completed.`);
        for (rowIndex = 0; rowIndex < rowPlan.length; rowIndex++) {
            const row = rowPlan[rowIndex];
            levelShiftStage = "Gaia row entry";
            if (rowIndex === 0) {
                // Stay on the chosen outside square; never retrace an untouched
                // full row just to force the old south-end starting position.
                walkTo(row.x, rowEntry(row));
            } else {
                const previous = rowPlan[rowIndex - 1];
                // Leave the crop endpoint along its own lane before crossing stems/glass.
                walkTo(previous.x, rowEntry(row));
                walkTo(row.x, rowEntry(row));
            }
            maintainFood();
            workingRow = true;
            try { harvestRow(row, rowIndex); } finally { workingRow = false; }
            clearedHarvestRows.add(rowIndex);
            if (pendingPartner === null) {
                pendingPartner = { row, index: rowIndex };
                log("INFO", `Gaia Y=${currentY}: harvested X=${row.x}; harvesting its adjacent column before pickup.`);
                continue;
            }
            if (!sameHarvestPair(row, pendingPartner.row)) throw new FatalRunError("Adjacent harvest columns do not form a valid pickup pair.");
            collectHarvestedRow(row, rowIndex, pendingPartner.row, pendingPartner.index);
            pendingPartner = null;
            completedRows += 2; completedRowsOnFloor += 2; plots += 2;
            log("INFO", `Gaia Y=${currentY}: completed harvested/collected lanes ${completedRowsOnFloor}/${rowPlan.length}; total=${completedRows}/${plannedRowsTotal}.`);
            if (plots >= farm.plotsPerCompact && rowIndex < rowPlan.length - 1) {
                compactTrip(row, rowIndex); plots = 0;
            }
        }
        if (pendingPartner !== null) throw new FatalRunError("Unfinished pickup pair at the end of this floor.");
        const last = rowPlan[rowPlan.length - 1], finalFloor = floorIndex === farm.floorYs.length - 1;
        compactTrip(last, rowPlan.length - 1, !finalFloor);
        if (!finalFloor) {
            walkRoute(pairedElevatorRoute(last, rowPlan.length - 1).slice(1));
            travelToStop(farm.floorYs[floorIndex + 1]);
            startX = farm.firstRow;
        }
    }
    log("INFO", "Gaia melon pass complete; every configured floor and final deposit finished.");
}

function claimRunLock(lock, owner) {
    const registry = GlobalVars.getRaw();
    while (true) {
        const previous = registry.putIfAbsent(lock, owner);
        if (previous == null) return true;
        if (typeof previous.getMainThread !== "function")
            throw new Error("Unrecognized OneVine ownership flag; stop old scripts before starting.");
        const thread = previous.getMainThread();
        if (thread != null && thread.isAlive()) return false;
        if (registry.replace(lock, previous, owner)) {
            log("INFO", "Cleared stale ownership from a stopped OneVine run.");
            return true;
        }
    }
}

function run() {
    const lock = "oneVineRunning", owner = context.getCtx();
    if (!claimRunLock(lock, owner)) {
        const active = GlobalVars.getRaw().get(lock);
        const sameProfile = active != null && typeof active.getFile === "function" &&
            owner.getFile().equals(active.getFile()) && String(GlobalVars.getRaw().get(lock + ".profile")) === RUN_PROFILE;
        if (!sameProfile) log("INFO", "Another OneVine engine/configuration is active; stop it before switching.");
        else if (KeyBind.getPressedKeys().contains(RESET_KEY)) GlobalVars.putBoolean(CONTROL_STATE + ".reset", true);
        else if (GlobalVars.getBoolean(CONTROL_STATE + ".paused")) GlobalVars.putBoolean(CONTROL_STATE + ".resume", true);
        else log("INFO", "Already running. Hold F9 to pause; F7+F8 resets.");
        flushDiscord();
        return;
    }
    GlobalVars.getRaw().put(lock + ".profile", RUN_PROFILE);
    clearControlFlags(); startTime = Date.now();
    let reason = "complete", failure = null;
    const recordFailure = error => {
        reason = "error";
        failure = failure === null ? error : new Error(String(failure) + "; cleanup also failed: " + error);
    };
    try { start(); }
    catch (error) {
        if (error === restartRun) { reason = "reset"; log("INFO", "Pass reset. Press F8 from a valid lane to start fresh."); }
        else recordFailure(error);
    } finally {
        // Attempt every release even if one key API fails; then screen/ownership cleanup.
        for (const key of CONTROLLED_KEYS) {
            try { KeyBind.keyBind(key, false); heldKeys.delete(key); } catch (error) { recordFailure(error); }
        }
        try { closeOpenScreen(); } catch (error) { recordFailure(error); }
        try { finalRunSummary(reason); } catch (_) {}
        for (const action of [clearControlFlags,
            () => GlobalVars.getRaw().remove(lock + ".profile", RUN_PROFILE),
            () => GlobalVars.getRaw().remove(lock, owner)]) {
            try { action(); } catch (error) { recordFailure(error); }
        }
        runStopped = true;
        if (failure !== null) reportStoppedRun(failure);
        try { flushDiscord(); } finally {
            // Keep original successful-pass logout. Like OneTree, ordinary failures/reset
            // stop with cleanup; no new terminal-failure logout policy is introduced.
            if (reason === "complete") Chat.say("/logout");
        }
    }
}


run();
