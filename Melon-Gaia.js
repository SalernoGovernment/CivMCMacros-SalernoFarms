// Melon-Gaia — location parent for the newest sibling OneVine engine.
// Layout: 2026-12-18; north elevator/drop-off: 2026-12-20 21-50-48, reviewed 2026-12-21.
// Bind F8 KEY DOWN, Joined off. Use vine-crop V1.3 or newer for this north-side depot.
// Coordinates are world block X/Z, floors are player feet Y; depot points use exact XYZ.
const coordinates = {
    id: "melon-gaia",
    layout: "paired-floors",
    // Outer calcite/glass perimeter shown at 00:50, 01:05 and 02:12.
    borderWest: -7746, borderEast: -7676,
    northLane: 1025, southLane: 1173,
    // Two harvest columns between stem/glass strips; 14 pairs / 28 lanes.
    firstRow: -7744, lastRow: -7678, rowPairSpacing: 5,
    northCrop: 1026, southCrop: 1172,
    floorYs: [114, 117, 120, 123, 126, 129],
    // Lodestone block (-7744,113,1025); center feet (-7743.5,114,1025.5).
    elevator: { x: -7744, z: 1025, stopYs: [114, 117, 120, 123, 126, 129] },
    plotsPerCompact: 10,
    // 00:16–00:21: unload into the upper double chest from the north service aisle.
    // Deposit only: no activation interaction was shown. Other chests are untouched.
    depot: {
        mode: "chest",
        stand: { x: -7743.5, y: 114, z: 1022.5 },
        chest: { x: -7744, y: 115, z: 1020 },
        route: [
            { x: -7743.5, y: 114, z: 1025.5 },
            { x: -7743.5, y: 114, z: 1022.5 },
        ],
    },
};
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
const parameters = JsMacros.createCustomEvent("OneVineParameters");
parameters.putString("coordinates", JSON.stringify(coordinates));
parameters.putString("logLevel", logLevel);
parameters.putString("discordUserId", discordUserId);
parameters.putString("discordWebhookUrl", discordWebhookUrl);
// Highest numeric sibling engine only; archive folders are ignored.
const engineFolder = context.getCtx().getFile().getParentFile();
const engineFiles = engineFolder.listFiles();
if (engineFiles == null) throw new Error("Cannot list the OneVine launcher folder.");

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
    const match = /^vine-crop-v(\d+(?:\.\d+)*)\.js$/i.exec(name);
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
    throw new Error("No versioned vine-crop-v*.js engine found beside this launcher.");
JsMacros.runScript(String(latestEngine.getAbsolutePath()), parameters);
