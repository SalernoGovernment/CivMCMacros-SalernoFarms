// Carrots-Zorweth — location launcher for the newest sibling OneReplant engine.
// Bind F8 KEY DOWN, Joined off. Disable competing farm bindings.
// Points below are exact WORLD centers/feet coordinates, not support-block indices.
// Supplied crop blocks: (-1324,68,-16295) through (-1395,68,-16402), inclusive.
// Chest block confirmed by owner, 2026-11-28: (-1318,68,-16296).
// Run evidence: farmland feet Y=68.9375, depot floor Y=69 (inside the existing tolerance).
// V8.8+ trunk fixes the recorded chest-trip overshoot with measured braking
// and bounded arrival drift; farm/chest centers below remain unchanged.
const chestBlock = { x: -1318, y: 68, z: -16296 };
const walkingY = 68.9375;
const coordinates = {
    id: "carrots-zorweth",
    rowAxis: "x",
    rowDirection: -1,
    plantDirection: -1,
    firstPlant: { x: -1323.5, y: walkingY, z: -16294.5 },
    rowCount: 72,
    plantsPerRow: 108,
    rowSpacing: 1,
    plantSpacing: 1,
    // Stand one block south of the chest, on the farm's starting-Z line.
    chestStand: { x: chestBlock.x + 0.5, y: walkingY, z: -16294.5 },
    chestAim: { x: chestBlock.x + 0.5, y: chestBlock.y + 0.5, z: chestBlock.z + 0.5 },
};
const cropType = "carrot";
const keepSeeds = false; // Separate seed drops (wheat/beetroot) only; ignored for carrot/potato.
const logLevel = "INFO"; // DEBUG | INFO | ERROR | OFF
// Read one private settings file beside this script or in its nearest parent folder.
// No working-directory dependency; JSON values and underlying errors are never logged.
function readLocalDiscordSettings() {
    let settings;
    try {
        const Files = Java.type("java.nio.file.Files");
        const UTF8 = Java.type("java.nio.charset.StandardCharsets").UTF_8;
        let folder = context.getCtx().getFile().getParentFile();
        while (folder != null) {
            const file = folder.toPath().resolve("local-settings.json");
            if (Files.exists(file)) {
                settings = JSON.parse(String(Files.readString(file, UTF8)).replace(/^\uFEFF/, ""));
                break;
            }
            folder = folder.getParentFile();
        }
    } catch (_) {
        throw new Error("Cannot read local-settings.json. Check file access and JSON syntax.");
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings))
        throw new Error("Missing or invalid local-settings.json. See the shared settings guide.");
    for (const key of ["discordUserId", "discordWebhookUrl"]) {
        if (typeof settings[key] !== "string" || !settings[key].trim())
            throw new Error("local-settings.json needs a nonblank string: " + key);
    }
    return {
        discordUserId: settings.discordUserId.trim(),
        discordWebhookUrl: settings.discordWebhookUrl.trim(),
    };
}
const localDiscordSettings = readLocalDiscordSettings();
const discordUserId = localDiscordSettings.discordUserId;
const discordWebhookUrl = localDiscordSettings.discordWebhookUrl;
const parameters = JsMacros.createCustomEvent("OneReplantParameters");
parameters.putString("coordinates", JSON.stringify(coordinates));
parameters.putString("cropType", cropType);
parameters.putString("keepSeeds", String(keepSeeds));
parameters.putString("logLevel", logLevel);
parameters.putString("discordUserId", discordUserId);
parameters.putString("discordWebhookUrl", discordWebhookUrl);
// Select the highest sibling engine version numerically; ignore archive folders.
const engineFolder = context.getCtx().getFile().getParentFile();
const engineFiles = engineFolder.listFiles();
if (engineFiles == null) throw new Error("Cannot list the OneReplant launcher folder.");

// Compare digit strings as integers without decimal parsing or precision loss.
function compareVersions(left, right) {
    const size = Math.max(left.length, right.length);
    for (let i = 0; i < size; i++) {
        const a = (left[i] || "0").replace(/^0+(?=\d)/, "");
        const b = (right[i] || "0").replace(/^0+(?=\d)/, "");
        if (a.length !== b.length) return a.length > b.length ? 1 : -1;
        if (a !== b) return a > b ? 1 : -1;
    }
    return 0;
}

let latestEngine = null;
let latestVersion = null;
let latestName = "";
for (let i = 0; i < engineFiles.length; i++) {
    const file = engineFiles[i];
    if (!file.isFile()) continue;
    const name = String(file.getName());
    const match = /^replantable-crop-v(\d+(?:\.\d+)*)\.js$/i.exec(name);
    if (match == null) continue;
    const version = match[1].split(".");
    const order = latestVersion == null ? 1 : compareVersions(version, latestVersion);
    // Equivalent version spellings use a deterministic filename tie-break.
    if (order > 0 || (order === 0 && name < latestName)) {
        latestEngine = file;
        latestVersion = version;
        latestName = name;
    }
}
if (latestEngine == null)
    throw new Error("No versioned replantable-crop-v*.js engine found beside this launcher.");
JsMacros.runScript(String(latestEngine.getAbsolutePath()), parameters);
