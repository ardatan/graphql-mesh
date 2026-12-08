---
"@graphql-mesh/transport-connect": minor
"@omnigraph/soap": minor
---

SOAP WSDL subgraphs emit Connectors with XML codec support on transport-connect

### Why
SOAP previously used a dedicated @soap directive and transport-soap package. Emitting @source / @connect with JSONSelection envelopes lets SOAP ride the shared Connect HTTP stack, including Hive Gateway and Apollo Router, without a second transport.

### What changed
- The SOAP WSDL loader emits @source / @connect (JSONSelection Envelope + XML codec via transport-connect) instead of @soap. @graphql-mesh/transport-soap is removed (breaking cutover, no dual-run).
- When Content-Type is text/xml, application/xml, application/soap+xml, or another *+xml type, http.body JSONSelection is serialized with fast-xml-parser (FXP object shape: attributes, innerText) instead of JSON.stringify. XML responses are parsed back to that object shape before selection runs.
- Authors include soap:Envelope / soap:Body themselves (quoted keys for colons). Mesh does not auto-wrap envelopes. SOAPAction remains a normal HTTP header.

### Migration
```graphql
# Before: @soap fields + transport-soap
# After
type Query {
  person(id: ID!): Person
    @connect(
      http: {
        POST: "/PersonService"
        headers: [
          { name: "Content-Type", value: "text/xml" }
          { name: "SOAPAction", value: "getPerson" }
        ]
        body: """
        $({
          "soap:Envelope": {
            "soap:Body": { "getPerson": { "id": $args.id } }
          }
        })
        """
      }
      selection: "soap:Envelope.soap:Body.getPersonResponse { id name }"
    )
}
```

Replace @graphql-mesh/transport-soap with @graphql-mesh/transport-connect and regenerate composed SDL.
