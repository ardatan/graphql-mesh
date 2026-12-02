import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { withBasePath } from './lib/site-url.mjs';

export const onRequest = defineRouteMiddleware(context => {
  const { entry } = context.locals.starlightRoute;
  const hero = entry.data.hero;
  if (hero?.actions?.length) {
    hero.actions = hero.actions.map(action => ({
      ...action,
      link: withBasePath(action.link, import.meta.env.BASE_URL),
    }));
  }
});
