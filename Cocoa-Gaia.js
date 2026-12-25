// Cocoa-Gaia parent. Bind F8 KEY DOWN, Joined off; never bind the trunk.
// Gaia pole positions rechecked in the 2026-12-23 11:06 recording.
// V1.3 accepts ANY configured upper (feet Y175) or bottom basin lodestone.
// World BLOCK X/Z; heights are player FEET Y. See README.md and the recording review.
const coordinates = {
    id: "cocoa-gaia",
    firstQuadrantX: -8022, firstQuadrantZ: 1163,
    yGround: 94, groundYMax: 98, // Stepped collection basin, not a single flat floor.
    columnTopY: 175, topY: 177, // Lodestone top and bounded jump-height ceiling.
    startMode: "any-lodestone", // Upper or bottom; independent of camera facing.
    // Six 5x5 quadrants each way, four poles per quadrant: 144 trees.
    quadrantNorth: 6, quadrantEast: 6,
    lodeStoneDistX: 5, lodeStoneDistZ: 5,
    lodestoneX: [1, 0, 2, 3], lodestoneZ: [0, -2, -3, -1],
    // No supply chest was demonstrated in the recording. Use carried supplies.
    // route: ordered block-X/Z waypoints FROM the first lodestone TO its stand.
    // supply: { route: [{x: null, z: null}], aim: {x: null, y: null, z: null} }
    // aim is an EXACT world point; the final route point is the chest stand.
    supply: null,
};
const logLevel = "INFO"; // DEBUG | INFO | ERROR | OFF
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
const parameters = JsMacros.createCustomEvent("OneCocoaParameters");
parameters.putString("coordinates", JSON.stringify(coordinates));
parameters.putString("logLevel", logLevel);
parameters.putString("discordUserId", localDiscordSettings.discordUserId);
parameters.putString("discordWebhookUrl", localDiscordSettings.discordWebhookUrl);
// Same highest-numeric-sibling discovery as OneTree; never search archives.
const engineFolder = context.getCtx().getFile().getParentFile();
const engineFiles = engineFolder.listFiles();
if (engineFiles == null) throw new Error("Cannot list the OneCocoa launcher folder.");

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
    const match = /^cocoa-farm-v(\d+(?:\.\d+)*)\.js$/i.exec(name);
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
    throw new Error("No versioned cocoa-farm-v*.js engine found beside this launcher.");
JsMacros.runScript(String(latestEngine.getAbsolutePath()), parameters);
