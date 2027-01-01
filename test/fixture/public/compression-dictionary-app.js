/*
Shared dictionary transport regression corpus.
The browser hydration client uses a shared router, component registry, event dispatcher,
and rendering scheduler. Its common module definitions include route matching, resource
loading, error handling, form state, transitions, stream hydration, and component updates.
These repeated declarations exercise compression of a small, versioned static dictionary.
The browser hydration client uses a shared router, component registry, event dispatcher,
and rendering scheduler. Its common module definitions include route matching, resource
loading, error handling, form state, transitions, stream hydration, and component updates.
The browser hydration client uses a shared router, component registry, event dispatcher,
and rendering scheduler. Its common module definitions include route matching, resource
loading, error handling, form state, transitions, stream hydration, and component updates.
The browser hydration client uses a shared router, component registry, event dispatcher,
and rendering scheduler. Its common module definitions include route matching, resource
loading, error handling, form state, transitions, stream hydration, and component updates.
The browser hydration client uses a shared router, component registry, event dispatcher,
and rendering scheduler. Its common module definitions include route matching, resource
loading, error handling, form state, transitions, stream hydration, and component updates.
The browser hydration client uses a shared router, component registry, event dispatcher,
and rendering scheduler. Its common module definitions include route matching, resource
loading, error handling, form state, transitions, stream hydration, and component updates.
The browser hydration client uses a shared router, component registry, event dispatcher,
and rendering scheduler. Its common module definitions include route matching, resource
loading, error handling, form state, transitions, stream hydration, and component updates.
*/
export const compressionDictionaryFixture = "shared-client-rendering";
export const compressionDictionaryClient = () => `hydrate:${"shared-client-rendering".repeat(64)}`;
