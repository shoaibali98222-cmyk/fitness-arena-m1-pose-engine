// Single import point for the pure game rules that live in /game (outside app/).
// A plain relative re-export, so Node tests, tsc and Vite all resolve it with no alias configuration.
export * from "../../game/index.ts";
