---
'@graphql-tools/stitch': patch
---

Keep local client fields on entity-boundary reentry back-edges (e.g. `User.reviews` under `Review.author`) instead of bare keys-only, which dropped nested selections and left `reviews: null` with no follow-up hop.
