import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = path.join(root, "src/telemetry/schema.ts");
const schemaSource = fs.readFileSync(schemaPath, "utf8");

const eventNames = [
  ...schemaSource.matchAll(
    /export const TELEMETRY_EVENT_NAMES = \[([\s\S]*?)\]/g,
  ),
][0][1]
  .split(",")
  .map((value) => value.trim().replaceAll(/["']/g, ""))
  .filter(Boolean);

const propKeys = [
  ...schemaSource.matchAll(
    /export const TELEMETRY_PROP_KEYS = \[([\s\S]*?)\]/g,
  ),
][0][1]
  .split(",")
  .map((value) => value.trim().replaceAll(/["']/g, ""))
  .filter(Boolean);

const allowedProps = new Set(propKeys);
const allowedEvents = new Set(eventNames);

const sourceFiles = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "i18n") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry.name)) {
      sourceFiles.push(full);
    }
  }
}
walk(path.join(root, "src"));

const failures = [];
const trackTelemetryRe =
  /trackTelemetryEvent\(\s*["'`]([^"'`]+)["'`](?:,\s*(\{[\s\S]*?\}))?\s*\)/g;

for (const file of sourceFiles) {
  const source = fs.readFileSync(file, "utf8");
  for (const match of source.matchAll(trackTelemetryRe)) {
    const event = match[1];
    if (!allowedEvents.has(event)) {
      failures.push(`${file}: unknown telemetry event "${event}"`);
    }
    const propsChunk = match[2];
    if (!propsChunk) continue;
    for (const keyMatch of propsChunk.matchAll(/([a-zA-Z0-9_]+)\s*:/g)) {
      const key = keyMatch[1];
      if (key === "satisfies") continue;
      if (!allowedProps.has(key)) {
        failures.push(`${file}: telemetry prop "${key}" is not allowlisted`);
      }
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log(
  `Telemetry event check passed (${allowedEvents.size} events, ${allowedProps.size} props).`,
);
