// Offline adapters for reports supplied as JSON data. Only explicitly selected scalar fields
// reach the output. Scanner messages and snippets can contain credentials; only hash them.
import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { cleanText } from "./clean_text.js";
import { rankVulnerabilities } from "./mathcore/vulnrank.js";
import { redactSecrets } from "./secrets.js";

const MAX_FINDINGS = 20_000;
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;

function object(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${field} must be an object`);
  return value;
}

function list(value, field) {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  return value;
}

function optionalObject(value, field) {
  return value === undefined ? {} : object(value, field);
}

function label(value, field) {
  if (typeof value !== "string" || !value.trim() || value.length > 4096)
    throw new Error(`${field} must be a nonempty string of at most 4096 characters`);
  return value;
}

function optionalLabel(value, field) {
  return value === undefined ? null : label(value, field);
}

function coordinate(value, field, minimum = 1) {
  if (value === undefined) return null;
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new Error(`${field} must be an integer >= ${minimum}`);
  return value;
}

function display(value) {
  return value === null
    ? null
    : redactSecrets(cleanText(stripVTControlCharacters(value), 4096).replace(/\s+/gu, " ").trim());
}

function fingerprintParts(value, field) {
  if (value === undefined) return [];
  const map = object(value, field);
  return Object.keys(map)
    .sort()
    .map((key) => [label(key, field), label(map[key], field)]);
}

function normalize(row, where) {
  const tool = label(row.tool, `${where}.tool`);
  const ruleId = label(row.ruleId, `${where}.ruleId`);
  const uri =
    optionalLabel(row.uri, `${where}.uri`)
      ?.replaceAll("\\", "/")
      .replace(/^(?:\.\/)+/, "") ?? null;
  const uriBaseId = optionalLabel(row.uriBaseId, `${where}.uriBaseId`);
  const logicalName = optionalLabel(row.logicalName, `${where}.logicalName`);
  const pkg = optionalLabel(row.package, `${where}.package`);
  const severity = optionalLabel(row.severity, `${where}.severity`);
  const line = coordinate(row.line, `${where}.line`);
  const column = coordinate(row.column, `${where}.column`);
  const charOffset = coordinate(row.charOffset, `${where}.charOffset`, 0);
  const byteOffset = coordinate(row.byteOffset, `${where}.byteOffset`, 0);
  const epss = row.epss ?? null;
  if (epss !== null && (typeof epss !== "number" || !Number.isFinite(epss) || epss < 0 || epss > 1))
    throw new Error(`${where}.epss must be a number in [0, 1] or null`);
  const reach = row.reach === undefined ? "unknown" : row.reach;
  if (!["yes", "no", "unknown"].includes(reach))
    throw new Error(`${where}.reach must be yes, no or unknown`);
  const graphComplete = row.graphComplete === undefined ? false : row.graphComplete;
  if (typeof graphComplete !== "boolean")
    throw new Error(`${where}.graphComplete must be a boolean`);

  const full = fingerprintParts(row.fingerprints, `${where}.fingerprints`);
  const partial = fingerprintParts(row.partialFingerprints, `${where}.partialFingerprints`);
  if (row.snippet !== undefined && typeof row.snippet !== "string")
    throw new Error(`${where}.snippet must be text`);
  if (row.message !== undefined && typeof row.message !== "string")
    throw new Error(`${where}.message must be text`);
  // Distinct tuple tags and JSON encoding keep boundaries intact even for arbitrary strings.
  let identity;
  if (pkg && uri) identity = ["dependency", ruleId, pkg, uriBaseId, uri];
  else if (full.length) identity = ["full", tool, ruleId, full];
  else if (partial.length)
    identity = ["partial", tool, ruleId, uriBaseId, uri, uri ? null : logicalName, partial];
  else {
    const site = [tool, ruleId, pkg, uriBaseId, uri, logicalName];
    if (row.snippet) identity = ["snippet", ...site, row.snippet];
    else identity = ["site", ...site, line, column, charOffset, byteOffset, row.message ?? null];
  }
  const id = `sha256:${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
  const source = {
    tool: display(tool),
    ruleId: display(ruleId),
    package: display(pkg),
    uriBaseId: display(uriBaseId),
    uri: display(uri),
    logicalName: display(logicalName),
    line,
    column,
    charOffset,
    byteOffset,
    severity: display(severity),
    epss,
    reach,
    graphComplete,
  };
  return { id, source };
}

function indexed(array, index, field) {
  if (index === undefined || index === -1) return {};
  if (!Array.isArray(array) || !Number.isSafeInteger(index) || index < 0 || index >= array.length)
    throw new Error(`${field} does not reference an inline array entry`);
  return object(array[index], field);
}

function sarifRule(run, components, r, where) {
  const ref = optionalObject(r.rule, `${where}.rule`);
  const componentRef = optionalObject(ref.toolComponent, `${where}.rule.toolComponent`);
  let component = run.tool.driver;
  if (componentRef.index !== undefined && componentRef.index !== -1)
    component = indexed(
      run.tool.extensions,
      componentRef.index,
      `${where}.rule.toolComponent.index`,
    );
  else if (componentRef.name !== undefined || componentRef.guid !== undefined) {
    component = components.get(componentRef.guid ?? componentRef.name);
    if (!component)
      throw new Error(`${where}.rule.toolComponent requires an inline tool component`);
  }
  if (r.ruleId !== undefined && ref.id !== undefined && r.ruleId !== ref.id)
    throw new Error(`${where}.ruleId and rule.id disagree`);
  if (r.ruleIndex !== undefined && ref.index !== undefined && r.ruleIndex !== ref.index)
    throw new Error(`${where}.ruleIndex and rule.index disagree`);
  const descriptor = indexed(component.rules, r.ruleIndex ?? ref.index, `${where}.ruleIndex`);
  return { tool: component.name, ruleId: r.ruleId ?? ref.id ?? descriptor.id };
}

function sarifLocation(run, r, where) {
  const locations = r.locations === undefined ? [] : list(r.locations, `${where}.locations`);
  const first = locations.length ? object(locations[0], `${where}.locations[0]`) : {};
  const physical = optionalObject(first.physicalLocation, `${where}.physicalLocation`);
  const region = optionalObject(physical.region, `${where}.region`);
  const artifact = optionalObject(physical.artifactLocation, `${where}.artifactLocation`);
  const indexedArtifact = indexed(run.artifacts, artifact.index, `${where}.artifactLocation.index`);
  const indexedLocation = optionalObject(indexedArtifact.location, `${where}.artifactLocation`);
  const logicalLocations =
    first.logicalLocations === undefined
      ? []
      : list(first.logicalLocations, `${where}.logicalLocations`);
  const logical = logicalLocations.length
    ? object(logicalLocations[0], `${where}.logicalLocations[0]`)
    : {};
  const indexedLogical = indexed(
    run.logicalLocations,
    logical.index,
    `${where}.logicalLocation.index`,
  );
  return {
    uri: artifact.uri ?? indexedLocation.uri,
    uriBaseId: artifact.uriBaseId ?? indexedLocation.uriBaseId,
    logicalName:
      logical.fullyQualifiedName ??
      indexedLogical.fullyQualifiedName ??
      logical.name ??
      indexedLogical.name,
    line: region.startLine,
    column: region.startColumn,
    charOffset: region.charOffset,
    byteOffset: region.byteOffset,
    snippet: region.snippet?.text,
  };
}

function sarifRow(run, components, result, where) {
  const r = object(result, where);
  const message = object(r.message, `${where}.message`);
  const messageText = message.text ?? message.markdown ?? message.id;
  if (typeof messageText !== "string")
    throw new Error(`${where}.message requires text, markdown or id`);
  const args =
    message.arguments === undefined ? [] : list(message.arguments, `${where}.message.arguments`);
  if (!args.every((arg) => typeof arg === "string"))
    throw new Error(`${where}.message.arguments must contain strings`);
  const properties = optionalObject(r.properties, `${where}.properties`);
  const props = optionalObject(properties.forgekit, `${where}.properties.forgekit`);
  return normalize(
    {
      ...sarifRule(run, components, r, where),
      ...sarifLocation(run, r, where),
      message: args.length ? JSON.stringify([messageText, args]) : messageText,
      fingerprints: r.fingerprints,
      partialFingerprints: r.partialFingerprints,
      severity: r.level,
      package: props.package,
      epss: props.epss,
      reach: props.reach,
      graphComplete: props.graphComplete,
    },
    where,
  );
}

/** Yield fingerprinted observations from one parsed SARIF 2.1.0 or normalized v1 document. */
export function* importScannerReport(report) {
  object(report, "report");
  if (Object.hasOwn(report, "runs") || Object.hasOwn(report, "version")) {
    if (report.version !== "2.1.0") throw new Error("expected SARIF version 2.1.0");
    let count = 0;
    for (const [i, run] of list(report.runs, "runs").entries()) {
      const where = `runs[${i}]`;
      label(run?.tool?.driver?.name, `${where}.tool.driver.name`);
      const extensions =
        run.tool.extensions === undefined
          ? []
          : list(run.tool.extensions, `${where}.tool.extensions`);
      const components = new Map();
      for (const component of [run.tool.driver, ...extensions]) {
        components.set(label(component?.name, `${where}.tool component name`), component);
        if (component.guid !== undefined)
          components.set(label(component.guid, `${where}.tool component guid`), component);
      }
      const external = run.externalPropertyFileReferences?.results;
      if (
        external !== undefined &&
        list(external, `${where}.externalPropertyFileReferences.results`).length
      )
        throw new Error(`${where} has external results; supply a self-contained report`);
      const results = list(run.results, `${where}.results (inline results required)`);
      count += results.length;
      if (count > MAX_FINDINGS) throw new Error(`at most ${MAX_FINDINGS} observations per import`);
      for (const [j, result] of results.entries())
        yield sarifRow(run, components, result, `${where}.results[${j}]`);
    }
    return;
  }
  if (report.schemaVersion !== 1)
    throw new Error("expected a SARIF 2.1.0 or normalized schemaVersion 1 report");
  const rows = list(report.findings, "findings");
  if (rows.length > MAX_FINDINGS)
    throw new Error(`at most ${MAX_FINDINGS} observations per import`);
  for (const [i, row] of rows.entries()) {
    const where = `findings[${i}]`;
    yield normalize(object(row, where), where);
  }
}

/**
 * Combine reports for the same target. Only unanimous complete, negative observations
 * establish unreachability. Retain the distinct source evidence behind that decision.
 * @param {Iterable<object>} reports parsed JSON documents
 */
export function rankScannerReports(reports) {
  const groups = new Map();
  let imported = 0;
  let sourceBytes = 0;
  let reportNumber = 0;
  for (const report of reports) {
    reportNumber++;
    try {
      for (const { id, source } of importScannerReport(report)) {
        if (++imported > MAX_FINDINGS)
          throw new Error(`at most ${MAX_FINDINGS} observations per import`);
        if (!groups.has(id)) groups.set(id, { occurrences: 0, sources: new Map() });
        const group = groups.get(id);
        group.occurrences++;
        const key = JSON.stringify(source);
        if (!group.sources.has(key)) {
          // A small SARIF document can reference the same long artifact URI thousands of times.
          sourceBytes += Buffer.byteLength(key);
          if (sourceBytes > MAX_SOURCE_BYTES)
            throw new Error("expanded source evidence exceeds 16 MiB");
          group.sources.set(key, source);
        }
      }
    } catch (err) {
      throw new Error(`report ${reportNumber}: ${err.message}`);
    }
  }
  /** @type {Parameters<typeof rankVulnerabilities>[0]} */
  const inputs = [];
  const details = new Map();
  for (const [id, group] of groups) {
    const sources = [...group.sources.keys()].sort().map((key) => group.sources.get(key));
    const reachable = sources.some((s) => s.reach === "yes");
    const completeNo = sources.every((s) => s.reach === "no" && s.graphComplete);
    const epss = sources.reduce(
      (max, s) => (s.epss !== null && (max === null || s.epss > max) ? s.epss : max),
      null,
    );
    inputs.push({
      id,
      epss,
      reach: reachable ? "yes" : completeNo ? "no" : "unknown",
      graphComplete: completeNo,
    });
    details.set(id, {
      occurrences: group.occurrences,
      sources,
      epss,
      epssAvailable: epss !== null,
    });
  }
  const findings = rankVulnerabilities(inputs).map((row) => ({ ...row, ...details.get(row.id) }));
  return {
    counts: {
      imported,
      unique: findings.length,
      unscored: findings.filter((f) => !f.epssAvailable).length,
    },
    findings,
  };
}
