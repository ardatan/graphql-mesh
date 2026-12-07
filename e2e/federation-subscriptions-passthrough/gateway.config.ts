import {
  defineConfig,
  type HTTPCallbackTransportOptions,
  type WSTransportOptions,
} from '@graphql-hive/gateway';

export const gatewayConfig = defineConfig({
  webhooks: true,
  transportEntries: {
    products: {
      options: {
        subscriptions: {
          kind: 'ws',
          location: '/subscriptions',
          options: {
            connectionParams: {
              token: '{$request.headers.authorization->first}',
            },
          } satisfies WSTransportOptions,
        },
      },
    },
    reviews: {
      options: {
        subscriptions: {
          kind: 'http-callback',
          options: {
            public_url: process.env.PUBLIC_URL,
          } satisfies HTTPCallbackTransportOptions,
        },
      },
    },
  },
});
