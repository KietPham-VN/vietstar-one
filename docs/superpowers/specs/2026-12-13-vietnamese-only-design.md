# Vietnamese-only frontend

Approved by the owner: remove English/Vietnamese translation support and keep Vietnamese across the public website and staff application.

Use Vietnamese copy directly in components and domain label helpers. Remove translation providers, hooks, dictionaries, language controls, persisted language preferences and i18next dependencies. Format dates, prices and sizes with vi-VN. Keep business operations, themes, accessibility and API contracts unchanged.

Approaches: hiding the switcher would leave translation infrastructure behind; keeping a Vietnamese-only translation wrapper would retain unnecessary indirection. Direct copy and typed domain labels implement the requested full removal.

Update frontend tests, E2E assertions and the design contract. Verify lint, unit tests, production build, architecture fitness and browser checks; report unavailable services honestly.
