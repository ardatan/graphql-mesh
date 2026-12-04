import { defineConfig } from '@graphql-hive/gateway';
import connect from '@graphql-mesh/transport-connect';
import http from '@graphql-mesh/transport-http';
import protobuf from '@graphql-mesh/transport-protobuf';

export const gatewayConfig = defineConfig({
  transports: {
    connect,
    http,
    protobuf,
  },
});
