// The contract between the frontend and the backend: the HTTP API, the shapes it sends and
// takes, and the plain data both sides show (models, styles, aspect ratios, presets).
// Browser code should import the subpaths it needs (`@dream-study/contract/models`), so the
// API definition stays out of its bundle.

export * from './api';
export * from './aspect';
export * from './boards';
export * from './bodies';
export * from './errors';
export * from './evals';
export * from './format';
export * from './models';
export * from './presets';
export * from './styles';
export * from './views';
export * from './settings-reply';
