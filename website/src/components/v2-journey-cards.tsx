import { withBasePath } from '../lib/site-url.mjs';

/**
 * Mesh v2 journey cards: three equal-weight authoring paths.
 */
export function V2JourneyCards() {
  const base = import.meta.env.BASE_URL;

  return (
    <div className="mesh-journey-grid not-content">
      <a
        href={withBasePath('/v2/examples/music-store/recommendations-grpc', base)}
        className="mesh-journey-card"
      >
        <div className="mesh-journey-head">
          <span className="mesh-journey-icon" aria-hidden="true">
            <HandWriteIcon />
          </span>
          <h3 className="mesh-journey-title">Hand-write</h3>
        </div>
        <p className="mesh-journey-body">
          Selective connect and expose in <code>.graphql</code> (<code>@connect</code> or protocol
          directives). A good starting path for owned SDL.
        </p>
      </a>

      <a
        href={withBasePath('/v2/examples/music-store#stage-1-generate-the-chinook-catalog', base)}
        className="mesh-journey-card"
      >
        <div className="mesh-journey-head">
          <span className="mesh-journey-icon" aria-hidden="true">
            <GenerateIcon />
          </span>
          <h3 className="mesh-journey-title">Generate</h3>
        </div>
        <p className="mesh-journey-body">
          Emit SDL from OpenAPI, SQL, protobuf, and more via <code>mesh.config.ts</code>. Strong for
          large specs, then filter or edit.
        </p>
      </a>

      <a
        href={withBasePath('/v2/examples/music-store/reviews-fets', base)}
        className="mesh-journey-card"
      >
        <div className="mesh-journey-head">
          <span className="mesh-journey-icon" aria-hidden="true">
            <EditIcon />
          </span>
          <h3 className="mesh-journey-title">Generate-then-edit</h3>
        </div>
        <p className="mesh-journey-body">
          Generate once, trim to the fields you need, own the <code>.graphql</code>, and re-compose.
        </p>
      </a>
    </div>
  );
}

function GenerateIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none">
      <path
        d="M4.5 7.5h15M4.5 12h9M4.5 16.5h12"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M17.25 13.5v6M14.25 16.5h6"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

function HandWriteIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none">
      <path
        d="M5 19.5h4.2L18.75 9.95a2.12 2.12 0 0 0 0-3L17.05 5.25a2.12 2.12 0 0 0-3 0L5 14.3v5.2Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path d="M13.2 6.9l3.9 3.9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none">
      <path
        d="M4.5 6.75h9M4.5 12h6M4.5 17.25h7.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M14.25 16.2 18.6 7.5l2.1 1.05-4.35 8.7-2.4.45.3-1.5Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
    </svg>
  );
}
