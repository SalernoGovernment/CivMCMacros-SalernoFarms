// Spruce-PotatoBay launcher. F8 KEY DOWN, Joined off.
// Coordinates are world block X/Z; supplyAim is an exact world point.
const coordinates = {
    id: "spruce",
    rowAxis: "z",
    firstRow: 5853,
    lastRow: 5961,
    rowSpacing: 6,
    nearLane: -7795,
    farLane: -7891,
    firstTreeOffset: 6,
    treeSpacing: 6,
    entry: { x: -7795, z: 5847 },
    elevator: { x: -7795, z: 5847 },
    supplyAim: { x: -7795.5, z: 5847.5, yOffset: 0.5 },
    bottomY: 123,
    floorCount: 6,
    floorSpacing: 10,
};
const primaryGoal = "logs"; // logs | saplings | leaf_blocks
const treeType = "spruce";
const logLevel = "INFO"; // Minimum severity: DEBUG | INFO | ERROR | OFF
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
// Each launch gets its own six-parameter payload.
const parameters = JsMacros.createCustomEvent("OneTreeParameters");
parameters.putString("coordinates", JSON.stringify(coordinates));
parameters.putString("primaryGoal", primaryGoal);
parameters.putString("treeType", treeType);
parameters.putString("logLevel", logLevel);
parameters.putString("discordUserId", discordUserId);
parameters.putString("discordWebhookUrl", discordWebhookUrl);
// Select the newest sibling Tree Farm engine by integer version components.
// Release V6.12: launchers no longer pin a specific engine filename.
const engineFolder = context.getCtx().getFile().getParentFile();
const engineFiles = engineFolder.listFiles();
if (engineFiles == null) throw new Error("Cannot list the OneTree launcher folder.");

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
    const match = /^tree-farm-v(\d+(?:\.\d+)*)\.js$/i.exec(name);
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
    throw new Error("No versioned tree-farm-v*.js engine found beside this launcher.");
JsMacros.runScript(String(latestEngine.getAbsolutePath()), parameters);
