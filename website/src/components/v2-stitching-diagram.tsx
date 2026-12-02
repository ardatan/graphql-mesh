/**
 * Schema Stitching type-merging diagram.
 */
export function V2StitchingDiagram() {
  return (
    <figure className="mesh-diagram not-content">
      <div className="mesh-diagram-frame">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 720 268"
          role="img"
          aria-label="Schema Stitching type merging: Users and Posts subschemas contribute fields to one User type on the gateway"
          className="mesh-diagram-svg"
          style={{ minWidth: 560 }}
        >
          <title>Schema Stitching type merging</title>
          <defs>
            <marker
              id="v2-stitch-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className="mesh-diagram-arrow" />
            </marker>
          </defs>

          <LayerBox x={24} y={24} w={168} h={96} />
          <text x={108} y={48} className="mesh-diagram-title" textAnchor="middle">
            Users subschema
          </text>
          <text x={108} y={70} className="mesh-diagram-subtitle" textAnchor="middle">
            type User
          </text>
          <text x={108} y={88} className="mesh-diagram-subtitle" textAnchor="middle">
            id / email
          </text>
          <text x={108} y={106} className="mesh-diagram-subtitle" textAnchor="middle">
            Query.userById
          </text>

          <LayerBox x={24} y={148} w={168} h={96} />
          <text x={108} y={172} className="mesh-diagram-title" textAnchor="middle">
            Posts subschema
          </text>
          <text x={108} y={194} className="mesh-diagram-subtitle" textAnchor="middle">
            type User
          </text>
          <text x={108} y={212} className="mesh-diagram-subtitle" textAnchor="middle">
            id / posts
          </text>
          <text x={108} y={230} className="mesh-diagram-subtitle" textAnchor="middle">
            Query.postUserById
          </text>

          <line
            x1={192}
            y1={72}
            x2={268}
            y2={118}
            className="mesh-diagram-line"
            strokeWidth={1.5}
            markerEnd="url(#v2-stitch-arrow)"
          />
          <line
            x1={192}
            y1={196}
            x2={268}
            y2={150}
            className="mesh-diagram-line"
            strokeWidth={1.5}
            markerEnd="url(#v2-stitch-arrow)"
          />

          <LayerBox x={276} y={92} w={152} h={84} accent />
          <text x={352} y={122} className="mesh-diagram-title" textAnchor="middle">
            stitchSchemas
          </text>
          <text x={352} y={142} className="mesh-diagram-subtitle" textAnchor="middle">
            type merging
          </text>
          <text x={352} y={158} className="mesh-diagram-subtitle" textAnchor="middle">
            merge: User
          </text>

          <line
            x1={428}
            y1={134}
            x2={492}
            y2={134}
            className="mesh-diagram-line"
            strokeWidth={1.5}
            markerEnd="url(#v2-stitch-arrow)"
          />

          <LayerBox x={500} y={74} w={196} h={120} accent />
          <text x={598} y={102} className="mesh-diagram-title" textAnchor="middle">
            Gateway schema
          </text>
          <text x={598} y={124} className="mesh-diagram-subtitle" textAnchor="middle">
            type User
          </text>
          <text x={598} y={142} className="mesh-diagram-subtitle" textAnchor="middle">
            id / email / posts
          </text>
          <text x={598} y={162} className="mesh-diagram-subtitle" textAnchor="middle">
            one executable GraphQLSchema
          </text>
        </svg>
      </div>
      <figcaption className="mesh-diagram-caption">
        Type merging: several subschemas contribute fields to the same type; Schema Stitching runs
        the merged gateway schema.
      </figcaption>
    </figure>
  );
}

function LayerBox({
  x,
  y,
  w,
  h,
  accent = false,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  accent?: boolean;
}) {
  return (
    <rect
      x={x}
      y={y}
      width={w}
      height={h}
      rx={10}
      className={accent ? 'mesh-diagram-box mesh-diagram-box--accent' : 'mesh-diagram-box'}
      strokeWidth={1.5}
    />
  );
}
