import { createTenv, type Compose, type ServeRunner, type Service } from '@e2e/tenv';
import { ensureFhirSchema } from './ensure-fhir-schema';

const { compose, serve, service } = createTenv(__dirname);

const HAPI_FHIR_BASE = 'https://hapi.fhir.org/baseR4';
/** Short probe so a hung HAPI 504 does not stall compose for a minute. */
const HAPI_PROBE_TIMEOUT_MS = 5_000;

/**
 * True when the public HAPI R4 base answers with FHIR JSON.
 * Timeouts, HTTP errors, HTML 504 pages, and non-FHIR bodies all count as down.
 */
async function hapiAnswersWithFhirJson(): Promise<boolean> {
  try {
    const res = await fetch(`${HAPI_FHIR_BASE}/metadata?_format=application/json`, {
      signal: AbortSignal.timeout(HAPI_PROBE_TIMEOUT_MS),
      headers: { accept: 'application/fhir+json, application/json' },
    });
    if (!res.ok) {
      return false;
    }
    const body = (await res.json()) as { resourceType?: unknown };
    return typeof body?.resourceType === 'string' && body.resourceType.length > 0;
  } catch {
    return false;
  }
}

const FHIR_R4_GENDERS = ['male', 'female', 'other', 'unknown'] as const;
const FHIR_R4_OBSERVATION_STATUSES = [
  'registered',
  'preliminary',
  'final',
  'amended',
  'corrected',
  'cancelled',
  'entered_in_error',
  'unknown',
] as const;

const NON_EMPTY_STRING = /\S+/;

function expectValidHumanNames(names: unknown) {
  expect(Array.isArray(names)).toBe(true);
  const list = names as Array<{ family?: unknown; given?: unknown }>;
  expect(list.length).toBeGreaterThan(0);
  expect(list).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        family: expect.stringMatching(NON_EMPTY_STRING),
      }),
    ]),
  );
  for (const entry of list) {
    if (entry.given != null) {
      expect(Array.isArray(entry.given)).toBe(true);
      for (const givenName of entry.given as unknown[]) {
        expect(givenName).toEqual(expect.stringMatching(NON_EMPTY_STRING));
      }
    }
  }
}

jest.setTimeout(300_000);

let fhirEnv: { FHIR_BASE: string };
let fhirFixture: Service | undefined;
let composition: Compose;

beforeAll(async () => {
  await ensureFhirSchema();
  const explicitBase = process.env.FHIR_BASE;
  if (explicitBase) {
    fhirEnv = { FHIR_BASE: explicitBase };
  } else if (await hapiAnswersWithFhirJson()) {
    fhirEnv = { FHIR_BASE: HAPI_FHIR_BASE };
  } else {
    fhirFixture = await service('fhir');
    fhirEnv = {
      FHIR_BASE: `http://${fhirFixture.hostname}:${fhirFixture.port}`,
    };
  }
  composition = await compose({
    output: 'graphql',
    env: fhirEnv,
    ...(fhirFixture ? { services: [fhirFixture] } : {}),
  });
}, 120_000);

describe.each(['hive', 'apollo-router'] as ServeRunner[])('execute with %s', runner => {
  it('fetches Patient by id from live HAPI', async () => {
    const { execute } = await serve({
      runner,
      supergraph: composition.output,
      env: fhirEnv,
    });
    const result = await execute({
      query: /* GraphQL */ `
        query PatientById {
          patient(id: "16020") {
            id
            gender
            name {
              family
              given
            }
          }
        }
      `,
    });
    expect(result.errors).toBeUndefined();
    const patient = result.data?.patient;
    expect(patient).toMatchObject({
      id: '16020',
    });
    expectValidHumanNames(patient.name);
    if (patient.gender != null) {
      expect(FHIR_R4_GENDERS).toContain(patient.gender);
    }
  });

  it('hydrates Observation.subject.resource via generic Resource → Patient', async () => {
    const { execute } = await serve({
      runner,
      supergraph: composition.output,
      env: fhirEnv,
    });
    const result = await execute({
      query: /* GraphQL */ `
        query ObservationSubject {
          observationById(id: "nhanes-112200-1742-6") {
            id
            status
            subject {
              reference
              resource {
                __typename
                id
                ... on Patient {
                  name {
                    family
                    given
                  }
                }
              }
            }
          }
        }
      `,
    });
    expect(result.errors).toBeUndefined();
    const observation = result.data?.observationById;
    expect(observation).toMatchObject({
      id: 'nhanes-112200-1742-6',
      status: expect.stringMatching(NON_EMPTY_STRING),
      subject: {
        reference: 'Patient/nhanes-112200',
        resource: {
          __typename: 'Patient',
          id: 'nhanes-112200',
        },
      },
    });
    expect(FHIR_R4_OBSERVATION_STATUSES).toContain(observation.status);
    const [referencedType, referencedId] = observation.subject.reference.split('/');
    expect(observation.subject.resource.__typename).toBe(referencedType);
    expect(observation.subject.resource.id).toBe(referencedId);
    expectValidHumanNames(observation.subject.resource.name);
  });
});
