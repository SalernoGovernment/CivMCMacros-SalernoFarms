/**
 * ONECOCOA V1.13 — approach a lower lodestone without walking into the terrace.
 * Cocoa route: arthirob's Cocoa.js V1.0 (04/07/2024), preserved beside this file.
 * Logging/food/inventory support: OneTree V6.20, embedded, no runtime dependency.
 * F8 starts/resumes; held F9 pauses; F7+F8 resets. See README.md.
 */
if (typeof event === "undefined" || event == null || typeof event.getString !== "function")
    throw new Error("Launch Cocoa-Gaia.js instead of the OneCocoa trunk.");
const farm = JSON.parse(String(event.getString("coordinates")));
validateFarm(farm); // Reject placeholders before even reading the player or taking ownership.
const MIN_LOG_LEVEL = parseLogLevel(event.getString("logLevel"));
const DISCORD_USER_ID = readDiscordParameter("discordUserId");
const DISCORD_WEBHOOK_URL = readDiscordParameter("discordWebhookUrl");
const VERSION = "OneCocoa V1.13", TREE_TYPE = "cocoa";
const RUN_PROFILE = JSON.stringify([farm, MIN_LOG_LEVEL, DISCORD_USER_ID, DISCORD_WEBHOOK_URL]);
const LOG_LEVELS = { DEBUG: MIN_LOG_LEVEL === "DEBUG",
    INFO: MIN_LOG_LEVEL === "DEBUG" || MIN_LOG_LEVEL === "INFO", ERROR: MIN_LOG_LEVEL !== "OFF" };
const DISCORD = { ENABLED: true, PING: true, WEBHOOK_URL: DISCORD_WEBHOOK_URL, USER_ID: DISCORD_USER_ID };
const PAUSE_KEY = "key.keyboard.f9", RESET_KEY = "key.keyboard.f7";
const CONTROL_STATE = "oneCocoaV1_13." + farm.id + ".control";
const CONTROLLED_KEYS = ["forward", "back", "left", "right", "attack", "use", "sprint", "sneak", "jump"].map(key => "key." + key);
const PAUSE_SETTLE_TICKS = 25, DROP_AIM_SETTLE_TICKS = 3;
const FREE_SLOTS_AFTER_CLEANUP = 18, BEANS_TO_KEEP = 64, FOOD_TO_KEEP = 64;
const INVENTORY_TRIP_RETRY_LIMIT = 3, treeCenterTolerance = 0.3, lagTick = 8;
const COCOA_ID = "minecraft:cocoa_beans";
// Vanilla 1.21.11: young/mature outward edges 13/16 and 17/16 from
// trunk center, plus player half-width 0.3. Both pod tops are at 12/16.
// Strict differential-support band: 1.1125 < player-center offset < 1.3625.
const COCOA_STANCE = Object.freeze({MIN:1.18,MAX:1.30,TARGET:1.2375,
    ARRIVE_MIN:1.2175,ARRIVE_MAX:1.2775,CROSS:0.15,PITCH:81.85});
const COCOA_AIM_TICKS=3, COCOA_RESPONSE_TICKS=20;
const CHECKED_POD_DROPS=3, HELD_USE_STALL_TICKS=100;
// The last visible pod in the 22:39 run was at feet Y103.75. Leave
// the final descent to the basin check, including the open gap to Y94.
const FINAL_POD_ZONE_Y=farm.groundYMax+6;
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
const p = Player.getPlayer();
var inv;
let startTime, previousHealth, previousAbsorption, previousBeanCount;
let sessionBeans = 0, completedTrees = 0, currentIndex = 0, columnDirection = -1;
let inventoryWasFull = false, inventoryDropTrip = null, refillingSupplies = false;
let columnActive = false, servicingSupplies = false;
let topPositioning = false, elevatorActive = false, mealActive = false;
let crossingBasinStep = false;
const WALK_ARRIVAL_RADIUS = 0.14; // Current OneVine settled-arrival radius.
let columnWork = null;
let driftSweepActive = false, pauseEpoch = 0, activeTicks = 0;
const DRIFT_PULSE_TICKS = 6; // About 300 ms at 20 game ticks/second.
const DRIFT_UPSTREAM_OFFSETS = [0.75, 0.65, 0.85]; // Open water only.
class DriftSetupError extends Error {}
let levelShiftStage = "startup";
const heldKeys = new Set(), discordQueue = [];
const restartRun = new Error("Restart requested");
let discordClient = null, discordFuture = null, discordBatch = null, sendAfter = 0;
let discordFailed = false, runStopped = false, stopReported = false;
class FatalRunError extends Error {}
class SupplyNeededError extends Error {
    constructor(kind, message) { super(message); this.kind = kind; }
}
// Exact OneTree routine bodies; cocoa-specific adapters are below.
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

function reportStoppedRun(error) {
    if (!runStopped || stopReported) return;
    stopReported = true;
    log("ERROR", "Run stopped during stage [" + levelShiftStage + "]: " + error + ".", true);
}


function validateFarm(c) {
    if (!c || !/^[a-z][a-z0-9-]*$/.test(c.id)) throw new Error("Farm needs a lowercase id.");
    if (c.startMode !== undefined && c.startMode !== "any-lodestone") throw new Error("Unknown cocoa startMode.");
    for (const key of ["firstQuadrantX", "firstQuadrantZ", "yGround", "topY"])
        if (!Number.isSafeInteger(c[key]))
            throw new Error("Set placeholder " + key + " in Cocoa-Gaia.js to the measured integer coordinate.");
    if (c.topY <= c.yGround) throw new Error("topY must be the highest column feet height above yGround.");
    if (c.groundYMax === undefined) c.groundYMax = c.yGround;
    if (!Number.isSafeInteger(c.groundYMax) || c.groundYMax < c.yGround || c.groundYMax >= c.topY)
        throw new Error("groundYMax must bound the basin feet heights below topY.");
    if (c.columnTopY !== undefined && (!Number.isSafeInteger(c.columnTopY) ||
        c.columnTopY <= c.groundYMax + 2 || c.columnTopY + 1.25 > c.topY))
        throw new Error("columnTopY needs a separate basin and at least 1.25 blocks of jump headroom.");
    for (const key of ["quadrantNorth", "quadrantEast", "lodeStoneDistX", "lodeStoneDistZ"])
        if (!Number.isSafeInteger(c[key]) || c[key] <= 0) throw new Error(key + " must be a positive integer.");
    // This source route depends on these offsets and at least five-block spacing.
    if (JSON.stringify(c.lodestoneX) !== "[1,0,2,3]" || JSON.stringify(c.lodestoneZ) !== "[0,-2,-3,-1]" ||
        c.lodeStoneDistX < 5 || c.lodeStoneDistZ < 5)
        throw new Error("Cocoa route requires the source lodestone offsets and spacing of at least five.");
    if(c.basin!=null) {
        const {northMinZ,stepEdgesZ,entrance}=c.basin;
        const northPole=c.firstQuadrantZ-(c.quadrantNorth-1)*c.lodeStoneDistZ-3;
        if(c.columnTopY===undefined || !Number.isFinite(northMinZ) || northMinZ>northPole || northMinZ<northPole-4 ||
           !Array.isArray(stepEdgesZ) || stepEdgesZ.length!==c.groundYMax-c.yGround ||
           stepEdgesZ.some((z,i)=>!Number.isSafeInteger(z)||z<=northPole||z>c.firstQuadrantZ||(i&&z>=stepEdgesZ[i-1])) ||
           !entrance || !Number.isSafeInteger(entrance.x) || !Number.isSafeInteger(entrance.z))
            throw new Error("Invalid cocoa basin limits, terrace edges or entrance.");
    }
    if (c.supply != null) {
        if (!Array.isArray(c.supply.route) || !c.supply.route.length)
            throw new Error("Supply route needs explicit waypoints from the first lodestone to the chest stand.");
        for (const point of c.supply.route)
            if (!point || !Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.z))
                throw new Error("Fill all supply route block x/z placeholders.");
        const aim = c.supply.aim, stand = c.supply.route[c.supply.route.length - 1];
        if (!aim || ![aim.x, aim.y, aim.z].every(value => typeof value === "number" && Number.isFinite(value)))
            throw new Error("Fill supply aim exact world x/y/z placeholders.");
        if (Math.hypot(aim.x - stand.x - 0.5, aim.y - c.yGround - 1.5, aim.z - stand.z - 0.5) > 4.5)
            throw new Error("Supply chest aim is too far from the final stand.");
    }
}

// The original flat farm has glass-pane waypoints. Those are not the Gaia basin.
function buildFlatTreePlan() {
    const plan = [];
    for (let line = 0; line < farm.quadrantEast; line++) {
        for (let quadrant = 0; quadrant < farm.quadrantNorth; quadrant++) {
            const x = farm.firstQuadrantX + line * farm.lodeStoneDistX;
            const z = farm.firstQuadrantZ - quadrant * farm.lodeStoneDistZ;
            for (let stone = 0; stone < 4; stone++) {
                const point = {x: x + farm.lodestoneX[stone], z: z + farm.lodestoneZ[stone]};
                let next = [];
                if (stone === 0 || stone === 2) next = [
                    {x: x + farm.lodestoneX[stone + 1], z: z + farm.lodestoneZ[stone]},
                    {x: x + farm.lodestoneX[stone + 1], z: z + farm.lodestoneZ[stone + 1]}];
                else if (stone === 1) next = [
                    {x: x + farm.lodestoneX[stone], z: z + farm.lodestoneZ[stone + 1]},
                    {x: x + farm.lodestoneX[stone + 1], z: z + farm.lodestoneZ[stone + 1]}];
                else if (quadrant < farm.quadrantNorth - 1) next = [
                    {x: x + farm.lodestoneX[0], z: z - farm.lodeStoneDistZ + farm.lodestoneZ[0]}];
                else if (line < farm.quadrantEast - 1) next = [
                    {x: x + farm.lodestoneX[0], z: z + farm.lodestoneZ[0]},
                    {x: x + 1, z: farm.firstQuadrantZ - 1},
                    {x: x + farm.lodeStoneDistX + 1, z: farm.firstQuadrantZ - 1},
                    {x: x + farm.lodeStoneDistX + 1, z: farm.firstQuadrantZ}];
                plan.push({...point, line, quadrant, stone, next});
            }
        }
    }
    return plan;
}
function buildTreePlan() {
    if(farm.columnTopY===undefined)return buildFlatTreePlan();
    // Start in the southwest. Each constant-Z row lies along one water
    // terrace. Turn north at the end instead of walking back up the steps.
    const plan=[];
    const stones=farm.lodestoneZ.map((_,i)=>i).sort((a,b)=>farm.lodestoneZ[b]-farm.lodestoneZ[a]);
    for(let quadrant=0;quadrant<farm.quadrantNorth;quadrant++) {
        for(const stone of stones) {
            const row=plan.length/farm.quadrantEast;
            const z=farm.firstQuadrantZ-quadrant*farm.lodeStoneDistZ+farm.lodestoneZ[stone];
            for(let column=0;column<farm.quadrantEast;column++) {
                const line=row%2===0?column:farm.quadrantEast-1-column;
                const x=farm.firstQuadrantX+line*farm.lodeStoneDistX+farm.lodestoneX[stone];
                // Keep the original physical stone index for the cocoa drop yaw.
                if(plan.length)plan[plan.length-1].next.push({x,z});
                plan.push({x,z,line,quadrant,stone,row,column,next:[]});
            }
        }
    }
    return plan;
}
const treePlan = buildTreePlan();

function location() {
    const player = Player.getPlayer();
    return player == null ? "player unavailable" :
        `X=${player.getX().toFixed(2)} Y=${player.getY().toFixed(2)} Z=${player.getZ().toFixed(2)}`;
}
// In Gaia every cocoa pole has a bottom/top lodestone, not just one farm entrance.
// Keep OneTree's exact meal routine and suppress incidental Shift on these footprints.
function onElevatorFootprint(x = p.getX(), z = p.getZ()) {
    if (farm.columnTopY === undefined) return false; // Original flat-farm profile.
    const y = p.getY();
    if (y > farm.groundYMax + 0.3 && (y < farm.columnTopY - 0.3 || y > farm.topY + 0.3)) return false;
    const overlaps=tree=>Math.abs(x-tree.x-0.5)<=0.8 && Math.abs(z-tree.z-0.5)<=0.8;
    if(farm.basin && y<=farm.groundYMax+0.3 && overlaps(farm.basin.entrance))return true;
    return treePlan.some(overlaps);
}
function onSegment(x, z, a, b, margin = 0.45) {
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x-a.x)*dx + (z-a.z)*dz) / (dx*dx+dz*dz || 1)));
    return Math.hypot(x-a.x-t*dx, z-a.z-t*dz) <= margin;
}
function onSupplyRoute(x, z) {
    if (!servicingSupplies || farm.supply == null) return false;
    const points = [treePlan[0], ...farm.supply.route].map(point => ({x:point.x+0.5,z:point.z+0.5}));
    return points.slice(1).some((point, i) => onSegment(x,z,points[i],point));
}
function atUpperLodestone(player=Player.getPlayer()) {
    if(!player || farm.columnTopY===undefined || Math.abs(player.getY()-farm.columnTopY)>0.3)return false;
    const tree=treePlan[currentIndex];
    return tree!==undefined&&Math.abs(player.getX()-tree.x-0.5)<=0.7&&Math.abs(player.getZ()-tree.z-0.5)<=0.7;
}
function checkFarmPosition(player = Player.getPlayer()) {
    if (player == null) throw new FatalRunError("Player is unavailable");
    const x = player.getX(), y = player.getY(), z = player.getZ();
    if (![x,y,z].every(Number.isFinite)) throw new FatalRunError("Invalid player position");
    // F3 at 46.45s and 52.55s shows water at Z1132.465 and Z1132.758.
    // The old Z1134.05 limit could reject passive drift off the final row.
    // Only the lowest basin landing gets the extra room, never a start,
    // elevated harvest or walking destination beyond the configured grid.
    const northLimit=farm.basin && Math.abs(y-farm.yGround)<=0.3 ? farm.basin.northMinZ :
        farm.firstQuadrantZ-(farm.quadrantNorth-1)*farm.lodeStoneDistZ-3.95;
    const inFarm = x >= farm.firstQuadrantX - 0.95 &&
        x <= farm.firstQuadrantX + (farm.quadrantEast-1)*farm.lodeStoneDistX + 4.95 &&
        z >= northLimit &&
        z <= farm.firstQuadrantZ + 1.95;
    if (!inFarm && !onSupplyRoute(x,z)) throw new FatalRunError("Outside the cocoa farm/service route at " + location());
    if (y < farm.yGround - 0.3 || y > (columnActive || topPositioning || atUpperLodestone(player) ? farm.topY : farm.groundYMax) + 0.3)
        throw new FatalRunError("Unexpected feet height at " + location());
    if ((columnActive || topPositioning) && y > farm.groundYMax + 0.3) {
        const tree = treePlan[currentIndex];
        const margin = topPositioning && !columnActive ? 0.8 : 1.65;
        if (Math.abs(x-tree.x-0.5) > margin || Math.abs(z-tree.z-0.5) > margin)
            throw new FatalRunError("Left the active cocoa pole while elevated at " + location());
    }
}
function setKey(key, down) {
    if (key === "key.sneak" && down && !elevatorActive && onElevatorFootprint()) down = false;
    if (down) checkFarmPosition();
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


function countBeans(inventory) { return countCarriedItems(inventory, id => id === COCOA_ID); }
function observeInventory() {
    if (previousBeanCount === undefined) return;
    const inventory = Player.openInventory(), total = countBeans(inventory);
    if (!refillingSupplies) sessionBeans += Math.max(0, total - previousBeanCount);
    previousBeanCount = total;
    if (freeInventorySlots(inventory) === 0) inventoryWasFull = true;
}
function observeRunState() { observeDamage(); observeInventory(); if(inventoryDropTrip!==null)checkInventoryDropSpot(); }
function requireSelectedBeans() {
    const inventory = Player.openInventory(), slot = Array.from(inventory.getSlots("hotbar"))[0];
    if (Hud.getOpenScreen() != null || slot !== 36 || inventory.getSelectedHotbarSlotIndex() !== 0 ||
        itemId(inventory.getSlot(slot)) !== COCOA_ID || inventory.getSlot(slot).getCount() <= 0)
        throw new FatalRunError("Cocoa planting slot changed/emptied during a column. Stopped use; return to a ground lodestone before restarting.");
}
function waitTicks(count = 1) {
    for (let i = 0; i < count; i++) {
        checkReset();
        if (KeyBind.getPressedKeys().contains(PAUSE_KEY)) pauseRun();
        observeRunState();
        if (columnActive && !elevatorActive && heldKeys.has("key.use")) requireSelectedBeans();
        pumpDiscord();
        Client.waitTick();
        activeTicks++;
        observeRunState();
    }
}
function pauseRun() {
    pauseEpoch++;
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
    if(columnActive && !elevatorActive && p.getY()>farm.groundYMax+0.3) {
        let lastY=p.getY(),stable=0;
        for(let tick=0;tick<100 && stable<3;tick++) {
            pausedTick();const y=p.getY();
            stable=Math.abs(y-lastY)<0.002?stable+1:0;lastY=y;
        }
        if(stable<3)throw new FatalRunError("Paused cocoa descent did not settle; inputs remain released.");
    }
    const anchor = [p.getX(), p.getY(), p.getZ()];
    log("INFO", `Paused at ${location()}. Release F9 and press F8 to resume; F7+F8 resets.`);
    while (true) {
        pausedTick();
        if (!GlobalVars.getBoolean(CONTROL_STATE + ".resume") || KeyBind.getPressedKeys().contains(PAUSE_KEY)) continue;
        if (Math.hypot(p.getX() - anchor[0], p.getZ() - anchor[2]) > 0.3 || Math.abs(p.getY() - anchor[1]) > 0.3) {
            GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
            log("INFO", "Return to the paused position, then press F8 again.");
            continue;
        }
        break;
    }
    releaseInputs();
    Player.openInventory().setSelectedHotbarSlotIndex(savedSlot);
    p.lookAt(yaw, pitch);
    if (reopenChest) openSupplyChest();
    for (const key of savedKeys) {
        if(crossingBasinStep)continue;
        if (elevatorActive && ["key.jump","key.sneak","key.use","key.attack"].includes(key)) continue;
        // Both pulsed and continuous harvesting recheck the stance before resuming.
        if (columnActive && farm.columnTopY!==undefined && key==="key.use") continue;
        if(driftSweepActive && ["key.forward","key.back","key.left","key.right","key.sprint","key.sneak"].includes(key))continue;
        setKey(key, true);
    }
    GlobalVars.putBoolean(CONTROL_STATE + ".paused", false);
    GlobalVars.putBoolean(CONTROL_STATE + ".resume", false);
    log("INFO", "Resuming in place at " + location());
}

function atGround() {
    if (p.getY() < farm.yGround - 0.3 || p.getY() > farm.groundYMax + 0.3)
        throw new FatalRunError("Expected basin ground level at " + location());
}
function atBlockCenter(x,z,tolerance = treeCenterTolerance) {
    return Math.abs(p.getX()-x-0.5) <= tolerance && Math.abs(p.getZ()-z-0.5) <= tolerance;
}
// Exact current OneVine V1.9 movement body, with only the function name changed.
function walkAttempt(x, z, returningToSavedPosition = false) {
    releaseInputs();
    const tx = x + 0.5, tz = z + 0.5;
    const sx = p.getX(), sz = p.getZ();
    // Normal waypoints remain strict. A paired depot return may restore its
    // recorded position within the same margin used to validate live movement.
    if (!onAllowedRoute(tx, tz, returningToSavedPosition ? 0.35 : 0.02)) throw new FatalRunError("Movement target outside the configured route.");
    let stalled = 0, closest = Infinity;
    try {
        for (let tick = 0; tick < 1800; tick++) {
            // A teleport or lateral shove must not become a diagonal shortcut through stems.
            const dx = tx - sx, dz = tz - sz, length2 = dx * dx + dz * dz;
            const t = length2 === 0 ? 0 : Math.max(0, Math.min(1,
                ((p.getX() - sx) * dx + (p.getZ() - sz) * dz) / length2));
            if (Math.hypot(p.getX() - (sx + t * dx), p.getZ() - (sz + t * dz)) > 0.35)
                throw new FatalRunError("Movement displaced from the cleared route at " + location());
            const distance = Math.hypot(tx - p.getX(), tz - p.getZ());
            if (distance <= WALK_ARRIVAL_RADIUS) {
                releaseInputs(); waitTicks(6);
                if (Math.hypot(tx - p.getX(), tz - p.getZ()) <= WALK_ARRIVAL_RADIUS) return;
            }
            if (distance < closest - 0.015) { closest = distance; stalled = 0; } else stalled++;
            if (stalled >= 100) throw new Error("Movement stalled toward " + tx + "," + tz + " at " + location());
            if (p.getFoodLevel() < 16) { maintainFood(); closest = Infinity; stalled = 0; }
            p.lookAt(tx, p.getY() + 1.62, tz);
            setKey("key.sprint", distance > 1.5);
            setKey("key.sneak", distance < 0.8);
            setKey("key.forward", true);
            waitTicks();
            if (distance < 0.8) { releaseInputs(); waitTicks(5); }
        }
        throw new Error("Movement timed out at " + location());
    } finally { releaseInputs(); }
}
function onAllowedRoute(x,z,margin=0.35) {
    if(topPositioning && p.getY()>farm.groundYMax+0.3) {
        const tree=treePlan[currentIndex];
        return Math.abs(x-tree.x-0.5)<=0.7 && Math.abs(z-tree.z-0.5)<=0.7;
    }
    const inside=x>=farm.firstQuadrantX-0.6-margin && x<=farm.firstQuadrantX+(farm.quadrantEast-1)*farm.lodeStoneDistX+4.6+margin &&
        z>=farm.firstQuadrantZ-(farm.quadrantNorth-1)*farm.lodeStoneDistZ-3.6-margin && z<=farm.firstQuadrantZ+1.6+margin;
    return inside || onSupplyRoute(x,z);
}
function maintainFood() {
    if(mealActive || p.getFoodLevel()>=16 || p.getY()>farm.groundYMax+0.3) return;
    // Movement has already released its inputs before the exact OneTree meal body.
    // Off a pole, eat in place so a saved travel segment remains valid.
    releaseInputs();
    if(onElevatorFootprint()) return; // The next tree check moves to its safe meal spot.
    mealActive=true;
    try { eat();equipBeans(); } finally {mealActive=false;}
}
function inCollectionBasin() {
    return farm.columnTopY!==undefined && p.getY()>=farm.yGround-0.3 && p.getY()<=farm.groundYMax+0.3;
}
// At a one-block wall the player's center stops 0.30 short of the face.
// The upper lodestone can touch our horizontal footprint while we're
// still standing a full block below it (pillar 91, Z 1144.70).
function recoverBasinStep(targetZ,returnPole=null) {
    const {stepEdgesZ,entrance}=farm.basin;
    const index=stepEdgesZ.findIndex(edge=>targetZ>=edge && Math.abs(p.getZ()+0.3-edge)<0.04);
    if(index<0 || Math.abs(p.getY()-(farm.groundYMax-index-1))>0.12)return false;
    const edge=stepEdgesZ[index],upper=farm.groundYMax-index;
    const contactZ=Math.max(p.getZ(),edge-0.3);
    const nearby=(t,margin)=>Math.abs(t.z+0.5-edge)<1 && Math.abs(p.getX()-t.x-0.5)<=margin;
    // Keep the wider transfer guard between pillars. Only the active upper
    // pole may overlap during a return. Never swim off a lower elevator.
    const clear=()=>!nearby(entrance,1.05) && (returnPole ?
        !treePlan.some(t=>nearby(t,0.8) && !(t===returnPole && t.z===edge)) :
        !treePlan.some(t=>nearby(t,1.05)) && !onElevatorFootprint());
    if(!clear())return false;
    releaseInputs();
    const epoch=pauseEpoch;
    crossingBasinStep=true;
    try {
        log("INFO","Swimming up the pool step at Z="+edge+
            (returnPole?" to return to pillar "+(currentIndex+1):" between pillars")+".");
        for(let tick=0;tick<20;tick++) {
            if(!clear())break;
            p.lookAt(0,0); // South, facing the higher terrace.
            setKey("key.forward",true);
            setKey("key.jump",p.getY()<upper && p.getZ()<=contactZ+0.005);
            const x=p.getX(),z=p.getZ();
            waitTicks();
            if(epoch!==pauseEpoch)return true;
            if(Math.hypot(p.getX()-x,p.getZ()-z)>0.5)
                throw new FatalRunError("Unexpected displacement on the basin step at "+location());
            // Release Space on the first forward movement past the lip.
            // Normal water steering finishes the approach without jumping.
            if(p.getZ()>contactZ+0.005 && p.getY()>=upper-0.05)return true;
        }
        throw new Error("Could not cross the basin step at Z="+edge);
    } finally {releaseInputs();crossingBasinStep=false;}
}
function walkBasinTo(x,z,pillarTransfer=false) {
    // The basin is flowing water, not the dry melon walkway. One-tick input
    // followed by five idle ticks cannot reliably oppose its current.
    atGround();releaseInputs();
    const tx=x+0.5,tz=z+0.5;
    const pole=treePlan[currentIndex];
    // Include the return before a deposit and the walk to the upstream
    // staging point. The passive drift sweep itself never calls this walker.
    const returning=!pillarTransfer && pole && ((x===pole.x && z===pole.z) ||
        (elevatorActive && !driftSweepActive && Math.hypot(x-pole.x,z-pole.z)<=1));
    let sx=p.getX(),sz=p.getZ();
    if(!onAllowedRoute(tx,tz,0.02))throw new FatalRunError("Basin movement target outside the configured route.");
    let lastX=sx,lastZ=sz,vx=0,vz=0,closest=Infinity,stalled=0;
    function restartSegment() {
        releaseInputs();
        sx=lastX=p.getX();sz=lastZ=p.getZ();vx=0;vz=0;closest=Infinity;stalled=0;
    }
    try {
        for(let tick=0;tick<1800;tick++) {
            atGround();
            const px=p.getX(),pz=p.getZ(),ex=tx-px,ez=tz-pz,distance=Math.hypot(ex,ez);
            const dx=tx-sx,dz=tz-sz,length2=dx*dx+dz*dz;
            const t=length2===0?0:Math.max(0,Math.min(1,((px-sx)*dx+(pz-sz)*dz)/length2));
            if(Math.hypot(px-sx-t*dx,pz-sz-t*dz)>(pillarTransfer?0.7:0.35))
                throw new FatalRunError("Movement displaced from the basin route at "+location());
            // Travel/staging needs a crossing point, not zero residual velocity.
            // The elevator's next phase deliberately uses the water's motion.
            if(distance<=(pillarTransfer?treeCenterTolerance:WALK_ARRIVAL_RADIUS)) {
                log("DEBUG",()=>"Basin arrival at "+location()+"; error="+distance.toFixed(3)+", speed="+Math.hypot(vx,vz).toFixed(3));
                return;
            }
            if(distance<closest-0.015){closest=distance;stalled=0;}else stalled++;
            if(stalled>=100)throw new Error("Basin movement stalled toward "+tx+","+tz+" at "+location());
            if((pillarTransfer || returning) && farm.basin && tick>1 && Math.abs(vz)<0.003 &&
                recoverBasinStep(tz,returning?pole:null)) {
                restartSegment();continue;
            }
            if(p.getFoodLevel()<16){
                maintainFood();lastX=p.getX();lastZ=p.getZ();vx=0;vz=0;
                if(pillarTransfer && p.getFoodLevel()>=16){restartSegment();continue;}
            }
            // Measured velocity predicts coasting; keep normal walking authority
            // in water and steer against impending overshoot/current every tick.
            // Follow a short point on the approved segment, rather than aiming
            // several blocks away while a cardinal current pushes sideways.
            // This is ordinary approach travel; passive sweeps send no steering.
            const lead=length2===0?1:Math.min(1,t+0.35/Math.sqrt(length2));
            const ax=sx+lead*dx-p.getX()-3*vx,az=sz+lead*dz-p.getZ()-3*vz;
            setKey("key.sprint",false);setKey("key.sneak",false);
            if(Math.hypot(ax,az)>0.01) {
                p.lookAt(p.getX()+ax,p.getY()+1.62,p.getZ()+az);
                setKey("key.forward",true);
            }else setKey("key.forward",false);
            const epoch=pauseEpoch;
            waitTicks();
            vx=p.getX()-lastX;vz=p.getZ()-lastZ;lastX=p.getX();lastZ=p.getZ();
            if(pillarTransfer && epoch!==pauseEpoch){restartSegment();continue;}
            if(pillarTransfer && Math.hypot(vx,vz)>0.5)
                throw new FatalRunError("Unexpected displacement between cocoa pillars at "+location());
        }
        throw new Error("Basin movement timed out at "+location());
    } finally {releaseInputs();}
}
function walkTo(x,z,returningToSavedPosition=false,pillarTransfer=false) {
    const target={getX:()=>x+0.5,getZ:()=>z+0.5,getY:()=>p.getY()};
    checkFarmPosition(target);
    if(p.getY()>farm.groundYMax+0.3 && !topPositioning)
        throw new FatalRunError("Ordinary travel is restricted to the basin; top centering must stay on its pole.");
    // OneReplant V8.10 recovery staging: released-input reset, slower local
    // correction/backoff, then a released-input local retry hold with progress kept.
    let cycles=0;
    while(true) {
        for(let attempt=0;attempt<3;attempt++) {
            try { if(inCollectionBasin())walkBasinTo(x,z,pillarTransfer);else walkAttempt(x,z,returningToSavedPosition);return; }
            catch(error) {
                releaseInputs();
                if(isRunInterruption(error)||error instanceof SupplyNeededError) throw error;
                log("INFO","Movement retry "+(attempt+1)+"/3 to "+x+","+z+" at "+location()+": "+error);
                closeOpenScreen();waitTicks(attempt===1?12:6);
                const distance=Math.hypot(p.getX()-x-0.5,p.getZ()-z-0.5);
                if(attempt===1 && distance<=0.75) {
                    const origin={x:p.getX()-0.5,z:p.getZ()-0.5};
                    const span=Math.hypot(origin.x-x,origin.z-z);
                    if(span>0.02) {
                        const bx=origin.x+(origin.x-x)/span*0.2,bz=origin.z+(origin.z-z)/span*0.2;
                        if(onAllowedRoute(bx+0.5,bz+0.5,0.02)) {
                            try { if(inCollectionBasin())walkBasinTo(bx,bz);else walkAttempt(bx,bz); }
                            catch(backoffError) {if(isRunInterruption(backoffError))throw backoffError;}
                        }
                    }
                }
                if(attempt===2 && distance>0.75) throw new Error("Movement failed after three attempts: "+error);
            }
        }
        log("INFO","Local positioning still unresolved; retaining this waypoint and waiting with inputs released (cycle "+(++cycles)+"). Hold F9 to pause; no logout for this adjustment.");
        releaseInputs();waitTicks(200);
    }
}
function walkRoute(route) { for (const point of route) walkTo(point.x,point.z); }
function equipBeans() {
    releaseInputs(); closeOpenScreen(); waitTicks();
    const inventory = Player.openInventory();
    const slots = carriedSlots(inventory).filter(slot => itemId(inventory.getSlot(slot)) === COCOA_ID && inventory.getSlot(slot).getCount() > 0)
        .sort((a,b) => inventory.getSlot(b).getCount()-inventory.getSlot(a).getCount());
    if (!slots.length) throw new SupplyNeededError("beans","Out of cocoa beans for replanting");
    if (slots[0] !== 36) inventory.swapHotbar(slots[0],0);
    inventory.setSelectedHotbarSlotIndex(0);
    for (let tick=0;tick<10;tick++) {
        waitTicks();
        const fresh=Player.openInventory();
        if (fresh.getSelectedHotbarSlotIndex()===0 && itemId(fresh.getSlot(36))===COCOA_ID && fresh.getSlot(36).getCount()>0) return;
    }
    throw new Error("Cocoa beans did not reach selected hotbar slot 1. No column use was sent.");
}
function checkInventoryDropSpot() {
    atGround();checkFarmPosition();
    const trip=inventoryDropTrip;
    if(trip===null)throw new Error("No active cocoa deposit spot.");
    if(trip.driftLast===undefined) {
        // Retain the strict contract for legacy callers without a bounded drift batch.
        if(!atBlockCenter(trip.x,trip.z))throw new Error("Player left the cocoa lodestone drop spot.");
        return;
    }
    for(const key of ["key.forward","key.back","key.left","key.right","key.jump","key.sprint","key.sneak"])
        if(heldKeys.has(key))throw new FatalRunError("Movement input was held during passive cocoa disposal.");
    const x=p.getX(),z=p.getZ();
    if(Math.hypot(x-trip.driftLast.x,z-trip.driftLast.z)>0.5)
        throw new FatalRunError("Unexpected displacement during the drifting cocoa deposit.");
    trip.driftLast={x,z};
    if(activeTicks-trip.startedTick>600)throw new Error("Cocoa deposit exceeded its bounded active-time window.");
}
function discardInventoryItems(requireSpace) {
    // Cocoa is both the harvest and planting item. Retain one consolidated stack.
    const inventory=Player.openInventory();
    const slots=carriedSlots(inventory).filter(slot=>itemId(inventory.getSlot(slot))===COCOA_ID)
        .sort((a,b)=>inventory.getSlot(b).getCount()-inventory.getSlot(a).getCount());
    let reserve=BEANS_TO_KEEP;
    for (const slot of slots) {
        const count=Player.openInventory().getSlot(slot).getCount();
        const keep=Math.min(reserve,count); reserve-=keep;
        if (keep===0) dropInventoryItem(slot,true);
        else for(let excess=count-keep;excess>0;excess--) dropInventoryItem(slot,false);
    }
    const free=freeInventorySlots(Player.openInventory());
    inventoryWasFull=free===0;
    log("INFO", "Cocoa deposit complete. Free slots="+free+"; retained beans="+countBeans(Player.openInventory())+".");
    if(requireSpace && free<FREE_SLOTS_AFTER_CLEANUP)
        throw new Error("Cleanup left only "+free+" free slots. Need "+FREE_SLOTS_AFTER_CLEANUP+"; unrelated cargo and supplies were retained.");
}
function dumpCocoa(requireSpace = inventoryWasFull) {
    releaseInputs();
    const tree=treePlan[currentIndex];
    atGround();
    if(!atBlockCenter(tree.x,tree.z)) throw new Error("Return to the current lodestone before depositing cocoa.");
    inventoryDropTrip={x:tree.x,z:tree.z,dropYaw:45+90*tree.stone,driftLast:{x:p.getX(),z:p.getZ()},startedTick:activeTicks};
    try {
        for(let attempt=1; ;attempt++) {
            try { discardInventoryItems(requireSpace); break; }
            catch(error) {
                if(isRunInterruption(error) || attempt>=INVENTORY_TRIP_RETRY_LIMIT) throw error;
                log("INFO","Cocoa deposit retry "+attempt+": "+error); releaseInputs(); waitTicks(20);
            }
        }
    } finally { releaseInputs(); inventoryDropTrip=null; }
}
// Retrace this profile's route to the first tree, including any flat-farm corners.
function routeToFirst(index) {
    const route=[];
    for(let i=index-1;i>=0;i--) {
        const forward=[treePlan[i],...treePlan[i].next];
        route.push(...forward.slice(0,-1).reverse().map(point=>({x:point.x,z:point.z})));
    }
    return route;
}
function supplyCarriedStacks(inventory) {
    const stacks = carriedSlots(inventory).map((slot) => inventory.getSlot(slot));
    if (Array.from(inventory.getSlots("offhand")).length === 0) {
        const player = Player.getPlayer();
        if (player != null && typeof player.getOffHand === "function") stacks.push(player.getOffHand());
    }
    return stacks;
}
function readSupplyStock(inventory) {
    const stacks=supplyCarriedStacks(inventory);
    return {
        beans:stacks.reduce((sum,stack)=>sum+(itemId(stack)===COCOA_ID?stack.getCount():0),0),
        food:stacks.reduce((sum,stack)=>sum+(FOOD_RANK.has(itemId(stack))?stack.getCount():0),0),
    };
}
function openSupplyChest() {
    if(!farm.supply) throw new SupplyNeededError("supplies","No supply chest is configured; bring carried food/beans or fill supply placeholders.");
    const stand=farm.supply.route[farm.supply.route.length-1];
    atGround();
    if(!atBlockCenter(stand.x,stand.z)) throw new FatalRunError("Not at the configured supply stand");
    closeOpenScreen(); releaseInputs();
    p.lookAt(farm.supply.aim.x,farm.supply.aim.y,farm.supply.aim.z); waitTicks(lagTick);
    p.interact(); waitTicks(lagTick);
    if(!["3 Row Chest","6 Row Chest"].includes(String(Player.openInventory().getType()))) throw new Error("Supply chest did not open.");
}
function refillSupplies() {
    const targets={beans:BEANS_TO_KEEP,food:FOOD_TO_KEEP};
    refillingSupplies=true;
    try {
        openSupplyChest();
        let chest=Player.openInventory();
        const type=String(chest.getType()),size={"3 Row Chest":27,"6 Row Chest":54}[type];
        for(let slot=0;slot<size;slot++) {
            chest=Player.openInventory();
            if(String(chest.getType())!==type) throw new Error("Supply chest closed before transfer finished.");
            const stack=chest.getSlot(slot),id=itemId(stack);
            const kind=id===COCOA_ID?"beans":FOOD_RANK.has(id)?"food":null;
            if(kind===null || stack.getCount()<=0) continue;
            const before=readSupplyStock(chest)[kind];
            if(before>=targets[kind]) continue; // Reserve goals are advisory, as in V6.20.
            chest.quick(slot);
            let increased=false;
            for(let tick=0;tick<10;tick++) {
                waitTicks(); chest=Player.openInventory();
                if(String(chest.getType())!==type) throw new Error("Supply chest closed while confirming a withdrawal.");
                if(readSupplyStock(chest)[kind]>before) { increased=true;break; }
            }
            if(!increased) log("INFO","No confirmed "+kind+" withdrawal from chest slot "+slot+"; checking remaining stock.");
        }
        const stock=readSupplyStock(Player.openInventory());
        log("INFO","Supply check: beans="+stock.beans+", food="+stock.food+"; reserve goals are advisory.");
        return stock;
    } finally {
        closeOpenScreen();
        try { observeInventory(); } finally { refillingSupplies=false; }
    }
}
function resupplyIfNeeded() {
    const stock=readSupplyStock(Player.openInventory());
    if(stock.beans>0 && stock.food>0) return; // No index-only or low-reserve detour.
    if(farm.supply==null) throw new SupplyNeededError("supplies","Carried cocoa beans or supported food depleted. Configure supply waypoints or bring replacements.");
    atGround(); releaseInputs();
    const origin=treePlan[currentIndex],route=[...routeToFirst(currentIndex),...farm.supply.route];
    const reverse=[{x:origin.x,z:origin.z},...route].slice(0,-1).reverse();
    servicingSupplies=true;
    try {
        walkRoute(route);
        let result;
        for(let attempt=1; ;attempt++) {
            try { result=refillSupplies();break; }
            catch(error) {
                if(isRunInterruption(error)||attempt>=INVENTORY_TRIP_RETRY_LIMIT) throw error;
                log("INFO","Supply chest retry "+attempt+": "+error); releaseInputs();waitTicks(20);
            }
        }
        walkRoute(reverse);
        if(result.beans===0 || result.food===0) throw new SupplyNeededError("supplies","Configured supply chest has no confirmed essential replacement.");
    } finally { releaseInputs(); servicingSupplies=false; }
}
function prepareTreeWork() {
    releaseInputs();
    // Upper starts are productive. Descend first only if real service is needed.
    const stock=readSupplyStock(Player.openInventory());
    const needsService=inventoryWasFull || stock.beans===0 || stock.food===0 || p.getFoodLevel()<16;
    if(p.getY()>farm.groundYMax+0.3 && needsService) takeColumnElevator(true);
    if(p.getY()<=farm.groundYMax+0.3) {
        atGround();
        if(inventoryWasFull)dumpCocoa(true);
        resupplyIfNeeded();eatAtSafeGroundSpot();resupplyIfNeeded();
    }
    equipBeans();
}
function mealSpot(tree) {
    // One-block cardinal steps from the current known ground lodestone. Prefer the
    // next source-route direction, then another in-bounds non-elevator neighbor.
    const next = tree.next[0];
    const candidates = [];
    if (next) {
        if (next.x !== tree.x) candidates.push({x:tree.x+Math.sign(next.x-tree.x),z:tree.z});
        else if (next.z !== tree.z) candidates.push({x:tree.x,z:tree.z+Math.sign(next.z-tree.z)});
    }
    candidates.push({x:tree.x+1,z:tree.z},{x:tree.x-1,z:tree.z},{x:tree.x,z:tree.z+1},{x:tree.x,z:tree.z-1});
    for (const point of candidates) {
        if (treePlan.some(other => Math.abs(point.x-other.x)<=0.8 && Math.abs(point.z-other.z)<=0.8)) continue;
        try {
            checkFarmPosition({getX:()=>point.x+0.5,getZ:()=>point.z+0.5,getY:()=>p.getY()});
            return point;
        } catch (error) { if (!(error instanceof FatalRunError)) throw error; }
    }
    throw new FatalRunError("No configured safe ground meal step beside this lodestone.");
}
function eatAtSafeGroundSpot() {
    if (p.getFoodLevel() >= 16 || !onElevatorFootprint()) { eat(); return; }
    atGround();
    const origin=treePlan[currentIndex],spot=mealSpot(origin);
    const previousMealActive=mealActive;mealActive=true;
    try {
        // This is already the dedicated meal route. Do not recursively start a
        // travel meal midway through its approach while water moves the player.
        walkTo(spot.x,spot.z);
        if (onElevatorFootprint()) throw new FatalRunError("Meal position still overlaps a cocoa elevator.");
        eat();
        walkTo(origin.x,origin.z);
    } finally {mealActive=previousMealActive;}
}
function takeLegacyColumnElevator(down=false) {
    const tree=treePlan[currentIndex],wasActive=columnActive;
    const arrived=()=>down?p.getY()>=farm.yGround-0.3&&p.getY()<=farm.groundYMax+0.3:Math.abs(p.getY()-farm.columnTopY)<=0.3;
    if(arrived()) return; // Starting on top or a delayed success never sends another up pulse.
    if(!down && inCollectionBasin() && !atBlockCenter(tree.x,tree.z))walkTo(tree.x,tree.z);
    if(!atBlockCenter(tree.x,tree.z)) throw new FatalRunError("Center on the cocoa lodestone before an elevator transfer.");
    if(!down)atGround();
    const sourceY=p.getY(),yaw=p.getYaw(),pitch=p.getPitch();
    const atSource=()=>down?Math.abs(p.getY()-sourceY)<=1.5:p.getY()>=farm.yGround-0.3&&p.getY()<=farm.groundYMax+0.3;
    columnActive=true;elevatorActive=true;
    levelShiftStage=down?"column elevator down":"column elevator up";
    try {
        for(let attempt=1;attempt<=6;attempt++) {
            releaseInputs();
            let stable=0;
            // Reconcile before activation and after pauses/delayed server updates.
            for(let tick=0;tick<5;tick++){waitTicks();stable=arrived()?stable+1:0;}
            if(stable===5)return;
            if(!atSource())throw new FatalRunError("Elevator left its source without a confirmed destination at "+location());
            if(!down && inCollectionBasin()) {
                // The five reconciliation ticks and ordinary setup can drift in
                // water. Re-center immediately before the intended jump/click.
                walkTo(tree.x,tree.z);
                if(!atBlockCenter(tree.x,tree.z,0.2))throw new FatalRunError("Basin drift prevented centered elevator activation.");
            }
            if(attempt<=2) {
                const key=down?"key.sneak":"key.jump";
                setKey(key,true);
                try {for(let tick=0;tick<attempt;tick++){waitTicks();if(arrived())break;}}
                finally {setKey(key,false);}
            } else {
                // Established OneTree fallback: both look down, left-click up/right-click down.
                p.lookAt(yaw,90);waitTicks(3);
                const key=down?"key.use":"key.attack";
                setKey(key,true);try{waitTicks();}finally{setKey(key,false);}
            }
            stable=0;
            for(let tick=0;tick<80;tick++) {
                waitTicks();stable=arrived()?stable+1:0;
                if(stable>=5){log("INFO","Cocoa elevator arrived "+(down?"in basin":"at top")+" at "+location());return;}
            }
            if(!atSource())throw new FatalRunError("Unconfirmed elevator height at "+location());
            if(attempt<6){log("INFO","Elevator retry "+attempt+"/5 at "+location());releaseInputs();waitTicks(10);}
        }
        throw new FatalRunError("Column elevator did not reach "+(down?"the basin":"top feet Y="+farm.columnTopY)+" after six attempts at "+location());
    } finally {releaseInputs();elevatorActive=false;columnActive=wasActive;p.lookAt(yaw,pitch);}
}
function measureBasinFlow() {
    atGround();releaseInputs();
    const epoch=pauseEpoch;
    // Let prior walking momentum decay before sampling only passive motion.
    waitTicks(10);
    const x=p.getX(),z=p.getZ();
    waitTicks(20);
    if(epoch!==pauseEpoch)throw new DriftSetupError("Pause interrupted current measurement; measuring again.");
    atGround();
    const dx=(p.getX()-x)/20,dz=(p.getZ()-z)/20;
    const axis=Math.abs(dx)>=Math.abs(dz)?"x":"z";
    const dominant=axis==="x"?dx:dz,minor=axis==="x"?dz:dx,rate=Math.abs(dominant);
    if(rate<0.002)throw new DriftSetupError("No measurable water current; no direction guessed.");
    if(rate<3*Math.abs(minor))throw new DriftSetupError("Current measurement is not clearly north/south or east/west; resampling.");
    const sign=Math.sign(dominant),direction=axis==="x"?(sign>0?"east":"west"):(sign>0?"south":"north");
    log("INFO","Measured basin flow "+direction+", about "+(rate*20).toFixed(3)+" blocks/second.");
    return {axis,sign,rate};
}
function confirmDriftAscent() {
    releaseInputs();
    let stable=0;
    for(let tick=0;tick<80;tick++) {
        waitTicks();stable=Math.abs(p.getY()-farm.columnTopY)<=0.3?stable+1:0;
        if(stable>=5){log("INFO","Drift sweep reached the upper lodestone at "+location());return;}
    }
    throw new FatalRunError("Upward movement did not settle on the expected cocoa top.");
}
function driftOntoLodestone() {
    const tree=treePlan[currentIndex],wasActive=columnActive;
    if(Math.abs(p.getY()-farm.columnTopY)<=0.3)return;
    atGround();columnActive=true;elevatorActive=true;
    const aboveBasin=()=>p.getY()>farm.groundYMax+2; // Reject ordinary small water-jump bobbing as teleport success.
    try {
        for(let attempt=0;attempt<3;attempt++) {
            levelShiftStage="current measurement / upstream staging";
            let flow;
            try {flow=measureBasinFlow();}
            catch(error) {
                releaseInputs();
                if(!(error instanceof DriftSetupError))throw error;
                if(attempt===2)throw new FatalRunError("Could not measure a usable cardinal current: "+error);
                log("INFO","Current measurement retry "+(attempt+1)+"/2: "+error);continue;
            }
            // For northward flow a step immediately south of this pole caps
            // upstream travel at 0.50 - 0.30 = 0.20 blocks. At pillar 61
            // the old Z 1152.25 waypoint was behind the Z 1152 wall.
            const edgeIndex=farm.basin && flow.axis==="z" && flow.sign===-1 ?
                farm.basin.stepEdgesZ.indexOf(tree.z+1) : -1;
            const belowStep=edgeIndex>=0;
            const offset=belowStep ? 0.12 : DRIFT_UPSTREAM_OFFSETS[attempt];
            const x=tree.x-(flow.axis==="x"?flow.sign*offset:0);
            const z=tree.z-(flow.axis==="z"?flow.sign*offset:0);
            checkFarmPosition({getX:()=>x+0.5,getZ:()=>z+0.5,getY:()=>p.getY()});
            const setupEpoch=pauseEpoch;
            // One ordinary approach to the upstream point. Never center on the
            // lodestone first and never micro-correct during the passive sweep.
            walkTo(x,z);releaseInputs();
            // A landing on the higher floor can reach the X/Z tolerance
            // while still dropping. Let the current carry us off the edge.
            const lowerY=farm.groundYMax-edgeIndex-1;
            const lowerHeightTolerance=0.12; // Same as the step contact check.
            if(belowStep) {
                for(let tick=0;tick<24 && setupEpoch===pauseEpoch &&
                    (p.getY()>lowerY+lowerHeightTolerance || p.getZ()>tree.z+0.71);tick++)waitTicks();
            }
            if(setupEpoch!==pauseEpoch){log("INFO","Upstream setup paused; starting a fresh measurement.");continue;}
            const goal=flow.axis==="x"?tree.x+0.5:tree.z+0.5;
            const crossGoal=flow.axis==="x"?tree.z+0.5:tree.x+0.5;
            const along=()=>flow.sign*((flow.axis==="x"?p.getX():p.getZ())-goal);
            const cross=()=>Math.abs((flow.axis==="x"?p.getZ():p.getX())-crossGoal);
            const upstream=-along();
            if(belowStep) {
                // With the 0.14 approach tolerance the first sample can be
                // just downstream of center. Pulse only on the intended pad.
                if(Math.abs(p.getY()-lowerY)>lowerHeightTolerance || upstream< -0.03 || upstream>0.21 || cross()>0.2) {
                    log("INFO","Lower lodestone approach missed the pad; measuring again.");continue;
                }
                log("INFO","At the lower lodestone below Z="+(tree.z+1)+"; starting jump pulses on pillar "+(currentIndex+1)+".");
            } else if(upstream<0.5||upstream>1||cross()>0.2) {
                log("INFO","Upstream setup missed its 0.5–1 block / crossing-line window; retrying the pass.");continue;
            }
            if(!belowStep)log("INFO","Drifting "+upstream.toFixed(2)+" blocks over the lodestone; jump pulse every "+DRIFT_PULSE_TICKS+" ticks.");
            const epoch=pauseEpoch;
            const deadline=Math.min(600,Math.max(60,Math.ceil((upstream+0.8)/flow.rate)+40));
            driftSweepActive=true;levelShiftStage="passive lodestone sweep";
            let interrupted=false;
            try {
                for(let tick=0;tick<deadline;tick++) {
                    if(aboveBasin()){setKey("key.jump",false);confirmDriftAscent();return;}
                    if(epoch!==pauseEpoch){interrupted=true;break;}
                    if(cross()>0.35)break;
                    if(along()>0.75)break; // Missed this crossing; stage another upstream pass.
                    if(tick%DRIFT_PULSE_TICKS===0) {
                        setKey("key.jump",true);
                        try{waitTicks();}finally{setKey("key.jump",false);}
                    }else waitTicks();
                    // Fresh post-tick Y observation releases every key on the
                    // first detected ascent; no second jump is sent on top.
                    if(aboveBasin()){setKey("key.jump",false);confirmDriftAscent();return;}
                }
            } finally {releaseInputs();driftSweepActive=false;}
            log("INFO",interrupted?"Sweep paused; remeasuring before a new passive pass.":"Lodestone crossing missed; preparing another upstream sweep.");
        }
        throw new FatalRunError("Three upstream drift passes did not confirm cocoa elevator ascent.");
    } finally {releaseInputs();driftSweepActive=false;elevatorActive=false;columnActive=wasActive;}
}
function takeColumnElevator(down=false) {
    if(!down && farm.columnTopY!==undefined)return driftOntoLodestone();
    return takeLegacyColumnElevator(down);
}
function waitForPodLanding(startY,maxDrop=1.75,requireDrop=true) {
    releaseInputs();
    let lastY=p.getY(),stable=0,dropped=!requireDrop||startY-lastY>0.03;
    for(let tick=0;tick<100;tick++) {
        waitTicks();
        const y=p.getY();
        dropped=dropped||startY-y>0.03;
        if(y>=farm.yGround-0.3 && y<=farm.groundYMax+0.3) {
            stable=Math.abs(y-lastY)<0.002?stable+1:0;
            if(stable>=3)return;
        } else {
            // The checked-click fallback can also reach the last pod. Allow
            // its fall to continue into the pool, with Use already released.
            const poolApproach=farm.columnTopY!==undefined && y<=FINAL_POD_ZONE_Y;
            if(startY-y>maxDrop && !poolApproach)
                throw new FatalRunError("Missing close cocoa support during the landing hand-off at "+location());
            stable=dropped&&Math.abs(y-lastY)<0.002?stable+1:0;
            if(stable>=3) {
                if(farm.columnTopY!==undefined && requireDrop && Math.abs(startY-y-1)>0.04)
                    throw new FatalRunError("Cocoa support hand-off was not one block at "+location());
                return;
            }
        }
        lastY=y;
    }
    throw new Error("A supported cocoa landing was not confirmed at "+location());
}
function reachLegacyTopColumn(direction) {
    levelShiftStage="supported top approach "+direction;
    p.lookAt(90*direction,90);
    const initialY=p.getY();
    let stepped=false;
    for(let tick=0;tick<160;tick++) {
        setKey("key.forward",true);
        try{waitTicks();}finally{setKey("key.forward",false);}
        if(farm.columnTopY!==undefined?p.getY()<initialY-0.03:p.getY()>initialY+0.1){stepped=true;break;}
        waitTicks();
        if(farm.columnTopY!==undefined && p.getY()<initialY-0.03){stepped=true;break;}
    }
    if(!stepped)throw new Error("Column ascent stalled at "+location());
    if(farm.columnTopY!==undefined)waitForPodLanding(initialY,1.75,true);
    // Creep to the edge while the first mature pod is STILL intact. V1.5
    // harvested it before this positioning and could join several drops together.
    const firstLanding=p.getY();
    setKey("key.sneak",true);setKey("key.forward",true);
    let stable=false;
    try {
        for(let tick=0;tick<100;tick++) {
            const x=p.getX(),z=p.getZ();waitTicks();
            if(Math.abs(p.getY()-firstLanding)>0.1)
                throw new FatalRunError("Left the intact top pod while positioning its edge.");
            if(tick>=2 && Math.hypot(p.getX()-x,p.getZ()-z)<0.001){stable=true;break;}
        }
    } finally {releaseInputs();}
    if(!stable)throw new Error("Could not settle on the intact cocoa pod edge");
    waitForPodLanding(p.getY(),1.75,false);
    p.lookAt(direction*90+180,83);requireSelectedBeans();
    const before=p.getY();
    Player.getInteractionManager().interact();
    waitForPodLanding(before,1.75,true);
    log("DEBUG","Supported top hand-off completed at "+location());
}
function cocoaColumnPose(direction) {
    const tree=treePlan[currentIndex],yaw=direction*Math.PI/2;
    const dx=p.getX()-tree.x-0.5,dz=p.getZ()-tree.z-0.5;
    return {along:-Math.sin(yaw)*dx+Math.cos(yaw)*dz,cross:Math.abs(Math.cos(yaw)*dx+Math.sin(yaw)*dz)};
}
function checkTopPodPose(direction) {
    const pose=cocoaColumnPose(direction);
    if(pose.along>COCOA_STANCE.MAX || pose.along<0.6 || pose.cross>COCOA_STANCE.CROSS)
        throw new FatalRunError("Left the bounded top-pod approach at "+location());
    return pose;
}
function landOnFirstPod(direction,startY) {
    releaseInputs();
    let lastY=p.getY(),lastAlong=cocoaColumnPose(direction).along,outward=0.1,stable=0;
    try {
        for(let tick=0;tick<100;tick++) {
            const pose=checkTopPodPose(direction);
            // Counter only residual outward motion after stepping off. Never
            // crouch on the upper elevator or keep walking out into empty air.
            setKey("key.back",pose.along>=0.92 && outward>0.008);
            waitTicks();
            const next=checkTopPodPose(direction),y=p.getY();
            outward=next.along-lastAlong;lastAlong=next.along;
            if(startY-y>1.75)throw new FatalRunError("Missing close cocoa support during the first-pod landing at "+location());
            stable=y<startY-0.3 && Math.abs(y-lastY)<0.002 && Math.abs(outward)<0.003?stable+1:0;
            lastY=y;
            if(stable>=3)return;
        }
        throw new Error("First cocoa pod did not settle at "+location());
    } finally {releaseInputs();}
}
function checkHarvestStance(direction) {
    const pose=checkTopPodPose(direction);
    if(pose.along<COCOA_STANCE.MIN)
        throw new FatalRunError("Cocoa harvest stance still overlaps young-pod support at "+location());
    return pose;
}
function positionOnFirstPod(direction) {
    const y=p.getY();
    const check=()=>{
        const pose=checkTopPodPose(direction);
        if(Math.abs(p.getY()-y)>0.1)throw new FatalRunError("Left the intact first cocoa pod while positioning.");
        return pose;
    };
    try {
        setKey("key.sneak",true);
        for(let pulse=0;pulse<40;pulse++) {
            const pose=check();
            if(pose.along>=COCOA_STANCE.ARRIVE_MIN && pose.along<=COCOA_STANCE.ARRIVE_MAX)break;
            const key=pose.along<COCOA_STANCE.TARGET?"key.forward":"key.back";
            setKey(key,true);try{waitTicks();check();}finally{setKey(key,false);}
            for(let tick=0;tick<6;tick++){waitTicks();check();}
            if(pulse===39)throw new Error("First-pod positioning stalled before clearing young support.");
        }
    } finally {releaseInputs();}
    let previous=cocoaColumnPose(direction).along,stable=0;
    for(let tick=0;tick<30;tick++) {
        waitTicks();const pose=checkHarvestStance(direction);check();
        stable=pose.along>=COCOA_STANCE.ARRIVE_MIN && pose.along<=COCOA_STANCE.ARRIVE_MAX &&
            Math.abs(pose.along-previous)<0.003?stable+1:0;
        previous=pose.along;if(stable>=3)return;
    }
    throw new Error("First cocoa pod did not hold its differential-support stance.");
}

function reachTopColumn(direction) {
    if(farm.columnTopY===undefined)return reachLegacyTopColumn(direction);
    levelShiftStage="bounded top approach "+direction;
    p.lookAt(90*direction,90);releaseInputs();
    const initialY=p.getY();let stepped=false;
    for(let pulse=0;pulse<40 && !stepped;pulse++) {
        setKey("key.forward",true);try{waitTicks();}finally{setKey("key.forward",false);}
        stepped=p.getY()<initialY-0.03;
        // V1.6 used one release tick, accumulating momentum. Restore the
        // source's ten-tick coast, checking each tick so the first drop brakes.
        for(let tick=0;tick<10 && !stepped;tick++) {
            waitTicks();stepped=p.getY()<initialY-0.03;
        }
    }
    if(!stepped)throw new Error("Column ascent stalled at "+location());
    landOnFirstPod(direction,initialY);
    positionOnFirstPod(direction);
    // The first pod is still intact. V1.8 tried interact() in the turn tick
    // and waited for a landing even if that interaction did nothing.
    const pose=checkHarvestStance(direction);
    log("DEBUG","First pod supported at outward offset "+pose.along.toFixed(3)+" at "+location());
}

function clickCocoaPod(direction,supportY,aim) {
    if(farm.columnTopY!==undefined) {
        if(aim) {
            p.lookAt(direction*90+180,COCOA_STANCE.PITCH);
            waitTicks(COCOA_AIM_TICKS);
        }
        checkReset();
        if(KeyBind.getPressedKeys().contains(PAUSE_KEY))pauseRun();
        // Keep the original height through retries. A late server response
        // during aim or backoff belongs to the previous click.
        if(p.getY()<supportY-0.03)return true;
        if(Math.abs(p.getY()-supportY)>0.03)
            throw new FatalRunError("Left cocoa support before right-click at "+location());
        checkHarvestStance(direction);
    }
    requireSelectedBeans();
    setKey("key.use",true);
    try{waitTicks();}finally{setKey("key.use",false);}
    log("DEBUG",()=>"Cocoa right-click at feet Y="+supportY.toFixed(2)+", column "+direction);
    for(let tick=0;tick<COCOA_RESPONSE_TICKS && p.getY()>=supportY-0.03;tick++)waitTicks();
    return p.getY()<supportY-0.03;
}

function catchFastDescent() {
    // Emergency brake only. Let an intact pod catch the player without
    // cutting further supports. A fall straight to the pool is also valid.
    setKey("key.use",false);
    let previous=p.getY(),stable=0;
    for(let tick=0;tick<100;tick++) {
        waitTicks();
        if(inCollectionBasin())return;
        const y=p.getY();
        stable=Math.abs(y-previous)<0.002?stable+1:0;
        if(stable>=3)return;
        previous=y;
    }
    throw new FatalRunError("Uncontrolled cocoa descent did not settle at "+location());
}
function holdCocoaUse(direction) {
    // No per-pod release or landing wait after the three verified drops.
    // At pole 142 the last pod was near Y103 and the water caught us at Y94.
    // Passing Y101.64 on that fall is normal, even without another support.
    levelShiftStage="continuous cocoa harvest "+direction;
    let lastProgressY=p.getY(),lastPodY=lastProgressY,stalled=0,retries=0;
    try {
        for(let tick=0;!inCollectionBasin();tick++) {
            if(tick>=2400)throw new Error("Continuous cocoa descent timed out at "+location());
            checkReset();
            checkHarvestStance(direction);
            if(!heldKeys.has("key.use")) {
                requireSelectedBeans();
                setKey("key.use",true);
                log("DEBUG","Holding cocoa Use at "+location());
            }
            // waitTicks checks the selected slot, player, farm bounds and controls.
            // F9 releases Use. A resume has to pass the checks above again.
            waitTicks();
            if(inCollectionBasin())break;
            // A normal hold can cross two levels between contacts. In a
            // fast-repeat stress test it could also remove every support
            // ahead of the player. Brake only for an exceptional midair gap,
            // never for the open drop at the bottom of the column.
            const y=p.getY(),drop=lastPodY-y;
            if(y>FINAL_POD_ZONE_Y && drop>2.05) {
                catchFastDescent();
                if(inCollectionBasin())break;
                log("INFO","Rapid fall above the pool. Resuming with checked clicks at "+location());
                return false;
            }
            if(drop>0.9 && Math.abs(drop-Math.round(drop))<0.002)lastPodY=y;
            if(y<lastProgressY-0.03) {
                lastProgressY=y;stalled=0;retries=0;
            } else if(++stalled>=HELD_USE_STALL_TICKS) {
                setKey("key.use",false);
                if(++retries>=3)throw new Error("Held cocoa Use made no descent after three attempts at "+location());
                log("INFO","Continuous harvest retry "+retries+"/2 in place at "+location());
                p.lookAt(direction*90+180,COCOA_STANCE.PITCH);
                waitTicks(COCOA_AIM_TICKS);stalled=0;
            }
        }
    } finally {setKey("key.use",false);}
    return true;
}

function farmColumn(direction) {
    columnActive=true;
    try {
        if(farm.columnTopY !== undefined) takeColumnElevator();
        else {setKey("key.jump",true);waitTicks();setKey("key.jump",false);waitTicks(10);}
        for(let attempt=1;;attempt++) {
            try {reachTopColumn(direction);break;}
            catch(error) {
                releaseInputs();
                // Retry a blocked top approach only while still safely on the same
                // upper lodestone. A missed pod/descent is never replayed as a new jump.
                if(isRunInterruption(error)||!atUpperLodestone()||attempt>=3)throw error;
                log("INFO","Top approach retry "+attempt+"/2 on the same lodestone at "+location()+": "+error);
                topPositioning=true;
                try {walkTo(treePlan[currentIndex].x,treePlan[currentIndex].z);}
                finally {topPositioning=false;}
                waitTicks(20);
            }
        }
        levelShiftStage="harvest/replant column "+direction;
        let stalled=0,retries=0,supportY=p.getY(),confirmedDrops=0;
        for(let tick=0;p.getY()>farm.groundYMax+0.3;tick++) {
            if(tick>=2400)throw new Error("Column descent timed out at "+location());
            if(clickCocoaPod(direction,supportY,tick===0 || stalled>0 || retries>0)) {
                waitForPodLanding(supportY,1.75,true);
                supportY=p.getY();stalled=0;retries=0;
                if(farm.columnTopY!==undefined && !inCollectionBasin()) {
                    confirmedDrops++;
                    if(confirmedDrops===CHECKED_POD_DROPS) {
                        if(holdCocoaUse(direction))break;
                        // Only an abnormal fast fall above the pool gets here.
                        levelShiftStage="checked cocoa harvest "+direction;
                        supportY=p.getY();
                    }
                }
                continue;
            }
            if(tick===0 && farm.columnTopY!==undefined)
                log("INFO","First cocoa right-click had no drop. Retrying in place at "+location());
            if(++stalled>=10) {
                releaseInputs();
                if(++retries>=3)throw new Error("No cocoa drop after three right-click batches at "+location());
                log("INFO","Harvest retry "+retries+"/2 on the same supported column at "+location());
                waitTicks(20);equipBeans();
                if(farm.columnTopY===undefined)p.lookAt(direction*90+180,83);
                stalled=0;
            }
        }
        // Entering the basin band is not yet a confirmed landing. Release use and
        // wait for a stable feet height before any ground travel, meal or deposit.
        setKey("key.use",false);
        levelShiftStage="collection basin landing "+direction;
        let previous=p.getY(),stable=0,landed=false;
        for(let tick=0;tick<100;tick++) {
            waitTicks();
            const y=p.getY();
            if(y>=farm.yGround-0.3 && y<=farm.groundYMax+0.3 && Math.abs(y-previous)<0.02) stable++;
            else stable=0;
            previous=y;
            if(stable>=5) {landed=true;break;}
        }
        if(!landed) throw new FatalRunError("Column did not settle in the collection basin");
    } finally { releaseInputs();columnActive=false; }
    atGround();
    if(farm.columnTopY===undefined)waitTicks(5);
    else log("DEBUG","Column "+direction+" settled in the basin at "+location());
}
function farmTree() {
    const tree=treePlan[currentIndex];
    let finalDepositDone=false;
    for(columnDirection=-1;columnDirection<3;columnDirection++) {
        columnWork={index:currentIndex,direction:columnDirection,phase:"prepare"};
        prepareTreeWork();
        columnWork.phase="column";
        log("DEBUG","Tree "+currentIndex+" / column "+columnDirection+" at "+location());
        farmColumn(columnDirection);
        columnWork.phase="return";
        // Next-column ascent starts with upstream staging from the landing,
        // bypassing the old exact-centering return that stalled in water.
        if(inventoryWasFull || columnDirection===2)walkTo(tree.x,tree.z);
        if(inventoryWasFull) {
            dumpCocoa(true);
            if(columnDirection===2)finalDepositDone=true;
        }
    }
    columnWork=null;if(!finalDepositDone)dumpCocoa(false);completedTrees++;
    const position=tree.row===undefined?"line "+(tree.line+1)+", quadrant "+(tree.quadrant+1)+", lodestone "+(tree.stone+1):
        "row "+(tree.row+1)+"/"+(treePlan.length/farm.quadrantEast)+", pillar "+(tree.column+1)+"/"+farm.quadrantEast;
    log("INFO","Tree complete "+completedTrees+"; "+position+". Collected beans="+sessionBeans+".");
}
function moveToNextPillar() {
    const from=treePlan[currentIndex],next=treePlan[currentIndex+1];
    if(!next)return;
    if(farm.columnTopY===undefined){walkRoute(from.next);return;}
    // Begin from the actual post-deposit position. No visit to the previous
    // pole or to a glass-pane corner is required in the open pool.
    atGround();releaseInputs();
    const transition=from.row===next.row?"Along row ":"Turn north to row ";
    levelShiftStage=transition+(next.row+1)+", pillar "+(currentIndex+2)+" at X="+next.x+" Z="+next.z;
    log("INFO",levelShiftStage+" from "+location());
    walkTo(next.x,next.z,false,true);
    atGround();
    if(!atBlockCenter(next.x,next.z) || detectStart().index!==currentIndex+1)
        throw new FatalRunError("Did not reach the intended cocoa lodestone at "+location());
    // Only the existing next-column routine may measure flow and pulse jump.
}
function finalRunSummary(reason) {
    let cached=false;
    try {observeInventory();} catch(_) {cached=true;}
    const elapsed=Number.isFinite(startTime)?Math.max(0,Date.now()-startTime):0;
    const minutes=Math.max(elapsed/60000,1/60000);
    log("INFO","Final run summary ("+reason+"): collected cocoa beans="+sessionBeans+", beans/min="+(sessionBeans/minutes).toFixed(1)+", completed trees="+completedTrees+", time="+formatRemainingTime(elapsed)+(cached?"; last recorded totals":"")+".");
}
function detectStart(player=Player.getPlayer()) {
    if(player==null)throw new FatalRunError("Player is unavailable");
    const top=farm.columnTopY!==undefined&&Math.abs(player.getY()-farm.columnTopY)<=0.3;
    const bottom=player.getY()>=farm.yGround-0.3&&player.getY()<=farm.groundYMax+0.3;
    if(!top&&!bottom)throw new FatalRunError("Start on an upper feet-Y="+farm.columnTopY+" or bottom basin lodestone.");
    // A player's collision box may stand across a block edge. Choose the closest
    // pole whose footprint contains the feet; never choose a far grid point.
    let index=-1,best=Infinity;
    treePlan.forEach((tree,i)=>{
        const dx=Math.abs(player.getX()-tree.x-0.5),dz=Math.abs(player.getZ()-tree.z-0.5),distance=Math.hypot(dx,dz);
        if(dx<=0.7&&dz<=0.7&&distance<best){index=i;best=distance;}
    });
    if(index<0)throw new Error("Start on any configured cocoa lodestone, not between poles or on the service entrance.");
    return {index,top};
}
function start() {
    releaseInputs();closeOpenScreen();
    const selected=detectStart();currentIndex=selected.index;topPositioning=selected.top;
    try {observeDamage();if(selected.top)walkTo(treePlan[currentIndex].x,treePlan[currentIndex].z);}
    finally {topPositioning=false;}
    previousBeanCount=countBeans(Player.openInventory());
    inventoryWasFull=freeInventorySlots(Player.openInventory())===0;
    log("INFO","Starting "+VERSION+" at "+(selected.top?"upper":"bottom")+" lodestone "+(currentIndex+1)+" of "+treePlan.length+"; minimum log level="+MIN_LOG_LEVEL+"; food=OneTree/OneVine (below16, target16+).");
    while(currentIndex<treePlan.length) {
        levelShiftStage="tree "+(currentIndex+1);farmTree();
        levelShiftStage="lodestone transition";moveToNextPillar();currentIndex++;
    }
    log("INFO","Cocoa farm pass complete.");
}
function claimRunLock(lock, owner) {
    const registry = GlobalVars.getRaw();
    while (true) {
        const previous = registry.putIfAbsent(lock, owner);
        if (previous == null) return true;
        if (typeof previous.getMainThread !== "function")
            throw new Error("Unrecognized OneCocoa ownership flag; stop old scripts before starting.");
        const thread = previous.getMainThread();
        if (thread != null && thread.isAlive()) return false;
        if (registry.replace(lock, previous, owner)) {
            log("INFO", "Cleared stale ownership from a stopped OneCocoa run.");
            return true;
        }
    }
}

function run() {
    const lock = "oneCocoaRunning", owner = context.getCtx();
    if (!claimRunLock(lock, owner)) {
        const active = GlobalVars.getRaw().get(lock);
        const sameProfile = active != null && typeof active.getFile === "function" &&
            owner.getFile().equals(active.getFile()) && String(GlobalVars.getRaw().get(lock + ".profile")) === RUN_PROFILE;
        if (!sameProfile) log("INFO", "Another OneCocoa engine/configuration is active; stop it before switching.");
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
        if (error === restartRun) { reason = "reset"; log("INFO", "Pass reset. Press F8 from a ground lodestone to start fresh."); }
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
