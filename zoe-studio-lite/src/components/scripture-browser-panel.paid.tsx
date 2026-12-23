// Paid commercial entry point: resolved instead of `scripture-browser-panel.tsx`
// for non-Church builds so the YouVersion SDK and its lazy import never enter
// the bundle. The offline SQLite browser is identical.
export { ScriptureBrowserPanelCore as ScriptureBrowserPanel } from "@/components/panels/scripture-browser-panel";
