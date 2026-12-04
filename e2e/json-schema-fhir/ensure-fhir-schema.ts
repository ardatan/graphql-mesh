import { execFile } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Official HL7 FHIR R4 schema path inside this e2e package. */
export const fhirSchemaPath = join(__dirname, 'fhir.schema.json');

/** Checked-in HL7 FHIR R4 schema in this repository to avoid flaky network downloads in CI. */
const repoFhirSchemaPath = join(
  __dirname,
  '..',
  '..',
  'examples',
  'json-schema-fhir',
  'fhir.schema.json',
);

/** Permanent R4 download fallback (unversioned `/fhir/fhir.schema.json.zip` tracks current / R5). */
const FHIR_R4_SCHEMA_ZIP = 'https://hl7.org/fhir/R4/fhir.schema.json.zip';

/**
 * Stale / wrong-release downloads:
 * - older HL7 zips had `Patient.id` → `#/definitions/string`
 * - unversioned zip is R5-shaped (`Observation.status` → `#/definitions/code`)
 * Current R4 schema: `Patient.id` → `#/definitions/id`, and `Observation.status`
 * is an inline enum (tests the R4 enum path; `scalarMap.id → GraphQLID` needs id).
 */
function schemaLooksLikeFhirR4(path: string): boolean {
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8')) as {
      definitions?: {
        Patient?: { properties?: { id?: { $ref?: string } } };
        Observation?: { properties?: { status?: { enum?: unknown; $ref?: string } } };
      };
    };
    const patientIdRef = doc.definitions?.Patient?.properties?.id?.$ref;
    const status = doc.definitions?.Observation?.properties?.status;
    return (
      patientIdRef === '#/definitions/id' &&
      Array.isArray(status?.enum) &&
      status.enum.length > 0 &&
      status.$ref == null
    );
  } catch {
    return false;
  }
}

/**
 * Ensure `fhir.schema.json` exists locally.
 * Prefers the checked-in R4 copy in `examples/json-schema-fhir/fhir.schema.json`
 * so CI never stalls on hl7.org, falling back to downloading the official HL7 R4 zip.
 *
 * Uses system `unzip` (not `unzip-stream`): Node 26 CI workers SIGSEGV'd while
 * piping the HL7 zip through unzip-stream in the Jest worker.
 */
export async function ensureFhirSchema(): Promise<string> {
  if (existsSync(fhirSchemaPath) && schemaLooksLikeFhirR4(fhirSchemaPath)) {
    return fhirSchemaPath;
  }
  if (existsSync(repoFhirSchemaPath) && schemaLooksLikeFhirR4(repoFhirSchemaPath)) {
    const tmpSchemaPath = join(__dirname, `.fhir.schema.json.${process.pid}.${Date.now()}.tmp`);
    try {
      copyFileSync(repoFhirSchemaPath, tmpSchemaPath);
      renameSync(tmpSchemaPath, fhirSchemaPath);
      return fhirSchemaPath;
    } finally {
      if (existsSync(tmpSchemaPath)) {
        unlinkSync(tmpSchemaPath);
      }
    }
  }
  if (existsSync(fhirSchemaPath)) {
    unlinkSync(fhirSchemaPath);
  }
  const res = await fetch(FHIR_R4_SCHEMA_ZIP);
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download FHIR R4 schema: ${res.status} ${res.statusText}`);
  }
  const zipPath = join(tmpdir(), `fhir.schema.json.${process.pid}.${Date.now()}.zip`);
  const extractDir = mkdtempSync(join(__dirname, '.fhir-extract-'));
  try {
    writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
    // `-j` junk paths; `-o` overwrite; extract only the schema file into a staging dir.
    await execFileAsync('unzip', ['-o', '-j', zipPath, 'fhir.schema.json', '-d', extractDir], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const extractedSchemaPath = join(extractDir, 'fhir.schema.json');
    if (!existsSync(extractedSchemaPath)) {
      throw new Error(`Download finished but ${extractedSchemaPath} is missing`);
    }
    if (!schemaLooksLikeFhirR4(extractedSchemaPath)) {
      throw new Error(
        `${extractedSchemaPath} is not FHIR R4 (need Patient.id → #/definitions/id and Observation.status inline enum)`,
      );
    }
    renameSync(extractedSchemaPath, fhirSchemaPath);
  } finally {
    if (existsSync(zipPath)) {
      unlinkSync(zipPath);
    }
    rmSync(extractDir, { recursive: true, force: true });
  }
  return fhirSchemaPath;
}
