/**
 * OneReplant V8.3 — long rows, wheat seed disposal and wheat-filled cargo slots.
 * Existing supplies, depot travel, hunger, safety and cleanup are retained.
 * Run a location launcher, not this engine. F8 start/resume; hold F9 to pause;
 * F7+F8 at a fresh row end starts a new pass. Checkpoints last this game session.
 *
 * Reading map: launch contract / route frame / settings / diagnostics / safety
 * and ticks / statistics / inventory and supplies / movement / depot / food /
 * capacity / orchestration / ownership and cleanup.
 *
 * Flat, rectangular farms only. The farm/server must support held right-click
 * harvest/replant with a Fortune tool. No block/crop-age/entity/chat reads.
 * Crop selection controls cargo, waste and statistics; it cannot establish that
 * a farm supports this interaction. Harvest coverage and depot return still need live checks.
 */
(function () {
    // ---- Launch contract: reject invalid configuration before touching inputs. ----
    if (typeof event === "undefined" || event == null || typeof event.getString !== "function")
        throw new Error("Run Wheat-Zorweth-v1.1.js, Carrots-Zorweth-v8.5.js or another OneReplant launcher.");

    function parameter(name) {
        const value = event.getString(name);
        if (value == null || !String(value).trim())
            throw new Error("Missing launcher parameter: " + name);
        return String(value).trim();
    }
    function readFarm() {
        let value;
        try {
            value = JSON.parse(parameter("coordinates"));
        } catch (_) {
            throw new Error("Launcher coordinates must be valid JSON.");
        }
        if (!value || !/^[a-z0-9-]+$/.test(value.id || ""))
            throw new Error("Farm id must contain lowercase letters, digits or hyphens.");
        if (
            !["x", "z"].includes(value.rowAxis) ||
            ![-1, 1].includes(value.rowDirection) ||
            ![-1, 1].includes(value.plantDirection)
        )
            throw new Error("Farm needs rowAxis x/z and rowDirection/plantDirection 1 or -1.");
        for (const name of ["rowCount", "plantsPerRow"])
            if (!Number.isInteger(value[name]) || value[name] < 1)
                throw new Error("Farm " + name + " must be a positive integer.");
        for (const name of ["rowSpacing", "plantSpacing"])
            if (!Number.isFinite(value[name]) || value[name] < 1)
                throw new Error("Farm " + name + " must be at least one block.");
        for (const name of ["firstPlant", "chestStand", "chestAim"])
            if (
                !value[name] ||
                ![value[name].x, value[name].y, value[name].z].every(Number.isFinite)
            )
                throw new Error("Farm " + name + " needs finite world x/y/z coordinates.");
        if (Math.abs(value.chestStand.y - value.firstPlant.y) > 0.3)
            throw new Error("Chest stand must be on the flat farm walking level.");
        // Compare physical side spans. Squares retain the supplied orientation.
        if ((value.rowCount - 1) * value.rowSpacing >
            (value.plantsPerRow - 1) * value.plantSpacing) {
            value = { ...value,
                rowAxis: value.rowAxis === "x" ? "z" : "x",
                rowDirection: value.plantDirection,
                plantDirection: value.rowDirection,
                rowCount: value.plantsPerRow,
                plantsPerRow: value.rowCount,
                rowSpacing: value.plantSpacing,
                plantSpacing: value.rowSpacing,
            };
        }
        return value;
    }
    const farm = readFarm();
    const RELEASE_VERSION = "8.3";
    if (farm.rowSpacing !== 1 ||
        Math.abs(farm.firstPlant[farm.rowAxis] - Math.floor(farm.firstPlant[farm.rowAxis]) - 0.5) > 0.000001)
        throw new Error("Edge harvesting needs adjacent one-block rows configured at block centers.");
    const CROP_TYPE = parameter("cropType").replace(/^minecraft:/, "");
    if (!/^[a-z][a-z0-9_]*$/.test(CROP_TYPE))
        throw new Error("cropType must be a singular vanilla item name.");
    const CROP_ITEM = "minecraft:" + CROP_TYPE;
    const WASTE_ITEMS = new Set(CROP_TYPE === "potato" ? ["minecraft:poisonous_potato"] :
        CROP_TYPE === "wheat" ? ["minecraft:wheat_seeds"] : []);
    const threshold = parameter("logLevel").toUpperCase();
    if (!["DEBUG", "INFO", "ERROR", "OFF"].includes(threshold))
        throw new Error("Invalid logLevel.");
    const LOG_LEVELS = {
        DEBUG: threshold === "DEBUG",
        INFO: ["DEBUG", "INFO"].includes(threshold),
        ERROR: threshold !== "OFF",
    };
    const DISCORD = {
        ENABLED: true,
        WEBHOOK_URL: parameter("discordWebhookUrl"),
        USER_ID: parameter("discordUserId"),
    };

    // ---- Route frame: rows always increase X; plants always increase Z. ----
    // This keeps movement/retry logic independent of world orientation.
    function toRoutePoint(x, z) {
        return farm.rowAxis === "x"
            ? { x: x * farm.rowDirection, z: z * farm.plantDirection }
            : { x: z * farm.rowDirection, z: x * farm.plantDirection };
    }
    function toWorldPoint(x, z) {
        return farm.rowAxis === "x"
            ? { x: x * farm.rowDirection, z: z * farm.plantDirection }
            : { x: z * farm.plantDirection, z: x * farm.rowDirection };
    }
    function transformYaw(yaw, transform) {
        const v = transform(-Math.sin((yaw * Math.PI) / 180), Math.cos((yaw * Math.PI) / 180));
        return (Math.atan2(-v.x, v.z) * 180) / Math.PI;
    }
    function routePlayer() {
        const p = Player.getPlayer();
        if (p == null) return null;
        return {
            getX: () => toRoutePoint(p.getX(), p.getZ()).x,
            getZ: () => toRoutePoint(p.getX(), p.getZ()).z,
            getY: () => p.getY(),
            getYaw: () => transformYaw(p.getYaw(), toRoutePoint),
            getPitch: () => p.getPitch(),
            getHealth: () => p.getHealth(),
            getAbsorptionHealth: () =>
                typeof p.getAbsorptionHealth === "function" ? p.getAbsorptionHealth() : 0,
            getFoodLevel: () => p.getFoodLevel(),
            lookAt(x, y, z) {
                if (z === undefined) return p.lookAt(transformYaw(x, toWorldPoint), y);
                const world = toWorldPoint(x, z);
                return p.lookAt(world.x, y, world.z);
            },
        };
    }

    // ---- Settings: supplied geometry and centralized movement/depot/planning policy. ----
    const first = toRoutePoint(farm.firstPlant.x, farm.firstPlant.z);
    const CFG = {
        FIRST_X: first.x,
        NEAR_Z: first.z,
        FLOOR_Y: farm.firstPlant.y,
        FAR_Z: first.z + (farm.plantsPerRow - 1) * farm.plantSpacing,
        ROW_LENGTH: farm.plantsPerRow,
        ROW_COUNT: farm.rowCount,
        STATS_LOG_SECONDS: 60,
        LANE_CHANGE_EXTRA_TICKS: 1,
        TRANSFER_TICKS: 2,
        ROW_ALIGNMENT: 0.035, // Keep the eye over the active block near its cleared-side edge.
        HARVEST_OFFSET: 0.44,
        HARVEST_PITCH: 50,
        FINE_TIMEOUT_MS: 60000,
        FINE_MIN_PROGRESS: 0.001,
        FINE_BLOCKED_PULSES: 8,
        FINE_OSCILLATIONS: 6,
        FINE_MAX_PULSE_TICKS: 3,
        DEPOSIT_WINDOW_MS: 10000,
        DEPOSIT_STALLED_PASSES: 3,
        DEPOSIT_PROGRESS_RETRY_MS: 1000,
        ETA_CYCLES: 5,
        CHEST: {
            ...toRoutePoint(farm.chestAim.x, farm.chestAim.z),
            y: farm.chestAim.y,
        },
        CHEST_STAND: {
            ...toRoutePoint(farm.chestStand.x, farm.chestStand.z),
            y: farm.chestStand.y,
        },
        STOP_KEY: "key.keyboard.f9",
        RESET_KEY: "key.keyboard.f7",
        ARRIVAL: 0.12,
        STALL_TICKS: 100,
        FOOD_TICKS: 2600,
        DROPOFF_RETRY_MS: 30000,
        BRAKE_DISTANCE: 0.65,
        SETTLE_TICKS: 4,
        MIN_DURABILITY: 10,
    };
    const STATE_KEY = "civmc.onereplant." + farm.id + "." + CROP_TYPE + ".v" + RELEASE_VERSION;
    const RUN_KEY = "civmc.onereplant.running";
    // Exclude older potato versions too; never read or migrate their checkpoints.
    const LEGACY_RUN_KEY = "civmc.potatoes.-7822.5969.south-east.v5.running";
    const signature = JSON.stringify([
        CFG,
        farm.rowAxis,
        farm.rowDirection,
        farm.plantDirection,
        farm.rowSpacing,
        farm.plantSpacing,
        CROP_TYPE,
        RELEASE_VERSION,
    ]);
    let startRow = 0,
        state = null,
        clock = 0;
    const keys = {};
    let runtimeAnchor = null,
        lastStatsLog = Date.now();
    let inventoryFull = false,
        autoEating = false,
        criticalHealth = false,
        criticalFood = false;
    let nutritionDepositAdjustment = null;
    let previousCropCount = null,
        previousHealth = null,
        previousAbsorption = null;
    let wheatInventoryBusy = false;
    let runStopped = false,
        terminalFailure = null;
    const TOOL_TIERS = ["netherite", "diamond", "iron", "copper", "stone", "golden", "wooden"];
    const TOOL_KINDS = ["hoe", "axe", "pickaxe", "shovel", "sword"];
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
    const FOOD_ITEMS = new Set(FOOD_PRIORITY);

    // ---- Diagnostics: INFO progress/retries, DEBUG detail, one stopped-run ERROR. ----
    const discordQueue = [];
    let discordClient = null,
        discordFuture = null,
        discordBatch = null,
        sendAfter = 0;
    let discordFailed = false;

    function log(message, level = "INFO", ping = false) {
        if (level === "ERROR" && !runStopped) level = "INFO";
        if (!LOG_LEVELS[level]) return;
        const line =
            "[" +
            new Date().toISOString() +
            "][OneReplant V" +
            RELEASE_VERSION +
            " / " +
            farm.id +
            " / " +
            CROP_TYPE +
            "][" +
            level +
            "] " +
            message;
        Chat.log(line);
        if (DISCORD.ENABLED && !discordFailed)
            discordQueue.push({
                line: line.slice(0, 1800),
                ping: ping && runStopped && level === "ERROR",
            });
    }
    function discordFailure(message) {
        discordFailed = true;
        discordQueue.length = 0;
        log("Discord delivery: " + message, "INFO");
    }

    function pumpDiscord() {
        if (discordFailed || (!discordFuture && !discordQueue.length)) return;
        try {
            const now = Date.now();
            if (discordFuture) {
                if (!discordFuture.isDone()) return;
                const response = discordFuture.join();
                discordFuture = null;
                const status = response.statusCode();
                if (status === 429) {
                    const seconds = Number(
                        response.headers().firstValue("Retry-After").orElse("1"),
                    );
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
                            allowed_mentions: {
                                parse: [],
                                users: ping ? [DISCORD.USER_ID] : [],
                            },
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

    // ---- Controls, safety and hunger interruptions. ----
    function key(name, down, force) {
        // Do not re-press held keys each tick: use normal vanilla repeat timing.
        if (force || keys[name] !== down) {
            KeyBind.keyBind(name, down);
            keys[name] = down;
        }
    }
    function release() {
        let failure = null;
        [
            "key.forward",
            "key.back",
            "key.left",
            "key.right",
            "key.jump",
            "key.sprint",
            "key.sneak",
            "key.attack",
            "key.use",
        ].forEach(function (name) {
            try {
                key(name, false, true);
            } catch (error) {
                failure = failure || error;
            }
        });
        if (failure) throw failure;
    }
    function pauseError() {
        const error = new Error("Paused. Press F8 to resume.");
        error.paused = true;
        return error;
    }
    function player() {
        const p = routePlayer();
        if (p === null) throw new Error("Disconnected; progress retained for this session.");
        return p;
    }
    function check() {
        if (KeyBind.getPressedKeys().contains(CFG.STOP_KEY)) throw pauseError();
        const p = player();
        const health = p.getHealth();
        const absorption =
            typeof p.getAbsorptionHealth === "function" ? p.getAbsorptionHealth() : 0;
        if (previousHealth !== null && (health < previousHealth || absorption < previousAbsorption))
            log(
                "Damage at " +
                    location() +
                    ": health " +
                    previousHealth +
                    " -> " +
                    health +
                    ", absorption " +
                    previousAbsorption +
                    " -> " +
                    absorption +
                    ".",
                "INFO",
            );
        previousHealth = health;
        previousAbsorption = absorption;
        if (p.getHealth() <= 0) throw new Error("Player is dead; stopping.");
        if (Math.abs(p.getY() - CFG.FLOOR_Y) > 1.1)
            throw new Error(
                "Unexpected height: route requires flat feet Y near " + CFG.FLOOR_Y + ".",
            );
        const lowHealth = health <= 6,
            lowFood = p.getFoodLevel() <= 6;
        if (lowHealth && !criticalHealth)
            log(
                "Critical health: " +
                    health +
                    " health points (three hearts or fewer) at " +
                    location() +
                    "; hunger=" +
                    p.getFoodLevel() +
                    "/20. Food maintenance active.",
                "INFO",
            );
        if (lowFood && !criticalFood)
            log(
                "Critical hunger: " +
                    p.getFoodLevel() +
                    "/20 at " +
                    location() +
                    ". Eating required.",
                "INFO",
            );
        criticalHealth = lowHealth;
        criticalFood = lowFood;
        if (state && !autoEating && !wheatInventoryBusy && p.getFoodLevel() < 20) maintainHunger();
        return p;
    }
    function maintainHunger() {
        if (autoEating || player().getFoodLevel() >= 20) return;
        const p = player(),
            yaw = p.getYaw(),
            pitch = p.getPitch();
        const held = Object.keys(keys).filter((name) => keys[name]);
        release();
        const inv = Player.openInventory(),
            selected = inv.getSelectedHotbarSlotIndex();
        if (!inv.getHeld().isEmpty())
            throw new Error("Cannot eat with an occupied inventory cursor. Clear it and resume.");
        const reopen = chestInventory() !== null;
        if (String(inv.getClass().getSimpleName()) !== "PlayerInventory" && !reopen)
            throw new Error("Close the unrelated container before automatic eating.");
        autoEating = true;
        try {
            if (reopen) {
                accountDeposit(inv);
                nutritionDepositAdjustment = 0;
            }
            inv.close();
            Client.waitTick(2);
            release();
            log(
                "Automatic eating at " +
                    location() +
                    ": health=" +
                    p.getHealth() +
                    ", hunger=" +
                    p.getFoodLevel() +
                    "/20, phase=" +
                    state.phase +
                    ".",
            );
            eatBeforeReturn();
        } finally {
            if (reopen && state.deposit && !state.deposit.complete)
                state.deposit.remaining += nutritionDepositAdjustment || 0;
            nutritionDepositAdjustment = null;
            try {
                release();
                Player.openInventory().setSelectedHotbarSlotIndex(selected);
                p.lookAt(yaw, pitch);
                wait(3);
            } finally {
                autoEating = false;
            }
        }
        if (reopen) {
            const retry = new Error("Food restored; reopen chest and reconcile deposit.");
            retry.nutritionRetry = true;
            throw retry;
        }
        // Resume only after full hunger; errors and F9 leave every input released.
        held.forEach((name) => key(name, true));
    }
    // ---- Checkpoint and runtime accounting. ----
    function save() {
        if (!state) return;
        accountRuntime();
        const p = routePlayer();
        if (p !== null) state.position = { x: p.getX(), y: p.getY(), z: p.getZ() };
        GlobalVars.putString(STATE_KEY, JSON.stringify(state));
    }
    function wait(ticks) {
        for (let i = 0; i < ticks; i++) {
            check();
            Client.waitTick();
            check();
            const tickInventory = Player.openInventory();
            observeCrop(tickInventory);
            pumpDiscord();
            if (!wheatInventoryBusy) notifyInventoryFull(tickInventory);
            if (++clock % 20 === 0) save();
            if (state && Date.now() - lastStatsLog >= CFG.STATS_LOG_SECONDS * 1000)
                logStats("Progress.");
        }
    }
    function accountRuntime() {
        if (!state || runtimeAnchor === null) return;
        const now = Date.now();
        state.runtimeMs += Math.max(0, now - runtimeAnchor);
        runtimeAnchor = now;
    }
    function finishRuntime() {
        accountRuntime();
        runtimeAnchor = null;
        save();
    }
    function runtimeText(ms) {
        const seconds = Math.floor(ms / 1000);
        function pad(n) {
            return n < 10 ? "0" + n : String(n);
        }
        return (
            pad(Math.floor(seconds / 3600)) +
            ":" +
            pad(Math.floor(seconds / 60) % 60) +
            ":" +
            pad(seconds % 60)
        );
    }
    // ETA uses complete harvest/deposit/return cycles; partial rows remain pending.
    function startCycle() {
        accountRuntime();
        state.cycle = {
            startRuntimeMs: state.runtimeMs,
            startRow: state.completedRows,
            eligible: true,
        };
    }
    function completeCycle() {
        accountRuntime();
        const cycle = state.cycle;
        if (!cycle) return;
        const rows = state.completedRows - cycle.startRow;
        const ms = state.runtimeMs - cycle.startRuntimeMs;
        if (cycle.eligible && rows > 0 && ms > 0) {
            state.cycleSamples = (state.cycleSamples || [])
                .concat({ rows, ms })
                .slice(-CFG.ETA_CYCLES);
            log(
                "Complete harvest/deposit/return cycle: " +
                    rows +
                    " completed rows in " +
                    runtimeText(ms) +
                    ".",
            );
        }
        state.cycle = null;
    }
    function etaText() {
        if (state.phase === "done") return "00:00:00";
        const samples = state.cycleSamples || [];
        const rows = samples.reduce((n, sample) => n + sample.rows, 0);
        if (!rows) return "calculating after first complete harvest/deposit/return cycle";
        const perRow = samples.reduce((n, sample) => n + sample.ms, 0) / rows;
        const cycle = state.cycle || {
            startRow: state.completedRows,
            startRuntimeMs: state.runtimeMs,
        };
        const budget = (CFG.ROW_COUNT - cycle.startRow) * perRow;
        const remaining = budget - Math.max(0, state.runtimeMs - cycle.startRuntimeMs);
        return remaining > 0
            ? "~" + runtimeText(remaining) + " (complete-cycle average)"
            : "current cycle exceeds estimate; " + state.phase + " in progress";
    }
    function logStats(label) {
        if (!state) return;
        accountRuntime();
        observeCrop();
        const rate = state.runtimeMs > 0 ? (state.collectedItems * 3600000) / state.runtimeMs : 0;
        const eta = etaText();
        log(
            label +
                " Runtime " +
                runtimeText(state.runtimeMs) +
                " | Last harvest segment " +
                state.lastCollectionItems +
                " | Total collected " +
                state.collectedItems +
                " crop items" +
                " | " +
                rate.toFixed(1) +
                " items/hour" +
                " | Deposited " +
                state.totalDeposited +
                " | Phase " +
                state.phase +
                " (row " +
                Math.min(state.row + 1, CFG.ROW_COUNT) +
                ", plant " +
                state.plant +
                ")" +
                " | Harvested rows " +
                state.row +
                "/" +
                CFG.ROW_COUNT +
                " | Estimated time remaining entire field: " +
                eta +
                ".",
        );
        lastStatsLog = Date.now();
    }
    function location() {
        const p = Player.getPlayer();
        return p === null
            ? "disconnected"
            : "X=" +
                  p.getX().toFixed(2) +
                  " Y=" +
                  p.getY().toFixed(2) +
                  " Z=" +
                  p.getZ().toFixed(2);
    }
    // ---- Route geometry. ----
    function distance(p, target) {
        return Math.hypot(target.x - p.getX(), target.z - p.getZ());
    }
    function arrived(p, target, lateralTolerance = CFG.ARRIVAL) {
        return (
            Math.abs(p.getX() - target.x) <= lateralTolerance &&
            Math.abs(p.getZ() - target.z) <= CFG.ARRIVAL
        );
    }
    function rowX(row) {
        return CFG.FIRST_X + row * farm.rowSpacing;
    }
    function plantZ(row, plant) {
        return ((row - state.startRow) % 2 === 0) !== !!state.startFar
            ? CFG.NEAR_Z + plant * farm.plantSpacing
            : CFG.FAR_Z - plant * farm.plantSpacing;
    }
    // ---- One harvest lane: active crop with overlap toward older rows/exterior. ----

    function harvestTarget(row, plant) {
        // 0.60-wide footprint: active 0.36 / cleared side 0.24 at the nominal target.
        // The first field row overlaps the exterior; later rows overlap the previous row.
        return { x: rowX(row) - CFG.HARVEST_OFFSET, z: plantZ(row, plant) };
    }
    function harvestAlignment() { return CFG.ROW_ALIGNMENT; }

    // ---- Inventory, protected supplies and crop accounting. ----
    function slots(inv, name) {
        const a = inv.getMap().get(name);
        return a == null ? [] : Array.from(a);
    }
    function itemId(stack) {
        return String(
            typeof stack.getItemID === "function" ? stack.getItemID() : stack.getItemId(),
        );
    }
    function carriedSlots(inv) {
        return slots(inv, "main").concat(slots(inv, "hotbar"), slots(inv, "offhand"));
    }
    function toolParts(stack) {
        return /^minecraft:(netherite|diamond|iron|copper|stone|golden|wooden)_(hoe|axe|pickaxe|shovel|sword)$/.exec(
            itemId(stack),
        );
    }
    function fortuneLevel(stack) {
        const enchantment = stack.getEnchantment("minecraft:fortune");
        return enchantment === null ? 0 : Number(enchantment.getLevel());
    }
    function supportedTool(stack) {
        return !stack.isEmpty() && toolParts(stack) !== null && fortuneLevel(stack) > 0;
    }
    function usableTool(stack) {
        return (
            supportedTool(stack) && stack.getMaxDamage() - stack.getDamage() > CFG.MIN_DURABILITY
        );
    }
    function keepSupply(stack) {
        return (
            supportedTool(stack) || (FOOD_ITEMS.has(itemId(stack)) && itemId(stack) !== CROP_ITEM)
        );
    }
    function depositSlots(inv) {
        return slots(inv, "main")
            .concat(slots(inv, "hotbar").slice(2))
            .filter((slot) => !keepSupply(inv.getSlot(slot)));
    }
    function cropCount(inv) {
        return depositSlots(inv).reduce(function (count, slot) {
            const stack = inv.getSlot(slot);
            return (
                count +
                (!stack.isEmpty() && itemId(stack) === CROP_ITEM ? Number(stack.getCount()) : 0)
            );
        }, 0);
    }
    function observeCrop(inventory) {
        if (!state || wheatInventoryBusy || routePlayer() === null) return;
        const inv = inventory || Player.openInventory();
        const count = carriedSlots(inv).reduce((n, slot) => {
            const stack = inv.getSlot(slot);
            return n + (itemId(stack) === CROP_ITEM ? Number(stack.getCount()) : 0);
        }, 0);
        if (previousCropCount !== null)
            state.collectedItems += Math.max(0, count - previousCropCount);
        previousCropCount = count;
    }
    // ---- Fortune tool and ranked food selection. ----
    function equipTool() {
        key("key.use", false, true);
        const inv = Player.openInventory();
        const candidates = carriedSlots(inv).filter((slot) => usableTool(inv.getSlot(slot)));
        candidates.sort((a, b) => {
            const first = inv.getSlot(a),
                second = inv.getSlot(b);
            const pa = toolParts(first),
                pb = toolParts(second);
            return (
                fortuneLevel(second) - fortuneLevel(first) ||
                TOOL_TIERS.indexOf(pa[1]) - TOOL_TIERS.indexOf(pb[1]) ||
                TOOL_KINDS.indexOf(pa[2]) - TOOL_KINDS.indexOf(pb[2])
            );
        });
        if (!candidates.length)
            throw new Error(
                "No Fortune tool above " +
                    CFG.MIN_DURABILITY +
                    " durability. Add one, then resume.",
            );
        const slot = candidates[0];
        if (slot !== slots(inv, "hotbar")[0]) {
            inv.swapHotbar(slot, 0);
            wait(3);
            log(
                "Selected Fortune tool " +
                    itemId(Player.openInventory().getSlot(slots(inv, "hotbar")[0])) +
                    ".",
                "DEBUG",
            );
        }
        inv.setSelectedHotbarSlotIndex(0);
    }
    function ensureHarvestTool() {
        const inv = Player.openInventory();
        if (!usableTool(inv.getSlot(slots(inv, "hotbar")[0]))) equipTool();
        else inv.setSelectedHotbarSlotIndex(0);
    }
    function equipFood() {
        const inv = Player.openInventory(),
            firstById = new Map();
        for (const slot of carriedSlots(inv)) {
            const stack = inv.getSlot(slot);
            if (!stack.isEmpty() && !firstById.has(itemId(stack)))
                firstById.set(itemId(stack), slot);
        }
        for (const id of FOOD_PRIORITY) {
            const slot = firstById.get(id);
            if (slot === undefined) continue;
            const swap = slot !== slots(inv, "hotbar")[1];
            const select = inv.getSelectedHotbarSlotIndex() !== 1;
            if (swap) {
                const beforeCargo = nutritionDepositAdjustment === null ? 0 : cropCount(inv);
                inv.swapHotbar(slot, 1);
                if (nutritionDepositAdjustment !== null)
                    nutritionDepositAdjustment += cropCount(inv) - beforeCargo;
            }
            inv.setSelectedHotbarSlotIndex(1);
            if (swap || select) wait(3);
            return id;
        }
        throw new Error("Out of supported food. Add food, then resume.");
    }
    function accountDeposit(inv) {
        if (!state || state.phase !== "unload" || !state.deposit || state.deposit.complete) return;
        const remaining = depositCropCount(inv);
        // A server correction can put a rejected transfer back in inventory.
        // Reverse its earlier credit rather than counting the next retry twice.
        const deposited = Math.max(-state.deposit.items, state.deposit.remaining - remaining);
        state.totalDeposited += deposited;
        state.deposit.items += deposited;
        state.deposit.remaining = remaining;
    }
    function foodStack() {
        const inv = Player.openInventory();
        return inv.getSlot(slots(inv, "hotbar")[1]);
    }
    function freeSlots(inventory) {
        const inv = inventory || Player.openInventory();
        return depositSlots(inv).filter(function (s) {
            return inv.getSlot(s).isEmpty();
        }).length;
    }
    function notifyInventoryFull(inventory) {
        // Warn once per full episode, including harvest/travel and chest waits.
        // Partial crop stacks still have room even with no empty cargo slots.
        const full = cropCapacity(inventory) === 0;
        if (full && !inventoryFull)
            log("Crop inventory full; unloading at the next safe harvest checkpoint.");
        inventoryFull = full;
    }
    // ---- Crop-specific waste handling. ----
    function discardWaste() {
        if (!WASTE_ITEMS.size) return;
        const p = check(),
            yaw = p.getYaw(),
            pitch = p.getPitch();
        const inv = Player.openInventory();
        if (String(inv.getClass().getSimpleName()) !== "PlayerInventory")
            throw new Error(
                "Close the open container before discarding configured waste (type=" +
                    inv.getType() +
                    ").",
            );
        if (!inv.getHeld().isEmpty())
            throw new Error("Clear the item on your inventory cursor first.");
        const targets = carriedSlots(inv).filter((slot) =>
            WASTE_ITEMS.has(itemId(inv.getSlot(slot))),
        );
        if (!targets.length) return;
        release();
        let dropped = 0;
        // Negative route X is always the earlier-row/exterior side, even on
        // alternating rows and after the field has been transposed to long rows.
        const throwYaw = CROP_TYPE === "wheat" ? 90 : yaw + 180;
        try {
            wait(CFG.SETTLE_TICKS);
            // Re-scan wheat seeds after each action: eating may move a seed
            // stack out of the reserved food slot, and pickups may add a stack.
            const limit = CROP_TYPE === "wheat" ? carriedSlots(inv).length * 2 : targets.length;
            for (let index = 0; index < limit; index++) {
                check();
                p.lookAt(throwYaw, 0);
                wait(3);
                const delta = ((((p.getYaw() - throwYaw) % 360) + 540) % 360) - 180;
                if (Math.abs(delta) > 1 || Math.abs(p.getPitch()) > 1)
                    throw new Error("Could not face the waste-disposal direction.");
                const current = CROP_TYPE === "wheat" ? wheatPlayerInventory() : Player.openInventory();
                const slot = CROP_TYPE === "wheat"
                    ? carriedSlots(current).find(slot => WASTE_ITEMS.has(itemId(current.getSlot(slot))))
                    : targets[index];
                if (slot === undefined) break;
                if (!WASTE_ITEMS.has(itemId(current.getSlot(slot)))) continue;
                const count = Number(current.getSlot(slot).getCount());
                current.dropSlot(slot, true);
                wait(5);
                if (WASTE_ITEMS.has(itemId(Player.openInventory().getSlot(slot))))
                    throw new Error("Waste drop was rejected. Inspect inventory, then resume.");
                dropped += count;
            }
            if (CROP_TYPE === "wheat" && carriedSlots(wheatPlayerInventory()).some(slot =>
                WASTE_ITEMS.has(itemId(wheatPlayerInventory().getSlot(slot)))))
                throw new Error("Seeds keep entering inventory; move away from loose seeds, then resume.");
            log(
                "Discarded " +
                    dropped +
                    (CROP_TYPE === "wheat" ? " seeds toward earlier rows/exterior; " : " configured waste behind; ") +
                    freeSlots() +
                    " free storage slots.",
            );
        } finally {
            release();
            p.lookAt(yaw, pitch);
        }
    }
    // ---- Wheat cargo filter: ordinary inventory clicks, with cursor recovery. ----
    function wheatPlayerInventory() {
        const inv = Player.openInventory();
        if (String(inv.getClass().getSimpleName()) !== "PlayerInventory")
            throw new Error("Close the container before arranging wheat cargo.");
        return inv;
    }
    function wheatTotal(inv) {
        return carriedSlots(inv).reduce((n, slot) => n +
            (itemId(inv.getSlot(slot)) === CROP_ITEM ? Number(inv.getSlot(slot).getCount()) : 0), 0);
    }
    function confirmWheatClick(predicate) {
        for (let tick = 0; tick < 20; tick++) {
            wait(1);
            if (predicate(wheatPlayerInventory())) return;
        }
        throw new Error("Wheat inventory click was not confirmed; inspect inventory, then resume.");
    }
    function restoreWheatCursor(source) {
        // Cleanup must finish even if F9 was pressed while a stack was carried.
        // Never click outside the inventory or use closeAndDrop.
        for (let pass = 0; pass < 2; pass++) {
            let inv = wheatPlayerInventory();
            if (inv.getHeld().isEmpty()) return;
            if (itemId(inv.getHeld()) !== CROP_ITEM)
                throw new Error("Unexpected cursor item while restoring wheat; clear it manually.");
            const targets = [source].concat(depositSlots(inv).filter(slot => slot !== source));
            for (const slot of targets) {
                inv = wheatPlayerInventory();
                if (inv.getHeld().isEmpty()) return;
                const target = inv.getSlot(slot);
                if (!target.isEmpty() && (itemId(target) !== CROP_ITEM || Number(target.getCount()) >= 64)) continue;
                inv.click(slot, 0);
                Client.waitTick(2);
            }
        }
        if (!wheatPlayerInventory().getHeld().isEmpty())
            throw new Error("Could not restore the held wheat stack; clear the cursor before resuming.");
    }
    function spreadWheat() {
        if (CROP_TYPE !== "wheat") return;
        let inv = wheatPlayerInventory();
        if (!inv.getHeld().isEmpty()) throw new Error("Clear the inventory cursor before arranging wheat.");
        if (!freeSlots(inv)) return;
        observeCrop(inv);
        const before = wheatTotal(inv);
        let source = null;
        wheatInventoryBusy = true;
        release();
        try {
            while (true) {
                check();
                inv = wheatPlayerInventory();
                const empty = depositSlots(inv).filter(slot => inv.getSlot(slot).isEmpty());
                const donors = depositSlots(inv).filter(slot => itemId(inv.getSlot(slot)) === CROP_ITEM &&
                    Number(inv.getSlot(slot).getCount()) > 1);
                donors.sort((a,b) => Number(inv.getSlot(b).getCount()) - Number(inv.getSlot(a).getCount()));
                if (!empty.length || !donors.length) break;
                source = donors[0];
                const count = Number(inv.getSlot(source).getCount());
                inv.click(source, 0);
                confirmWheatClick(current => itemId(current.getHeld()) === CROP_ITEM &&
                    Number(current.getHeld().getCount()) === count && current.getSlot(source).isEmpty());
                for (const slot of empty) {
                    check();
                    inv = wheatPlayerInventory();
                    const held = Number(inv.getHeld().getCount());
                    if (held <= 1) break; // Keep one for the donor slot too.
                    if (!inv.getSlot(slot).isEmpty()) continue;
                    inv.click(slot, 1); // Vanilla right-click places one wheat.
                    confirmWheatClick(current => itemId(current.getSlot(slot)) === CROP_ITEM &&
                        Number(current.getSlot(slot).getCount()) === 1 &&
                        Number(current.getHeld().getCount()) === held - 1);
                }
                restoreWheatCursor(source);
                source = null;
            }
        } finally {
            try {
                if (source !== null && Player.getPlayer() !== null) restoreWheatCursor(source);
            } finally {
                wheatInventoryBusy = false;
                // Rearranging is not a pickup. Count only a net increase while busy.
                if (Player.getPlayer() !== null) {
                    const after = wheatTotal(Player.openInventory());
                    if (state) state.collectedItems += Math.max(0, after - before);
                    previousCropCount = after;
                }
                release();
            }
        }
    }
    function maintainWheatCargo() {
        if (CROP_TYPE !== "wheat") return;
        discardWaste();
        // Occupy the reserved food hotbar slot when carried food is available.
        const inv = wheatPlayerInventory();
        if (inv.getSlot(slots(inv, "hotbar")[1]).isEmpty() &&
            carriedSlots(inv).some(slot => FOOD_ITEMS.has(itemId(inv.getSlot(slot))))) {
            equipFood();
            ensureHarvestTool();
        }
        spreadWheat();
    }
    function chooseWheatReserve(inv) {
        if (CROP_TYPE !== "wheat" || state.resumePhase === "finish") return null;
        let best = null, count = 0;
        for (const section of ["main", "hotbar"]) {
            slots(inv, section).forEach((slot, index) => {
                if (section === "hotbar" && index < 2) return;
                const stack = inv.getSlot(slot);
                if (itemId(stack) === CROP_ITEM && Number(stack.getCount()) > count) {
                    count = Number(stack.getCount()); best = {section, index};
                }
            });
        }
        return best;
    }
    function wheatReserveSlot(inv) {
        const reserve = CROP_TYPE === "wheat" && state && state.deposit && state.deposit.reserve;
        return reserve ? slots(inv, reserve.section)[reserve.index] : undefined;
    }
    function depositCropCount(inv) {
        const slot = wheatReserveSlot(inv);
        const stack = slot === undefined ? null : inv.getSlot(slot);
        return cropCount(inv) - (stack && itemId(stack) === CROP_ITEM ? Number(stack.getCount()) : 0);
    }
    function needsUnload() {
        if (freeSlots() > 0) return false;
        discardWaste();
        return cropCapacity() === 0;
    }
    // ---- Existing walking and settled precision corrections. ----
    function correctPosition(target, harvest, lateralTolerance) {
        const started = Date.now();
        const startingDistance = distance(check(), target);
        let blocked = 0,
            reversals = 0,
            bestError = Infinity;
        const motion = { x: null, z: null };
        let pulses = 0;
        while (!arrived(check(), target, lateralTolerance)) {
            if (Date.now() - started >= CFG.FINE_TIMEOUT_MS)
                throw new Error(
                    "Fine positioning time limit reached after " +
                        pulses +
                        " measured pulses at " +
                        location() +
                        "; route target " +
                        JSON.stringify(target) +
                        ". Progress retained.",
                );
            const p = check();
            if (distance(p, target) > startingDistance + 3)
                throw new Error("Unexpected displacement during precision positioning; stopping.");
            const dx = target.x - p.getX(),
                dz = target.z - p.getZ();
            // Correct an out-of-tolerance axis, even if the other has a larger
            // absolute error inside its own (different) tolerance.
            const axis = Math.abs(dx) > lateralTolerance ? "x" : "z";
            const tolerance = axis === "x" ? lateralTolerance : CFG.ARRIVAL;
            const yaw = axis === "x" ? -90 : 0;
            key("key.sprint", false);
            key("key.sneak", true);
            try {
                p.lookAt(yaw, harvest ? 90 : 0);
                wait(3);
                const aimError = ((((p.getYaw() - yaw) % 360) + 540) % 360) - 180;
                if (Math.abs(aimError) > 1)
                    throw new Error(
                        "Camera did not settle for final positioning; stopping before movement.",
                    );
                const before = { x: p.getX(), z: p.getZ() };
                const error = target[axis] - before[axis];
                const previous = motion[axis];
                // Start with one crouched tick. Adapt only to measured settled
                // displacement on this axis; never use a guessed walking speed.
                const pulse =
                    previous && previous.perTick > CFG.FINE_MIN_PROGRESS
                        ? Math.max(
                              1,
                              Math.min(
                                  CFG.FINE_MAX_PULSE_TICKS,
                                  Math.floor(
                                      (Math.max(0, Math.abs(error) - tolerance) * 0.5) /
                                          previous.perTick,
                                  ),
                              ),
                          )
                        : 1;
                const stepKey = error >= 0 ? "key.forward" : "key.back";
                key(stepKey, true);
                try {
                    wait(pulse);
                } finally {
                    key(stepKey, false, true);
                }
                wait(CFG.SETTLE_TICKS);
                const afterPlayer = check(),
                    after = { x: afterPlayer.getX(), z: afterPlayer.getZ() };
                if (distance(afterPlayer, target) > startingDistance + 3)
                    throw new Error(
                        "Unexpected displacement during precision positioning; stopping.",
                    );
                const afterError = target[axis] - after[axis];
                const displacement = after[axis] - before[axis];
                const improvement = Math.abs(error) - Math.abs(afterError);
                const totalError =
                    Math.max(0, Math.abs(target.x - after.x) - lateralTolerance) +
                    Math.max(0, Math.abs(target.z - after.z) - CFG.ARRIVAL);
                const meaningful = improvement >= CFG.FINE_MIN_PROGRESS;
                blocked = meaningful ? 0 : blocked + 1;
                if (totalError < bestError - CFG.FINE_MIN_PROGRESS) {
                    bestError = totalError;
                    reversals = 0;
                } else if (error * afterError < 0) reversals++;
                motion[axis] = { perTick: Math.abs(displacement) / pulse };
                pulses++;
                if (LOG_LEVELS.DEBUG)
                    log(
                        "Position pulse " +
                            pulses +
                            " axis=" +
                            axis +
                            " ticks=" +
                            pulse +
                            " before=" +
                            JSON.stringify(before) +
                            " after=" +
                            JSON.stringify(after) +
                            " signedError=" +
                            error.toFixed(4) +
                            " -> " +
                            afterError.toFixed(4) +
                            " displacement=" +
                            displacement.toFixed(4) +
                            " progress=" +
                            improvement.toFixed(4) +
                            " elapsedMs=" +
                            (Date.now() - started),
                        "DEBUG",
                    );
                if (arrived(afterPlayer, target, lateralTolerance)) return;
                if (reversals >= CFG.FINE_OSCILLATIONS)
                    throw new Error(
                        "Fine positioning oscillation after " +
                            pulses +
                            " measured pulses at " +
                            location() +
                            "; route target " +
                            JSON.stringify(target) +
                            ". Progress retained.",
                    );
                if (blocked >= CFG.FINE_BLOCKED_PULSES)
                    throw new Error(
                        "Fine positioning blocked: no useful progress for " +
                            blocked +
                            " pulses at " +
                            location() +
                            "; route target " +
                            JSON.stringify(target) +
                            ". Progress retained.",
                    );
            } finally {
                key("key.sneak", false, true);
            }
        }
    }
    function moveTo(target, harvest, sprint, laneChange = false) {
        if (harvest) return harvestMoveTo(target);
        let p = check(),
            best = distance(p, target),
            stale = 0;
        const limit = Math.ceil(best * 120 + 400);
        const tolerance = laneChange ? harvestAlignment() : CFG.ARRIVAL;
        let laneFollowThrough = !!laneChange;
        for (let tick = 0; tick < limit; tick++) {
            p = check();
            const d = distance(p, target);
            if (arrived(p, target, tolerance)) {
                key("key.forward", false, true);
                key("key.sprint", false, true);
                wait(CFG.SETTLE_TICKS);
                if (!arrived(check(), target, tolerance)) continue;
                return;
            }
            if (d < best - 0.025) {
                best = d;
                stale = 0;
            } else if (++stale > CFG.STALL_TICKS)
                throw new Error(
                    "Movement stalled near route X=" +
                        p.getX().toFixed(1) +
                        ", Z=" +
                        p.getZ().toFixed(1) +
                        "; route target X=" +
                        target.x +
                        ", Z=" +
                        target.z +
                        ", phase=" +
                        state.phase +
                        ". Clear the route, then resume.",
                );
            if (d > best + 3) throw new Error("Unexpected displacement; stopping.");
            // Brake BEFORE changing direction close to an exact waypoint. Apply one
            // walking tick at a time, measured only after momentum has settled.
            if (d <= CFG.BRAKE_DISTANCE) {
                if (laneFollowThrough) {
                    laneFollowThrough = false;
                    const laneYaw =
                        (Math.atan2(-(target.x - p.getX()), target.z - p.getZ()) * 180) / Math.PI;
                    p.lookAt(laneYaw, 0);
                    key("key.sprint", false);
                    key("key.forward", true);
                    wait(CFG.LANE_CHANGE_EXTRA_TICKS);
                    // Re-measure before settling; this allowance applies once per row entry.
                    continue;
                }
                key("key.forward", false, true);
                key("key.sprint", false, true);
                wait(CFG.SETTLE_TICKS);
                p = check();
                if (arrived(p, target, tolerance)) continue;
                correctPosition(target, false, tolerance);
                continue;
            }
            const yaw = (Math.atan2(-(target.x - p.getX()), target.z - p.getZ()) * 180) / Math.PI;
            p.lookAt(yaw, 0);
            key("key.sneak", false);
            key("key.forward", true);
            // Brake to a walk at turns/arrivals to keep sprint momentum inside the strip.
            key("key.sprint", !!sprint && d > 0.7);
            wait(1);
        }
        throw new Error("Waypoint timed out; stopping.");
    }

    // ---- Depot travel, verified deposits and retry recovery. ----
    function beginTrip(resumePhase) {
        release();
        const p = player();
        state.tripOrigin = { x: p.getX(), z: p.getZ() };
        state.lastCollectionItems = state.collectedItems - state.collectionBaseline;
        state.collectionBaseline = state.collectedItems;
        state.deposit = null;
        state.unloadAttempt = 0;
        state.retryAt = null;
        state.resumePhase = resumePhase;
        state.phase = "toChest";
        state.waypoint = 0;
        save();
    }
    function followRoute(route) {
        while (state.waypoint < route.length) {
            if (!arrived(check(), route[state.waypoint]))
                moveTo(route[state.waypoint], false, true);
            state.waypoint++;
            save();
        }
    }
    function chestInventory() {
        const inv = Player.openInventory(),
            type = String(inv.getType());
        return type === "3 Row Chest" || type === "6 Row Chest" ? inv : null;
    }
    function ensureDropoffPosition() {
        release();
        if (!arrived(check(), CFG.CHEST_STAND)) {
            // All fresh-row starts use the same near-edge corridor and depot.
            moveTo({ x: player().getX(), z: CFG.NEAR_Z }, false, true);
            moveTo(CFG.CHEST_STAND, false, true);
        }
        release();
        wait(CFG.SETTLE_TICKS);
        const p = check();
        if (!arrived(p, CFG.CHEST_STAND) || Math.abs(p.getY() - CFG.CHEST_STAND.y) > 0.3)
            throw dropoffError(
                "Cannot reach the configured chest stand at world " +
                    JSON.stringify(farm.chestStand) +
                    ".",
            );
    }
    function openChest() {
        ensureDropoffPosition();
        release();
        player().lookAt(CFG.CHEST.x, CFG.CHEST.y, CFG.CHEST.z);
        wait(3);
        key("key.use", true, true);
        wait(2);
        key("key.use", false, true);
        for (let i = 0; i < 60; i++) {
            const inv = chestInventory();
            if (inv !== null) return inv;
            wait(1);
        }
        throw dropoffError("Chest did not open. Check chest access and the configured approach.");
    }
    function unload() {
        // A pause after closing a completed chest must not count/log this trip again.
        if (state.deposit && state.deposit.complete) return;
        // Travel can pick up another poisonous stack after the field cleanup.
        discardWaste();
        let inv = openChest();
        const syncId = inv.getCurrentSyncId();
        if (!inv.getHeld().isEmpty())
            throw new Error("Clear the item on your inventory cursor first.");
        if (!state.deposit) {
            state.deposit = { remaining: 0, items: 0, complete: false, reserve: chooseWheatReserve(inv) };
            state.deposit.remaining = depositCropCount(inv);
        }
        else accountDeposit(inv);
        save();
        const started = Date.now();
        let stalledPasses = 0;
        while (Date.now() - started < CFG.DEPOSIT_WINDOW_MS) {
            const beforePass = state.deposit.remaining;
            const targets = depositSlots(inv).filter(
                (slot) => itemId(inv.getSlot(slot)) === CROP_ITEM && slot !== wheatReserveSlot(inv),
            );
            for (const slot of targets) {
                check();
                inv = chestInventory();
                if (inv === null || inv.getCurrentSyncId() !== syncId)
                    throw dropoffError("Chest closed or changed while unloading.");
                if (itemId(inv.getSlot(slot)) === CROP_ITEM) {
                    accountDeposit(inv);
                    save();
                    inv.quick(slot);
                    wait(CFG.TRANSFER_TICKS);
                    inv = chestInventory();
                    if (inv === null || inv.getCurrentSyncId() !== syncId)
                        throw dropoffError("Chest closed or changed while confirming the deposit.");
                    accountDeposit(inv);
                    save();
                }
            }
            wait(20);
            inv = chestInventory();
            if (inv === null || inv.getCurrentSyncId() !== syncId)
                throw dropoffError("Chest closed while checking the deposit.");
            accountDeposit(inv);
            save();
            if (depositCropCount(inv) === 0) {
                if (freeSlots() === 0)
                    throw new Error(
                        "No free cargo slots after crop deposit. Remove non-crop cargo before resuming.",
                    );
                state.deposit.complete = true;
                state.dropoffs++;
                save();
                logStats(
                    "Deposit complete: " +
                        state.deposit.items +
                        " items this trip. " +
                        state.row +
                        "/" +
                        CFG.ROW_COUNT +
                        " rows completed." +
                        (state.resumePhase === "finish"
                            ? " Final load deposited."
                            : " Returning to saved harvest position."),
                );
                inv.close();
                wait(3);
                release();
                return;
            }
            if (state.deposit.remaining < beforePass) stalledPasses = 0;
            else if (++stalledPasses >= CFG.DEPOSIT_STALLED_PASSES) break;
            // Give delayed confirmations/storage processing a short, bounded
            // chance while keeping this chest open. Reopen only after a stall
            // or the active transfer window, not after every pair of passes.
            wait(Math.min(40, 10 * Math.pow(2, stalledPasses)));
        }
        throw dropoffError(
            "Deposit window ended: " +
                state.deposit.remaining +
                " crop items remain; " +
                state.deposit.items +
                " confirmed this trip.",
        );
    }
    function dropoffError(message) {
        const error = new Error(message);
        error.dropoffFailure = true;
        return error;
    }
    function unloadWithRetry() {
        while (true) {
            if (state.retryAt !== null && state.retryAt !== undefined) {
                release();
                while (Date.now() < state.retryAt) wait(1);
                state.retryAt = null;
                save();
            }
            const beforeAttempt = state.deposit ? state.deposit.items : 0;
            try {
                unload();
                state.unloadAttempt = 0;
                state.retryAt = null;
                save();
                return;
            } catch (error) {
                // Pause, disconnect, death, height and cursor safety errors still stop.
                if (error.nutritionRetry) {
                    accountDeposit(Player.openInventory());
                    save();
                    continue; // Reopen/reconcile immediately; no artificial 30-second delay.
                }
                if (!error.dropoffFailure) throw error;
                accountDeposit(Player.openInventory());
                Player.openInventory().close();
                Client.waitTick(2); // Let the GUI close before CE key releases.
                release();
                const accepted = (state.deposit ? state.deposit.items : 0) - beforeAttempt;
                const delay = accepted > 0 ? CFG.DEPOSIT_PROGRESS_RETRY_MS : CFG.DROPOFF_RETRY_MS;
                state.unloadAttempt = accepted > 0 ? 0 : (state.unloadAttempt || 0) + 1;
                const restart = state.unloadAttempt >= 2;
                if (restart) state.unloadAttempt = 0;
                log(
                    "Drop-off " +
                        (accepted > 0 ? "made confirmed progress (+" + accepted + ")" : "stalled") +
                        ": " +
                        error.message +
                        (restart ? " Restarting the drop-off pair." : "") +
                        " Retry in " +
                        delay / 1000 +
                        " seconds; harvest progress retained.",
                );
                state.retryAt = Date.now() + delay;
                save();
            }
        }
    }
    function returnTarget() { return state.tripOrigin; }
    // ---- Stationary eating. ----
    function eatBeforeReturn() {
        const previousEating = autoEating;
        autoEating = true;
        try {
            release();
            if (check().getFoodLevel() >= 20) return; // No food setup needed when already full.
            wait(6); // Brake completely before selecting food or holding use.
            const p = check(),
                target = returnTarget() || { x: p.getX(), z: p.getZ() + 1 };
            const dx = target.x - p.getX(),
                dz = target.z - p.getZ();
            // Turn toward the first leg back into the field; tilt up to avoid the chest.
            p.lookAt(Math.abs(dx) > CFG.ARRIVAL ? (dx > 0 ? -90 : 90) : dz >= 0 ? 0 : 180, -70);
            wait(3);
            try {
                let elapsed = 0,
                    servings = 0;
                while (player().getFoodLevel() < 20) {
                    if (elapsed >= CFG.FOOD_TICKS || servings++ >= 40)
                        throw new Error("Food failed to restore full hunger before return travel.");
                    const id = equipFood();
                    const before = Number(foodStack().getCount());
                    log("Eating " + id + " before return travel.", "DEBUG");
                    key("key.use", true, true);
                    let consumed = false;
                    try {
                        for (
                            let tick = 0;
                            tick < 65 && elapsed < CFG.FOOD_TICKS;
                            tick++, elapsed++
                        ) {
                            check();
                            wait(1);
                            const food = foodStack();
                            if (
                                food.isEmpty() ||
                                itemId(food) !== id ||
                                Number(food.getCount()) < before
                            ) {
                                consumed = true;
                                break;
                            }
                        }
                    } finally {
                        key("key.use", false, true);
                    }
                    if (!consumed)
                        throw new Error(
                            "Could not finish eating " + id + ". Check food, then resume.",
                        );
                }
                log("Food check complete: " + player().getFoodLevel() + "/20 hunger.", "DEBUG");
            } finally {
                key("key.use", false, true);
                Player.openInventory().setSelectedHotbarSlotIndex(0);
            }
        } finally {
            autoEating = previousEating;
        }
    }
    // ---- Actual remaining crop capacity, including partial stacks. ----
    function cropCapacity(inventory) {
        const inv = inventory || Player.openInventory();
        return depositSlots(inv).reduce((n, slot) => {
            const stack = inv.getSlot(slot);
            return (
                n +
                (stack.isEmpty()
                    ? 64
                    : itemId(stack) === CROP_ITEM
                      ? Math.max(0, 64 - Number(stack.getCount()))
                      : 0)
            );
        }, 0);
    }

    // ---- Pass initialization and named phase handlers. ----
    function initializePass() {
        const p = check();
        release();
        const saved = GlobalVars.getString(STATE_KEY);
        const reset = KeyBind.getPressedKeys().contains(CFG.RESET_KEY);
        let candidate = null;
        if (saved && !reset) {
            try {
                candidate = JSON.parse(String(saved));
            } catch (_) {
                throw new Error("Unreadable checkpoint. Use F7+F8 at a fresh row end to reset.");
            }
        }
        if (candidate && candidate.phase !== "done") {
            if (candidate.signature !== signature)
                throw new Error(
                    "Settings changed. Use F7+F8 at any valid row end to begin a new pass.",
                );
            if (candidate.position && distance(p, candidate.position) > 3)
                throw new Error(
                    "Return within 3 blocks of the pause position in world X/Z " +
                        JSON.stringify(toWorldPoint(candidate.position.x, candidate.position.z)) +
                        "; or use F7+F8 at a fresh row end to begin a new pass.",
                );
            state = candidate;
            startRow = state.startRow;
            // Resume preserves work, but an in-flight cycle is not a new
            // representative calibration sample in this invocation.
            if (state.cycle) state.cycle.eligible = false;
        } else {
            startRow = Math.round((p.getX() - CFG.FIRST_X) / farm.rowSpacing);
            const near = Math.abs(p.getZ() - CFG.NEAR_Z);
            const far = Math.abs(p.getZ() - CFG.FAR_Z);
            if (
                startRow < 0 ||
                startRow >= CFG.ROW_COUNT ||
                Math.abs(p.getX() - rowX(startRow)) > 0.45 ||
                Math.min(near, far) > 0.6
            )
                throw new Error(
                    "Stand at either end of a configured crop row. First near world point " +
                        JSON.stringify(farm.firstPlant) +
                        "; row/plant counts " +
                        CFG.ROW_COUNT +
                        "/" +
                        CFG.ROW_LENGTH +
                        ".",
                );
            state = {
                signature: signature,
                startRow: startRow,
                startFar: far < near,
                row: startRow,
                plant: 0,
                phase: "harvest",
                waypoint: 0,
                runtimeMs: 0,
                totalDeposited: 0,
                dropoffs: 0,
                deposit: null,
                collectedItems: 0,
                collectionBaseline: 0,
                lastCollectionItems: 0,
                completedRows: startRow,
            };
        }
        observeCrop(); // Baseline starting inventory; never count it as new harvest.
        runtimeAnchor = Date.now();
        if (!state.cycle) startCycle();
        save();
        equipTool();
        if (state.phase === "harvest") maintainWheatCargo();
        log(
            "Edge-overlap harvest until full; running " +
                state.phase +
                " at row " +
                Math.min(state.row + 1, CFG.ROW_COUNT) +
                ". Hold F9 to pause.",
        );
    }
    function harvestWait(ticks) {
        for (let i = 0; i < ticks; i++) {
            if (needsUnload()) {
                log("Crop capacity exhausted; depositing, then resuming this exact row/plant.");
                beginTrip("harvest");
                return false;
            }
            wait(1);
        }
        if (needsUnload()) { beginTrip("harvest"); return false; }
        return true;
    }
    function harvestMoveTo(target) {
        const direction = ((state.row - state.startRow) % 2 === 0) !== !!state.startFar ? 1 : -1;
        const yaw = direction > 0 ? 0 : 180;
        const endpoint = direction > 0 ? CFG.FAR_Z : CFG.NEAR_Z;
        const intermediate = state.plant > 0 && state.plant < CFG.ROW_LENGTH - 1;
        const limit = Math.ceil(distance(check(), target) * 120 + 400);
        let best = distance(player(), target), stale = 0;
        ensureHarvestTool();
        for (let tick = 0; tick < limit; tick++) {
            const p = check();
            if (needsUnload()) { beginTrip("harvest"); return false; }
            const d = distance(p, target);
            if (d > best + 3) throw new Error("Unexpected harvest displacement; stopping.");
            if (Math.abs(p.getX() - target.x) > harvestAlignment()) {
                release();
                wait(CFG.SETTLE_TICKS);
                correctPosition({ x: target.x, z: player().getZ() }, false, harvestAlignment());
                continue;
            }
            if (arrived(p, target, harvestAlignment()) ||
                (intermediate && (p.getZ() - target.z) * direction >= 0)) {
                if (intermediate) return true;
                key("key.forward", false, true);
                key("key.sprint", false, true);
                p.lookAt(yaw, 90);
                key("key.use", true);
                if (!harvestWait(6)) return false;
                if (!arrived(check(), target, harvestAlignment())) continue;
                return true;
            }
            if (d < best - 0.025) { best = d; stale = 0; }
            else if (++stale > CFG.STALL_TICKS)
                throw new Error("Harvest movement stalled at " + location() + "; row " + (state.row + 1) + ", plant " + state.plant + ". Clear the route, then resume.");
            if (!intermediate && d <= CFG.BRAKE_DISTANCE) {
                release();
                wait(CFG.SETTLE_TICKS);
                correctPosition(target, false, harvestAlignment());
                continue;
            }
            // Fixed row heading keeps forward aim inside the active crop's edge.
            // Clamp the look-ahead at the row end; entry/end dwell looks straight down.
            const remaining = Math.max(0, (endpoint - p.getZ()) * direction);
            const pitch = state.plant === 0 ? 90 : Math.max(CFG.HARVEST_PITCH,
                Math.atan2(1.62, remaining) * 180 / Math.PI);
            p.lookAt(yaw, pitch);
            key("key.sneak", false);
            key("key.sprint", false);
            key("key.use", true);
            key("key.forward", true);
            if (!harvestWait(1)) return false;
        }
        throw new Error("Harvest waypoint timed out; progress retained.");
    }
    function harvestRow() {
        release();
        ensureHarvestTool();
        if (needsUnload()) { beginTrip("harvest"); return; }
        const lane = harvestTarget(state.row, state.plant);
        // Travel back uses its existing tolerance. Re-establish the tight harvest
        // lane with use released before every row entry or mid-row re-entry.
        if (state.plant === 0) moveTo(lane, false, false, true);
        else if (Math.abs(player().getX() - lane.x) > harvestAlignment())
            moveTo({ x: lane.x, z: player().getZ() }, false, false, true);
        while (state.plant < CFG.ROW_LENGTH) {
            if (!harvestMoveTo(harvestTarget(state.row, state.plant))) return;
            state.plant++;
            if (state.plant < CFG.ROW_LENGTH && needsUnload()) {
                beginTrip("harvest");
                return;
            }
        }
        release();
        // Keep the completed row/cursor until hygiene succeeds. A paused check
        // resumes here without skipping a row or replaying its harvest.
        maintainWheatCargo();
        state.row++;
        state.completedRows = state.row;
        state.plant = 0;
        log("Harvested row " + state.row + "/" + CFG.ROW_COUNT + ".");
        save();
        if (state.row >= CFG.ROW_COUNT) beginTrip("finish");
        else if (needsUnload()) beginTrip("harvest");
    }

    function returnFromDepot() {
        const target = returnTarget();
        followRoute([
            { x: CFG.CHEST_STAND.x, z: CFG.NEAR_Z },
            { x: target.x, z: CFG.NEAR_Z },
            target,
        ]);
        release();
        ensureHarvestTool();
        completeCycle();
        startCycle();
        state.phase = "harvest";
        state.waypoint = 0;
        save();
    }
    function run() {
        initializePass();
        while (state.phase !== "done") {
            check();
            switch (state.phase) {
                case "harvest":
                    harvestRow();
                    break;
                case "toChest":
                    followRoute([
                        { x: state.tripOrigin.x, z: CFG.NEAR_Z },
                        { x: CFG.CHEST_STAND.x, z: CFG.NEAR_Z },
                        CFG.CHEST_STAND,
                    ]);
                    state.phase = "unload";
                    state.waypoint = 0;
                    save();
                    break;
                case "unload":
                    unloadWithRetry();
                    state.phase = "eat";
                    state.waypoint = 0;
                    save();
                    break;
                case "eat":
                    eatBeforeReturn();
                    if (state.resumePhase !== "finish") maintainWheatCargo();
                    state.phase =
                        state.resumePhase === "finish"
                            ? "done"
                            : "return";
                    if (state.phase === "done") completeCycle();
                    save();
                    break;
                case "return":
                    returnFromDepot();
                    break;
                default:
                    throw new Error("Unknown saved phase. Reset at any valid row end with F7+F8.");
            }
        }
        finishRuntime();
        logStats("Finished the selected rows and deposited the final harvest.");
    }
    // ---- Ownership and cleanup: diagnostic transport never owns gameplay. ----
    if (GlobalVars.getBoolean(RUN_KEY) || GlobalVars.getBoolean(LEGACY_RUN_KEY)) {
        log("A crop script is already running. Hold F9 to pause it first.");
        return;
    }
    function rememberFailure(label, error) {
        const text = label + ": " + String(error.message || error);
        terminalFailure = terminalFailure ? terminalFailure + " | " + text : text;
    }
    let runCompleted = false;
    try {
        GlobalVars.putBoolean(RUN_KEY, true);
        GlobalVars.putBoolean(LEGACY_RUN_KEY, true);
        run();
        runCompleted = true;
    } catch (error) {
        // A pause after quick-move must reconcile deposit credit before saving.
        if (error.paused) log(error.message);
        else rememberFailure("Run stopped", error);
        try {
            if (Player.getPlayer() !== null) accountDeposit(Player.openInventory());
        } catch (failure) {
            rememberFailure("Deposit accounting", failure);
        }
        try {
            finishRuntime();
        } catch (failure) {
            rememberFailure("Checkpoint save", failure);
        }
        try {
            logStats("Run stats.");
        } catch (failure) {
            rememberFailure("Statistics", failure);
        }
    } finally {
        // CE can ignore key releases with a GUI open. Attempt every cleanup step,
        // even when closing the screen or releasing another input fails.
        try {
            if (Player.getPlayer() !== null) Player.openInventory().close();
        } catch (error) {
            rememberFailure("Screen cleanup", error);
        }
        try {
            Client.waitTick(2);
        } catch (error) {
            rememberFailure("Cleanup settle", error);
        }
        try {
            release();
        } catch (error) {
            rememberFailure("Input cleanup", error);
        }
        // Keep the locks through diagnostic flushing so an older run cannot
        // release another run's inputs while finishing its own cleanup.
        runStopped = true;
        try {
            if (terminalFailure) log(terminalFailure + " At " + location(), "ERROR", true);
            flushDiscord();
        } finally {
            try {
                GlobalVars.putBoolean(LEGACY_RUN_KEY, false);
            } finally {
                try {
                    GlobalVars.putBoolean(RUN_KEY, false);
                } finally {
                    // Finish gameplay cleanup and diagnostic flushing before logout.
                    // Manual pause and duplicate-launch refusal do not end the session.
                    if (runCompleted || terminalFailure) {
                        try {
                            if (Player.getPlayer() !== null) Chat.say("/logout");
                        } catch (_) {
                            Chat.log("OneReplant: could not send /logout; disconnect manually.");
                        }
                    }
                }
            }
        }
    }
})();
