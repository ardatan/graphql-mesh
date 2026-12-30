import { createServer, type ServerResponse } from 'http';
import { Opts } from '@e2e/opts';

/**
 * Local FHIR R4 fixture for the json-schema-fhir e2e suite.
 * Serves the three instance reads the suite uses, shaped like the HAPI records
 * those assertions expect: relative `Patient/{id}` subject references and
 * non-empty Patient names.
 */
const resources: Record<string, unknown> = {
  'Patient/16020': {
    resourceType: 'Patient',
    id: '16020',
    name: [
      {
        use: 'official',
        family: 'Doe',
        given: ['John'],
      },
    ],
    gender: 'male',
  },
  'Patient/nhanes-112200': {
    resourceType: 'Patient',
    id: 'nhanes-112200',
    meta: {
      versionId: '5',
      lastUpdated: '2026-12-04T09:42:22.278-05:00',
      source: '#z7xc5ygcZv89xQTN',
      tag: [
        {
          system: 'http://karyon.bio/fhir/CodeSystem/data-provenance',
          code: 'synthetic-identity',
          display: 'Real NHANES measurements; name, MRN and birth date are generated',
        },
      ],
    },
    identifier: [
      {
        system: 'http://karyon.bio/fhir/sid/nhanes-seqn',
        value: '112200',
      },
    ],
    active: true,
    name: [
      {
        use: 'official',
        family: 'Herbsthofer',
        given: ['Cyrus'],
      },
    ],
    gender: 'male',
  },
  'Observation/nhanes-112200-1742-6': {
    resourceType: 'Observation',
    id: 'nhanes-112200-1742-6',
    meta: {
      versionId: '1',
      lastUpdated: '2026-09-25T11:17:07.829-04:00',
      source: '#Laxg8wvRk48sOdF3',
      tag: [
        {
          system: 'http://karyon.bio/fhir/CodeSystem/data-provenance',
          code: 'synthetic-identity',
          display: 'Real NHANES measurements; name, MRN and birth date are generated',
        },
      ],
    },
    status: 'final',
    category: [
      {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/observation-category',
            code: 'laboratory',
          },
        ],
      },
    ],
    code: {
      coding: [
        {
          system: 'http://loinc.org',
          code: '1742-6',
          display: 'Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma',
        },
      ],
      text: 'Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma',
    },
    subject: {
      reference: 'Patient/nhanes-112200',
    },
    effectiveDateTime: '2026-01-15T09:00:00Z',
    valueQuantity: {
      value: 18.0,
      unit: 'U/L',
      system: 'http://unitsofmeasure.org',
      code: 'U/L',
    },
  },
};

const capabilityStatement = {
  resourceType: 'CapabilityStatement',
  status: 'active',
  date: '2026-12-30',
  kind: 'instance',
  fhirVersion: '4.0.1',
  format: ['json'],
  rest: [
    {
      mode: 'server',
      resource: [
        { type: 'Patient', interaction: [{ code: 'read' }] },
        { type: 'Observation', interaction: [{ code: 'read' }] },
      ],
    },
  ],
};

const port = Opts(process.argv).getServicePort('fhir', true);

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/fhir+json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'GET' && (path === '/' || path === '/metadata')) {
    sendJson(res, 200, capabilityStatement);
    return;
  }

  const match = path.match(/^\/(Patient|Observation)\/([^/]+)$/);
  if (req.method === 'GET' && match) {
    const key = `${match[1]}/${decodeURIComponent(match[2])}`;
    const resource = resources[key];
    if (resource) {
      sendJson(res, 200, resource);
      return;
    }
  }

  sendJson(res, 404, {
    resourceType: 'OperationOutcome',
    issue: [
      {
        severity: 'error',
        code: 'not-found',
        diagnostics: `No fixture for ${req.method} ${path}`,
      },
    ],
  });
}).listen(port, () => {
  console.log(`FHIR fixture listening on http://localhost:${port}`);
});
