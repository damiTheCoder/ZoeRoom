import { Suspense, lazy } from "react";
import {
  ScriptureBrowserPanelCore,
  type ScriptureBrowserPanelProps,
} from "@/components/panels/scripture-browser-panel";
import { IS_CHURCH_EDITION } from "@/lib/edition";

// The Church Edition adds online, read-only YouVersion versions to the
// translation menu. The whole integration (provider, version list, reader) is
// lazy-loaded behind useYouVersion so the paid commercial edition never loads
// or bundles the SDK and stays entirely on the local SQLite Bible. Paid builds
// resolve this module to `scripture-browser-panel.paid.tsx` in
// `vite.config.ts`, so the dynamic import below and its SDK are never even in
// the paid module graph.
const ChurchYouVersionBiblePanel = IS_CHURCH_EDITION
  ? lazy(() => import("@/components/panels/youversion-bible-panel"))
  : null;

export type ScriptureBrowserPanelWrapperProps = ScriptureBrowserPanelProps & {
  /** When false, skip YouVersion entirely (Church offline mode). */
  useYouVersion?: boolean;
};

export function ScriptureBrowserPanel({
  useYouVersion = IS_CHURCH_EDITION,
  ...props
}: ScriptureBrowserPanelWrapperProps) {
  if (!ChurchYouVersionBiblePanel || !useYouVersion) {
    return <ScriptureBrowserPanelCore {...props} />;
  }

  return (
    <Suspense fallback={<ScriptureBrowserPanelCore {...props} />}>
      <ChurchYouVersionBiblePanel {...props} />
    </Suspense>
  );
}
