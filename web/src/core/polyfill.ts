// Audio worklets have no `performance` in some browsers; Emscripten's clock calls it.
(globalThis as { performance?: { now(): number } }).performance ??= { now: () => Date.now() };
export {};
