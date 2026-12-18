---
'@graphql-mesh/transport-connect': patch
---

multipart OData `$batch` GET parts now keep a blank line after embedded HTTP headers once RFC 2046 MIME framing consumes the CRLF before the next boundary (SAP Gateway 400 without it)
