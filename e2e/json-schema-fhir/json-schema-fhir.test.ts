import { createTenv, type Compose, type ServeRunner } from '@e2e/tenv';
import { ensureFhirSchema } from './ensure-fhir-schema';

const { compose, serve } = createTenv(__dirname);

/** Live HAPI R4 base - compose reads `process.env.FHIR_BASE` from mesh.config. */
const fhirEnv = {
  FHIR_BASE: process.env.FHIR_BASE || 'https://hapi.fhir.org/baseR4',
};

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

let composition: Compose;

beforeAll(async () => {
  await ensureFhirSchema();
  composition = await compose({ output: 'graphql', env: fhirEnv });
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
